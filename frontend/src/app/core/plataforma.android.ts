import { App } from '@capacitor/app';
import { registerPlugin } from '@capacitor/core';

import type { Entorno } from './entorno';

/** Complemento propio: android/app/src/main/java/.../AlmacenSeguroPlugin.java */
interface AlmacenSeguroPlugin {
  leer(): Promise<{ valor: string | null }>;
  guardar(opciones: { valor: string }): Promise<void>;
  borrar(): Promise<void>;
}

const nativo = registerPlugin<AlmacenSeguroPlugin>('AlmacenSeguro');

/** App de Android: se carga desde https://localhost, así que la API necesita su dirección completa. */
export const PLATAFORMA: Entorno = {
  // La misma que en connect-src de index.android.html
  api: 'https://ejercicios-de-ciberseguridad-apiincident-d84d64-51-77-145-58.sslip.io',
  almacen: {
    leer: async () => (await nativo.leer()).valor ?? null,
    guardar: (valor) => nativo.guardar({ valor }),
    borrar: () => nativo.borrar(),
  },
  movil: {
    alPulsarAtras: (accion) => void App.addListener('backButton', accion),
    minimizar: () => void App.minimizeApp(),
  },
};
