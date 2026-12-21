/**
 * ══════════════════════════════════════════════════════
 * Motor IA LOCAL — BILLETES: verificación de autenticidad
 * (N3) con dos modelos YOLOv8 exportados a TensorFlow.js:
 *
 *   1) `symbol_det`  → detecta el objeto "symbol" (marca
 *      de verificación) y devuelve su caja + confianza.
 *   2) `symbol_cls`  → clasifica el recorte del símbolo
 *      (224×224, padding 20%, igual que el entrenamiento)
 *      como `fake` (clase 0) o `real` (clase 1).
 *
 * Pipeline (equivalente a yolov8-counterfeit-banknote.md):
 *   - Detector: entrada float [1, 640, 640, 3] en RGB
 *     0..1 (letterbox 640 con relleno 114/255). Salida
 *     [1, 5, 8400]: cx, cy, w, h (píxeles del lienzo
 *     640) y confianza sigmoide de la clase "symbol".
 *   - Se toma SOLO la mejor detección (umbral 0.25).
 *   - Recorte cuadrado centrado en la caja con 20% de
 *     padding extra, redimensionado a 224×224 (float 0..1).
 *   - Clasificador: salida softmax [1, 2] → P(real).
 *
 * Veredicto (umbrale del documento de referencia):
 *   P(real) >= 0.90  → AUTENTICO
 *   P(real) <  0.50  → FALSO (nunca se dispara si no
 *                      hubo detección o el recorte es malo)
 *   resto            → INDETERMINADO (pedir reintento)
 *
 * Pesos empaquetados en assets/models/symbol_det y
 * assets/models/symbol_cls (model.json + shards .bin).
 * Se cargan con un IOHandler propio sobre expo-asset +
 * expo-file-system/legacy, igual que calle-local.servicio.
 * ══════════════════════════════════════════════════════
 */

import * as tf from '@tensorflow/tfjs';
import { decodeJpeg } from '@tensorflow/tfjs-react-native';
import { toByteArray } from 'base64-js';
import * as FileSystem from 'expo-file-system/legacy';

import { prepararTensorflow } from './modelo-local.servicio';
import {
  crearHandlerPesos,
  type ModeloJsonPesos,
} from './pesos-asset';

import detPeso1 from '../../assets/models/symbol_det/group1-shard1of4.bin';
import detPeso2 from '../../assets/models/symbol_det/group1-shard2of4.bin';
import detPeso3 from '../../assets/models/symbol_det/group1-shard3of4.bin';
import detPeso4 from '../../assets/models/symbol_det/group1-shard4of4.bin';
import detModeloJson from '../../assets/models/symbol_det/model.json';

import clsPeso1 from '../../assets/models/symbol_cls/group1-shard1of2.bin';
import clsPeso2 from '../../assets/models/symbol_cls/group1-shard2of2.bin';
import clsModeloJson from '../../assets/models/symbol_cls/model.json';

// ─── Tipos públicos ───

export type VeredictoBillete =
  | 'AUTENTICO'
  | 'FALSO'
  | 'INDETERMINADO'
  | 'SIN_SIMBOLO';

export interface ResultadoBilleteLocal {
  veredicto: VeredictoBillete;
  /** P(real) del clasificador (0..1); null si no se llegó a clasificar */
  probabilidadReal: number | null;
  /** Confianza de la detección del símbolo (0..1) */
  confianzaDeteccion: number | null;
  /** [x, y, ancho, alto] en píxeles de la foto original */
  bbox: [number, number, number, number] | null;
  /** Tiempo total lectura + detección + clasificación, en ms */
  latenciaMs: number;
  /** Mensaje listo para TTS */
  mensajeVoz: string;
}

// ─── Mensajes de voz ───

export const MENSAJE_BILLETE_FALSO =
  'Este billete no pasa la verificación. Por favor, solicite ayuda inmediata';

export const MENSAJE_BILLETE_AUTENTICO =
  'Este billete pasa la verificación. Parece auténtico.';

export const MENSAJE_BILLETE_INDETERMINADO =
  'No pude verificar el billete con seguridad. Acércalo a la cámara y vuelve a intentarlo.';

export const MENSAJE_BILLETE_SIN_SIMBOLO =
  'No detecté el símbolo de verificación. Acerca el billete a la cámara e intenta de nuevo.';

// ─── Hiperparámetros (deben coincidir con el entrenamiento) ───

const DET_SIZE = 640;
const CLS_SIZE = 224;
const PAD = 0.20;
const DET_CONF = 0.25;
const MIN_CROP_PX = 32;

/** Umbrales de decisión (ver yolov8-counterfeit-banknote.md) */
const T_REAL = 0.90;
const T_FAKE = 0.50;

/** Clases del clasificador en orden alfabético: 0 = fake, 1 = real */
const INDICE_REAL = 1;

// ─── IOHandler de pesos: `pesos-asset.ts` (bytes crudos, en serie) ───

// ─── Carga de modelos (singletons con warmup) ───

let promesaDet: Promise<tf.GraphModel> | null = null;
let promesaCls: Promise<tf.GraphModel> | null = null;

async function cargarModeloDet(): Promise<tf.GraphModel> {
  await prepararTensorflow();

  if (!promesaDet) {
    promesaDet = (async () => {
      const modeloJson = detModeloJson as unknown as ModeloJsonPesos;
      const modelo = await tf.loadGraphModel(
        crearHandlerPesos(modeloJson, [detPeso1, detPeso2, detPeso3, detPeso4]),
      );

      // Warmup con la forma fija de entrada (float 0..1)
      try {
        const prueba = tf.zeros([1, DET_SIZE, DET_SIZE, 3], 'float32');
        const salida = await modelo.executeAsync(prueba);
        liberarSalidas(salida);
        prueba.dispose();
      } catch (e) {
        console.warn('[IA billetes] Warmup detector falló (no crítico):', e);
      }

      return modelo;
    })();
  }

  return promesaDet;
}

async function cargarModeloCls(): Promise<tf.GraphModel> {
  await prepararTensorflow();

  if (!promesaCls) {
    promesaCls = (async () => {
      const modeloJson = clsModeloJson as unknown as ModeloJsonPesos;
      const modelo = await tf.loadGraphModel(
        crearHandlerPesos(modeloJson, [clsPeso1, clsPeso2]),
      );

      try {
        const prueba = tf.zeros([1, CLS_SIZE, CLS_SIZE, 3], 'float32');
        const salida = await modelo.executeAsync(prueba);
        liberarSalidas(salida);
        prueba.dispose();
      } catch (e) {
        console.warn('[IA billetes] Warmup clasificador falló (no crítico):', e);
      }

      return modelo;
    })();
  }

  return promesaCls;
}

/** Precarga (secuencial) ambos modelos — útil al elegir "Billetes" */
export async function cargarModelosBillete(): Promise<{
  det: tf.GraphModel;
  cls: tf.GraphModel;
}> {
  const det = await cargarModeloDet();
  const cls = await cargarModeloCls();
  return { det, cls };
}

/** Info del motor para banners/estado de la UI */
export function resumenModeloBillete(): {
  nombre: string;
  motor: string;
  pesosMb: number;
} {
  return {
    nombre: 'billetes-symbol-v1',
    motor: 'YOLOv8 symbol_det + symbol_cls (TF.js)',
    pesosMb: 18.5,
  };
}

// ─── Utilidades ───

function liberarSalidas(salida: tf.Tensor | tf.Tensor[]): void {
  const lista = Array.isArray(salida) ? salida : [salida];
  for (const t of lista) {
    try {
      t?.dispose();
    } catch {
      // ya liberado
    }
  }
}

function limitar01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.min(1, Math.max(0, v));
}

// ─── Inferencia sobre una foto ───

/**
 * Verifica un billete a partir de una foto local (uri de la cámara).
 *
 * 1) letterbox 640×640 + normalización 0..1 → `symbol_det`
 * 2) mejor detección "symbol" (conf >= 0.25)
 * 3) recorte cuadrado con padding 20% → 224×224 → `symbol_cls`
 * 4) umbrales T_REAL / T_FAKE → veredicto + mensaje TTS
 */
export async function analizarBilleteLocal(
  uri: string,
): Promise<ResultadoBilleteLocal> {
  const inicio = Date.now();
  const { det: modeloDet, cls: modeloCls } = await cargarModelosBillete();

  // 1) Leer y decodificar la foto (RGB uint8 0..255)
  const base64 = await FileSystem.readAsStringAsync(uri, {
    encoding: FileSystem.EncodingType.Base64,
  });
  const bytes = toByteArray(base64);
  const imagen = tf.tidy(() =>
    decodeJpeg(
      bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
        ? bytes
        : new Uint8Array(bytes),
      3,
    ),
  );

  try {
    const alto = imagen.shape[0] ?? 0;
    const ancho = imagen.shape[1] ?? 0;
    if (alto <= 0 || ancho <= 0) {
      throw new Error('La foto capturada no tiene dimensiones válidas.');
    }

    // 2) Preprocesado letterbox 640×640 (modelo espera float 0..1)
    const escala = Math.min(DET_SIZE / alto, DET_SIZE / ancho);
    const nuevoAlto = Math.max(1, Math.round(alto * escala));
    const nuevoAncho = Math.max(1, Math.round(ancho * escala));
    const padVertical = DET_SIZE - nuevoAlto;
    const padHorizontal = DET_SIZE - nuevoAncho;
    const padArriba = Math.max(0, Math.round(padVertical / 2 - 0.1));
    const padIzquierda = Math.max(0, Math.round(padHorizontal / 2 - 0.1));
    const padAbajo = Math.max(0, padVertical - padArriba);
    const padDerecha = Math.max(0, padHorizontal - padIzquierda);

    const entradaDet = tf.tidy(() => {
      const redimensionada = tf.image
        .resizeBilinear(imagen.toFloat(), [nuevoAlto, nuevoAncho])
        .div(255);
      const acolchada = tf.pad(
        redimensionada,
        [
          [padArriba, padAbajo],
          [padIzquierda, padDerecha],
          [0, 0],
        ],
        114 / 255,
      );
      return acolchada.expandDims(0);
    });

    let salidaDet: tf.Tensor | tf.Tensor[];
    try {
      salidaDet = await modeloDet.executeAsync(entradaDet);
    } finally {
      entradaDet.dispose();
    }

    const tensorDet = (Array.isArray(salidaDet) ? salidaDet[0] : salidaDet) as tf.Tensor;
    const datosDet = tensorDet.dataSync() as Float32Array;
    const formaDet = tensorDet.shape as number[];
    liberarSalidas(salidaDet);

    const numCanales = formaDet[1] ?? 0;
    const numAnclas = formaDet[2] ?? 0;
    if (numCanales < 5 || numAnclas === 0) {
      return {
        veredicto: 'SIN_SIMBOLO',
        probabilidadReal: null,
        confianzaDeteccion: null,
        bbox: null,
        latenciaMs: Date.now() - inicio,
        mensajeVoz: MENSAJE_BILLETE_SIN_SIMBOLO,
      };
    }

    // 3) Mejor detección (salida [1, 5, 8400]: cx, cy, w, h, conf)
    let mejorConfianza = 0;
    let mejorIndice = -1;
    for (let i = 0; i < numAnclas; i += 1) {
      const conf = datosDet[4 * numAnclas + i] ?? 0;
      if (conf > mejorConfianza) {
        mejorConfianza = conf;
        mejorIndice = i;
      }
    }

    if (mejorIndice < 0 || mejorConfianza < DET_CONF) {
      return {
        veredicto: 'SIN_SIMBOLO',
        probabilidadReal: null,
        confianzaDeteccion: mejorConfianza || null,
        bbox: null,
        latenciaMs: Date.now() - inicio,
        mensajeVoz: MENSAJE_BILLETE_SIN_SIMBOLO,
      };
    }

    // Volver de coordenadas del lienzo 640×640 a píxeles de la foto original
    const cx = datosDet[mejorIndice] ?? 0;
    const cy = datosDet[numAnclas + mejorIndice] ?? 0;
    const anchoCaja = datosDet[2 * numAnclas + mejorIndice] ?? 0;
    const altoCaja = datosDet[3 * numAnclas + mejorIndice] ?? 0;

    const cxOriginal = (cx - padIzquierda) / escala;
    const cyOriginal = (cy - padArriba) / escala;
    const anchoOriginal = anchoCaja / escala;
    const altoOriginal = altoCaja / escala;

    // 4) Recorte cuadrado centrado con padding 20% (igual que el entrenamiento)
    const lado = Math.max(anchoOriginal, altoOriginal) * (1 + 2 * PAD);
    const x1 = Math.max(0, Math.round(cxOriginal - lado / 2));
    const y1 = Math.max(0, Math.round(cyOriginal - lado / 2));
    const x2 = Math.min(ancho, Math.round(cxOriginal + lado / 2));
    const y2 = Math.min(alto, Math.round(cyOriginal + lado / 2));
    const anchoRecorte = x2 - x1;
    const altoRecorte = y2 - y1;

    const bbox: [number, number, number, number] = [
      x1,
      y1,
      Math.max(0, anchoRecorte),
      Math.max(0, altoRecorte),
    ];

    if (anchoRecorte < MIN_CROP_PX || altoRecorte < MIN_CROP_PX) {
      return {
        veredicto: 'INDETERMINADO',
        probabilidadReal: null,
        confianzaDeteccion: mejorConfianza,
        bbox,
        latenciaMs: Date.now() - inicio,
        mensajeVoz: MENSAJE_BILLETE_INDETERMINADO,
      };
    }

    const entradaCls = tf.tidy(() => {
      const imagenBatch = imagen.toFloat().expandDims(0) as tf.Tensor4D;
      const caja = tf.tensor2d(
        [[y1 / alto, x1 / ancho, y2 / alto, x2 / ancho]],
        [1, 4],
      );
      const recorte = tf.image.cropAndResize(
        imagenBatch,
        caja,
        [0],
        [CLS_SIZE, CLS_SIZE],
        'bilinear',
      );
      return recorte.div(255);
    });

    let salidaCls: tf.Tensor | tf.Tensor[];
    try {
      salidaCls = await modeloCls.executeAsync(entradaCls);
    } finally {
      entradaCls.dispose();
    }

    const tensorCls = (Array.isArray(salidaCls) ? salidaCls[0] : salidaCls) as tf.Tensor;
    const datosCls = tensorCls.dataSync() as Float32Array;
    liberarSalidas(salidaCls);

    // Softmax de 2 clases: índice 0 = fake, índice 1 = real
    const probabilidadReal = limitar01(datosCls[INDICE_REAL] ?? 0);

    let veredicto: VeredictoBillete;
    let mensajeVoz: string;
    if (probabilidadReal >= T_REAL) {
      veredicto = 'AUTENTICO';
      mensajeVoz = MENSAJE_BILLETE_AUTENTICO;
    } else if (probabilidadReal < T_FAKE) {
      veredicto = 'FALSO';
      mensajeVoz = MENSAJE_BILLETE_FALSO;
    } else {
      veredicto = 'INDETERMINADO';
      mensajeVoz = MENSAJE_BILLETE_INDETERMINADO;
    }

    const latenciaMs = Date.now() - inicio;
    console.log(
      `[IA billetes] ${latenciaMs} ms · backend ${tf.getBackend()} · ` +
        `det ${mejorConfianza.toFixed(2)} · P(real) ${probabilidadReal.toFixed(3)} · ` +
        `${veredicto} (${bbox.join(',')})`,
    );

    return {
      veredicto,
      probabilidadReal,
      confianzaDeteccion: mejorConfianza,
      bbox,
      latenciaMs,
      mensajeVoz,
    };
  } finally {
    imagen.dispose();
  }
}
