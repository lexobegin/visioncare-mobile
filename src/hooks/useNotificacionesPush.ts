import { useEffect } from 'react';
import * as Notifications from 'expo-notifications';

import { useAuth } from '@/context/AuthContext';
import { pushServicio } from '@/notificaciones/push.servicio';

/**
 * ══════════════════════════════════════════════════════
 * Hook de notificaciones push con sesión activa.
 *
 * Se llama UNA VEZ en AppTabs (solo se monta con sesión):
 *   - al iniciar sesión → permiso + token → registro en el
 *     backend (POST /notificaciones/token)
 *   - mientras la app esté abierta → las push del admin se
 *     leen en voz alta 1-2 veces (expo-speech)
 *   - al cerrar sesión → se cancelan las suscripciones
 *
 * Al cambiar de usuario (login/logout/login) re-registra el
 * token: el dispositivo siempre queda asociado al usuario
 * correcto.
 * ══════════════════════════════════════════════════════
 */
export function useNotificacionesPush(): void {
  const { usuario } = useAuth();

  useEffect(() => {
    const idUsuario = usuario?.id_usuario;
    if (!idUsuario) return; // sin sesión → nada que registrar

    let montado = true;
    let suscripcion: Notifications.Subscription | undefined;

    void (async () => {
      await pushServicio.configurar();
      const token = await pushServicio.registrarTokenDispositivo();
      if (montado && token) {
        suscripcion = pushServicio.escucharNotificaciones();
      }
    })();

    return () => {
      montado = false;
      suscripcion?.remove();
    };
  }, [usuario?.id_usuario]);
}
