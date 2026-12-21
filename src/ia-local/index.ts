/**
 * ══════════════════════════════════════════════════════
 * Módulo IA LOCAL — API pública.
 * ══════════════════════════════════════════════════════
 */

export { useConexion, hayInternet } from './conectividad';
export {
  cargarModeloLocal,
  infoModeloLocal,
  predecirImagenLocal,
  prepararTensorflow,
} from './modelo-local.servicio';
export {
  cargarModeloCalle,
  construirAnuncioCalle,
  detectarCalle,
  distanciaAproximada,
  resumenModeloCalle,
} from './calle-local.servicio';
export type {
  CategoriaCalle,
  DeteccionCalle,
  OpcionesCalle,
} from './calle-local.servicio';
export {
  analizarBilleteLocal,
  cargarModelosBillete,
  resumenModeloBillete,
  MENSAJE_BILLETE_AUTENTICO,
  MENSAJE_BILLETE_FALSO,
  MENSAJE_BILLETE_INDETERMINADO,
  MENSAJE_BILLETE_SIN_SIMBOLO,
} from './billete-local.servicio';
export type {
  ResultadoBilleteLocal,
  VeredictoBillete,
} from './billete-local.servicio';
export { analizarConCascada } from './cascada-ia.servicio';
export type { AnalizadorServidor } from './cascada-ia.servicio';
export type {
  EstadoRed,
  MotorIa,
  MotivoCascada,
  ResultadoCascada,
  ResultadoInferencia,
} from './tipos';
