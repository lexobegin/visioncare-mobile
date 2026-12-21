/**
 * ══════════════════════════════════════════════════════
 * Carga de pesos TF.js empaquetados como assets (`*.bin`).
 *
 * Compartido por calle-local, modelo-local y billete-local.
 *
 * Dev/Expo Go: metro sirve el asset por HTTP → fetch.
 * Release: `Asset.downloadAsync()` copia el asset a cache y
 * `File.bytes()` (expo-file-system SDK 58) lee los bytes
 * CRUDOS, sin base64.
 *
 * ⚠️ Antes cada servicio usaba
 * `readAsStringAsync(..., Base64)` + `Promise.all` de todos
 * los shards. En release eso mantenía ~4/3 del tamaño en
 * strings base64 (Java + JS) y todos los shards decodificados
 * a la vez, antes de que TF.js asignara nada: picos de
 * >100 MB con el modelo de calle (18 MB en 5 shards) que
 * pueden abortar la app por memoria en equipos modestos.
 *
 * Aquí se reserva UNA vez el buffer del tamaño EXACTO que
 * declara `weightsManifest` y los shards se leen en serie:
 * el pico extra es un solo shard (≤ 4 MiB).
 * ══════════════════════════════════════════════════════
 */

import * as tf from '@tensorflow/tfjs';
import { Asset } from 'expo-asset';
import { File as ArchivoFS } from 'expo-file-system';

export interface ModeloJsonPesos {
  modelTopology: unknown;
  // Los modelos YOLOv8 exportados incluyen la firma del grafo.
  signature?: unknown;
  weightsManifest: Array<{
    paths: string[];
    weights: Array<{ name: string; shape: number[]; dtype: string }>;
  }>;
}

/** Bytes por elemento según el dtype declarado en model.json. */
const BYTES_POR_DTYPE: Record<string, number> = {
  float32: 4,
  int32: 4,
  uint8: 1,
  bool: 1,
  float16: 2,
};

async function bytesDeAsset(assetId: number): Promise<Uint8Array> {
  const asset = Asset.fromModule(assetId);

  if (!asset.localUri) {
    await asset.downloadAsync();
  }

  const uri = asset.localUri ?? asset.uri;
  if (!uri) {
    throw new Error('Asset de pesos sin URI (¿falta "bin" en assetExts?)');
  }

  if (uri.startsWith('http')) {
    const respuesta = await fetch(uri);
    if (!respuesta.ok) {
      throw new Error(`Fetch de shard falló: HTTP ${respuesta.status}`);
    }
    return new Uint8Array(await respuesta.arrayBuffer());
  }

  return await new ArchivoFS(uri).bytes();
}

/** Cuántos bytes ocupa cada dtype (error explícito si es desconocido). */
export function bytesPorDtype(dtype: string): number {
  const bytes = BYTES_POR_DTYPE[dtype];
  if (bytes === undefined) {
    throw new Error(`dtype de peso no soportado: ${dtype}`);
  }
  return bytes;
}

/**
 * IOHandler que sirve los shards indicados como un único
 * `weightData` (TF.js espera los pesos concatenados en el
 * orden de `weightsManifest`).
 */
export function crearHandlerPesos(
  modeloJson: ModeloJsonPesos,
  pesosIds: number[],
): tf.io.IOHandler {
  return {
    load: async () => {
      const weightSpecs = modeloJson.weightsManifest.flatMap((g) => g.weights);

      // Tamaño EXACTO que TF.js espera según model.json.
      const total = weightSpecs.reduce((n, w) => {
        const elementos = w.shape.reduce((a, b) => a * b, 1);
        return n + elementos * bytesPorDtype(w.dtype);
      }, 0);

      if (total <= 0) {
        throw new Error(
          'model.json no tiene pesos (weightsManifest vacío o modelo mal exportado)',
        );
      }

      const pesos = new Uint8Array(total);
      let offset = 0;

      // Secuencial a propósito: cada shard se copia y se libera
      // antes de leer el siguiente (sin Promise.all → sin pico de
      // memoria de todos los shards a la vez).
      for (const id of pesosIds) {
        const parte = await bytesDeAsset(id);
        if (offset + parte.byteLength > total) {
          throw new Error(
            `Shards de pesos exceden el tamaño declarado: ${offset} + ${parte.byteLength} B > ${total} B`,
          );
        }
        pesos.set(parte, offset);
        offset += parte.byteLength;
      }

      if (offset !== total) {
        throw new Error(
          `Pesos incompletos: ${offset} B leídos, se esperaban ${total} B`,
        );
      }

      return {
        modelTopology: modeloJson.modelTopology,
        ...(modeloJson.signature !== undefined
          ? { signature: modeloJson.signature }
          : {}),
        weightSpecs,
        weightData: pesos.buffer,
      } as unknown as tf.io.ModelArtifacts;
    },
  };
}
