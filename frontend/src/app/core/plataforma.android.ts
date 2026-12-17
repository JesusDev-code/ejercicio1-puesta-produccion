import { App } from '@capacitor/app';
import { PluginListenerHandle, registerPlugin } from '@capacitor/core';
import { PushNotifications } from '@capacitor/push-notifications';

import { SesionBloqueada } from './bloqueo';
import type { Entorno } from './entorno';

/** Complementos propios: android/app/src/main/java/.../{AlmacenSeguro,Configuracion}Plugin.java */
interface AlmacenSeguroPlugin {
  leer(): Promise<{ valor: string | null }>;
  guardar(opciones: { valor: string }): Promise<void>;
  borrar(): Promise<void>;
  estadoHuella(): Promise<{ disponible: boolean; activa: boolean }>;
  activarHuella(): Promise<void>;
  desactivarHuella(): Promise<void>;
  addListener(evento: 'bloqueada', accion: () => void): Promise<PluginListenerHandle>;
}

interface ConfiguracionPlugin {
  avisos(): Promise<{ disponible: boolean }>;
}

const nativo = registerPlugin<AlmacenSeguroPlugin>('AlmacenSeguro');
const configuracion = registerPlugin<ConfiguracionPlugin>('Configuracion');

const ESPERA_IDENTIFICADOR_MS = 20_000;

/** Firebase contesta por un evento y no en la llamada: aquí se junta en una promesa. */
async function pedirIdentificador(): Promise<string> {
  const oyentes: PluginListenerHandle[] = [];
  let espera: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<string>((resolver, rechazar) => {
      espera = setTimeout(() => rechazar(new Error('Firebase no responde')), ESPERA_IDENTIFICADOR_MS);
      void (async () => {
        oyentes.push(await PushNotifications.addListener('registration', (t) => resolver(t.value)));
        oyentes.push(await PushNotifications.addListener('registrationError', (e) => rechazar(new Error(e.error))));
        await PushNotifications.register();
      })().catch(rechazar);
    });
  } finally {
    clearTimeout(espera);
    oyentes.forEach((o) => void o.remove());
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
    borrar: () => nativo.borrar(),
  },
  movil: {
    alPulsarAtras: (accion) => void App.addListener('backButton', accion),
    minimizar: () => void App.minimizeApp(),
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
      olvidar: () => PushNotifications.unregister(),
      alTocar: (accion) =>
        void PushNotifications.addListener('pushNotificationActionPerformed', (a) => accion(a.notification.data ?? {})),
    },
  },
};
