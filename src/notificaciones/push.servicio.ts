import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import { api } from '@/api/client';
import { ENV } from '@/config/env';
import { ttsService } from '@/services/tts.service';

/**
 * ══════════════════════════════════════════════════════
 * Notificaciones Push (expo-notifications) — CU nuevo de
 * asistencia remota:
 *
 *   1. Al iniciar sesión la app pide permiso, obtiene el
 *      ExpoPushToken y lo registra en el backend
 *      (POST /notificaciones/token).
 *   2. Cuando el admin o la institución envía una push al
 *      usuario, este servicio la recibe y la LEE EN VOZ con
 *      el mismo TTS del resto de la app (ttsService), 1 o
 *      2 veces según el campo `veces` de la notificación.
 *
 * La push del admin se lee con `forzar: true`: aunque el
 * usuario tenga la voz apagada en preferencias, una alerta
 * de emergencia se pronuncia (misma regla que la
 * BotonEmergencia).
 * ══════════════════════════════════════════════════════
 */

/** Canal de Android (coincide con CANAL_PUSH del backend) */
const CANAL_PUSH = 'visioncare-alertas';

interface DatosPush {
  veces?: string | number;
  [clave: string]: unknown;
}

class PushService {
  /**
   * Configura el handler de primer plano (cómo se muestra la
   * push con la app abierta) y crea el canal de Android.
   * Idempotente: se puede llamar en cada inicio de sesión.
   */
  async configurar(): Promise<void> {
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: true,
        shouldSetBadge: false,
      }),
    });

    if (Platform.OS !== 'android') return;

    await Notifications.setNotificationChannelAsync(CANAL_PUSH, {
      name: 'Alertas VisionCare',
      description:
        'Mensajes del administrador o de la institución, leídos en voz alta',
      importance: Notifications.AndroidImportance.HIGH,
      sound: 'default',
      vibrationPattern: [400, 250, 400, 250],
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
    });
  }

  /**
   * 1) Pide permiso (Android 13+ muestra el diálogo de
   *    POST_NOTIFICATIONS aquí).
   * 2) Obtiene el ExpoPushToken (projectId de `eas init` en
   *    app.json → extra.eas.projectId, o EXPO_PUBLIC_EAS_PROJECT_ID).
   * 3) Lo registra en el backend asociado al usuario de la sesión.
   *
   * Devuelve el token o null si algo falló (nunca lanza: la
   * app debe seguir funcionando aunque el push falle).
   */
  async registrarTokenDispositivo(): Promise<string | null> {
    try {
      const actual = await Notifications.getPermissionsAsync();
      let concedidos = actual.status === 'granted' || actual.granted === true;

      if (!concedidos) {
        const pedido = await Notifications.requestPermissionsAsync({
          ios: { allowAlert: true, allowSound: true, allowBadge: true },
        });
        concedidos = pedido.status === 'granted' || pedido.granted === true;
      }

      if (!concedidos) {
        console.warn(
          '[Push] Sin permiso de notificaciones: no recibirá alertas del admin.',
        );
        return null;
      }

      const respuesta = await Notifications.getExpoPushTokenAsync(
        ENV.expoProjectId ? { projectId: ENV.expoProjectId } : undefined,
      );
      const token = respuesta.data;
      if (!token) {
        console.warn('[Push] No se pudo obtener el ExpoPushToken.');
        return null;
      }

      await api.post('/notificaciones/token', {
        expo_push_token: token,
        plataforma: Platform.OS === 'ios' ? 'IOS' : 'ANDROID',
      });

      console.log('[Push] Token registrado en el backend ✓');
      return token;
    } catch (error) {
      // No crítico: la app funciona sin push (modo offline N3)
      console.warn('[Push] Registro de token falló:', error);
      return null;
    }
  }

  /**
   * Listener de push RECIBIDAS: lee el mensaje en voz alta
   * `veces` veces (1 o 2, desde data.veces). Devuelve la
   * suscripción para cancelarla al cerrar sesión.
   */
  escucharNotificaciones(): Notifications.Subscription {
    // Una push nueva cancela la cadena de repetición de la anterior
    let generacion = 0;

    return Notifications.addNotificationReceivedListener((notificacion) => {
      const contenido = notificacion.request.content;
      const texto = `${contenido.title ?? ''} ${contenido.body ?? ''}`.trim();
      if (!texto) return;

      const datos = (contenido.data ?? {}) as DatosPush;
      const veces = Math.min(
        2,
        Math.max(1, Math.round(Number(datos.veces ?? 1)) || 1),
      );

      const mi = ++generacion;
      let restantes = veces;
      const hablar = () => {
        if (mi !== generacion) return;
        restantes -= 1;
        void ttsService.anunciar(texto, {
          forzar: true, // la alerta del admin se lee aunque la voz esté OFF
          alTerminar: () => {
            if (mi === generacion && restantes > 0) hablar();
          },
        });
      };
      hablar();
    });
  }
}

export const pushServicio = new PushService();
