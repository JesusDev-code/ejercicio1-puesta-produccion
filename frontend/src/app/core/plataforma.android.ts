import { App } from '@capacitor/app';
import { PluginListenerHandle, registerPlugin } from '@capacitor/core';
import { PushNotifications } from '@capacitor/push-notifications';

import { SesionBloqueada } from './bloqueo';
import type { Entorno } from './entorno';

/** Complementos propios: android/app/src/main/java/.../{AlmacenSeguro,Configuracion}Plugin.java */
interface AlmacenSeguroPlugin {
  leer(): Promise<{ valor: string | null }>;
  guardar(opciones: { valor: string }): Promise<void>;
  borrar(opciones: { ajustes: boolean }): Promise<void>;
  estadoHuella(): Promise<{ disponible: boolean; activa: boolean }>;
  activarHuella(): Promise<void>;
  desactivarHuella(): Promise<void>;
  addListener(evento: 'bloqueada', accion: () => void): Promise<PluginListenerHandle>;
}

interface ConfiguracionPlugin {
  avisos(): Promise<{ disponible: boolean }>;
  olvidarAvisos(): Promise<void>;
}

const nativo = registerPlugin<AlmacenSeguroPlugin>('AlmacenSeguro');
const configuracion = registerPlugin<ConfiguracionPlugin>('Configuracion');

const ESPERA_IDENTIFICADOR_MS = 20_000;

let escuchando: Promise<unknown> | null = null;
let esperando: { resolver: (token: string) => void; rechazar: (e: Error) => void } | null = null;

/**
 * Firebase contesta por un evento y no en la llamada. Se escucha siempre, y lo que llega sin que
 * nadie espere se descarta: Capacitor guarda los eventos sin oyente y entregaría al siguiente
 * intento un identificador que ya no existe.
 */
async function pedirIdentificador(): Promise<string> {
  escuchando ??= Promise.all([
    PushNotifications.addListener('registration', (t) => esperando?.resolver(t.value)),
    PushNotifications.addListener('registrationError', (e) => esperando?.rechazar(new Error(e.error))),
  ]);
  await escuchando;
  let espera: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<string>((resolver, rechazar) => {
      esperando = { resolver, rechazar };
      espera = setTimeout(() => rechazar(new Error('Firebase no responde')), ESPERA_IDENTIFICADOR_MS);
      PushNotifications.register().catch(rechazar);
    });
  } finally {
    esperando = null;
    clearTimeout(espera);
  }
}

/** App de Android: se carga desde https://localhost, así que la API necesita su dirección completa. */
export const PLATAFORMA: Entorno = {
  // La misma que en connect-src de index.android.html
  api: 'https://ejercicios-de-ciberseguridad-apiincident-d84d64-51-77-145-58.sslip.io',
  almacen: {
    leer: async () => {
      try {
        return (await nativo.leer()).valor ?? null;
      } catch (e) {
        throw (e as { code?: string }).code === 'BLOQUEADA' ? new SesionBloqueada() : e;
      }
    },
    guardar: (valor) => nativo.guardar({ valor }),
    borrar: (ajustes) => nativo.borrar({ ajustes }),
  },
  movil: {
    alPulsarAtras: (accion) => void App.addListener('backButton', accion),
    minimizar: () => void App.minimizeApp(),
    alVolver: (accion) => void App.addListener('resume', accion),
    huella: {
      estado: () => nativo.estadoHuella(),
      activar: () => nativo.activarHuella(),
      desactivar: () => nativo.desactivarHuella(),
      alBloquear: (accion) => void nativo.addListener('bloqueada', accion),
    },
    avisos: {
      disponibles: async () => (await configuracion.avisos()).disponible,
      permitir: async () => {
        if ((await PushNotifications.requestPermissions()).receive !== 'granted') return false;
        // El mismo canal que pone la función de Amplify en cada aviso
        await PushNotifications.createChannel({ id: 'avisos', name: 'Avisos de seguridad', importance: 4, visibility: 0 });
        return true;
      },
      identificador: pedirIdentificador,
      olvidar: () => configuracion.olvidarAvisos(),
      alTocar: (accion) =>
        void PushNotifications.addListener('pushNotificationActionPerformed', (a) => accion(a.notification.data ?? {})),
    },
  },
};
