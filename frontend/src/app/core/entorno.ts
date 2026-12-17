import { InjectionToken } from '@angular/core';

import { PLATAFORMA } from './plataforma';

/** Guarda el token de refresco cuando no hay cookie que lo haga (app de Android). */
export interface AlmacenRefresco {
  leer(): Promise<string | null>;
  guardar(token: string): Promise<void>;
  borrar(): Promise<void>;
}

/** Lo que solo existe en un teléfono. */
export interface Movil {
  alPulsarAtras(accion: () => void): void;
  /** Deja la app en segundo plano, como hace Android en la primera pantalla. */
  minimizar(): void;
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
