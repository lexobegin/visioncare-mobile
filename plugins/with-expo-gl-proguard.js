/**
 * ══════════════════════════════════════════════════════
 * CONFIG PLUGIN — keep rules de expo-gl para builds release.
 *
 * Por qué existe:
 *   expo-gl resuelve GLContext.flush() POR NOMBRE desde JNI:
 *     node_modules/expo-gl/android/src/main/cpp/EXGLJniApi.cpp
 *       GetMethodID(GLContextClass, "flush", "()V")
 *
 *   En release, R8 (android.enableMinifyInReleaseBuilds=true)
 *   renombra/inlinea ese método y GetMethodID devuelve null →
 *   CallVoidMethod(null) → "jmethodID was null" → el proceso
 *   aborta al inicializar el contexto WebGL (backend rn-webgl
 *   de TensorFlow.js). En debug no hay R8, por eso no falla.
 *
 * `android/` e `ios/` son generados (CNG) y no están en git, así
 * que la regla debe aplicarse vía prebuild, no a mano.
 * ══════════════════════════════════════════════════════
 */

const { withDangerousMod } = require('expo/config-plugins');
const fs = require('fs');
const path = require('path');

const MARCADOR = '-keep class expo.modules.gl.**';

const REGLAS = `
# expo-gl: GLContext.flush() se invoca por nombre desde JNI
# (GetMethodID en EXGLJniApi.cpp). Sin esta regla, R8 lo renombra
# o elimina en release y el proceso aborta al crear el contexto
# WebGL (backend rn-webgl de TensorFlow.js).
-keep class expo.modules.gl.** { *; }
`;

module.exports = function withExpoGlProguard(config) {
  return withDangerousMod(config, [
    'android',
    async (cfg) => {
      const archivo = path.join(
        cfg.modRequest.platformProjectRoot,
        'app',
        'proguard-rules.pro',
      );

      const actual = fs.existsSync(archivo)
        ? fs.readFileSync(archivo, 'utf8')
        : '';

      if (!actual.includes(MARCADOR)) {
        fs.appendFileSync(archivo, REGLAS);
      }

      return cfg;
    },
  ]);
};
