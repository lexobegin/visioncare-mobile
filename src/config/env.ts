/**
 * ══════════════════════════════════════════════════════
 * Acceso tipado a las variables EXPO_PUBLIC_.
 *
 * Se leen en BUILD-TIME (Expo las inyecta al bundle) — si
 * cambias el .env, reinicia el servidor de desarrollo.
 * ══════════════════════════════════════════════════════
 */

export const ENV = {
  apiUrl: process.env.EXPO_PUBLIC_API_URL ?? 'https://visioncare-backend.duckdns.org/api/v1',
  iaUrl: process.env.EXPO_PUBLIC_IA_URL ?? 'https://visioncare-backend.duckdns.org/ia',
  appName: process.env.EXPO_PUBLIC_APP_NAME ?? 'VisionCare AI',
  /** projectId de `eas init` (extra.eas.projectId) para ExpoPushToken */
  expoProjectId: process.env.EXPO_PUBLIC_EAS_PROJECT_ID ?? '',
} as const;