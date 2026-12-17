import { InjectionToken } from '@angular/core';

import { PLATAFORMA } from './plataforma';

/** Guarda el token de refresco cuando no hay cookie que lo haga (app de Android). */
export interface AlmacenRefresco {
  /** Con el bloqueo por huella activo, la pide. Si no se pone, falla con `SesionBloqueada`. */
  leer(): Promise<string | null>;
  guardar(token: string): Promise<void>;
  /** Con `ajustes`, olvida también que el bloqueo estaba activado. */
  borrar(ajustes: boolean): Promise<void>;
}

/** Bloqueo del token de refresco con la huella o la cara. */
export interface Huella {
  estado(): Promise<{ disponible: boolean; activa: boolean }>;
  activar(): Promise<void>;
  desactivar(): Promise<void>;
  /** La app ha pasado un rato en segundo plano y el token se ha vuelto a cerrar. */
  alBloquear(accion: () => void): void;
}

/** Avisos con la app cerrada. */
export interface AvisosMovil {
  /** Falso si la app se compiló sin la configuración de Firebase. */
  disponibles(): Promise<boolean>;
  /** Pide el permiso de Android si hace falta. */
  permitir(): Promise<boolean>;
  /** Identificador de este teléfono para recibir avisos. */
  identificador(): Promise<string>;
  /** Invalida el identificador: aunque el servidor no se entere, deja de recibir. Falla sin red. */
  olvidar(): Promise<void>;
  alTocar(accion: (datos: Record<string, unknown>) => void): void;
}

/** Lo que solo existe en un teléfono. */
export interface Movil {
  alPulsarAtras(accion: () => void): void;
  /** Deja la app en segundo plano, como hace Android en la primera pantalla. */
  minimizar(): void;
  /** La app vuelve a estar en pantalla. */
  alVolver(accion: () => void): void;
  huella: Huella;
  avisos: AvisosMovil;
}

/** Lo que cambia entre la web y la app. Cada compilación trae su propio `plataforma.ts`. */
export interface Entorno {
  /** Origen de la API. Vacío en la web: front y API comparten dominio. */
  api: string;
  /** null en la web: el refresco vive en una cookie HttpOnly que el código nunca ve. */
  almacen: AlmacenRefresco | null;
  /** null en la web. */
  movil: Movil | null;
}

export const ENTORNO = new InjectionToken<Entorno>('ENTORNO', {
  providedIn: 'root',
  factory: () => PLATAFORMA,
});
