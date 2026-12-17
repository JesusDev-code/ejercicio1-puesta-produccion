import { HttpClient } from '@angular/common/http';
import { DestroyRef, Injectable, effect, inject, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import { ENTORNO } from './entorno';
import { Sesion } from './sesion';

/** Solo recuerda que se activaron en este teléfono. No es un secreto. */
const PREFERENCIA = 'umbral.avisos';
/** Se desactivaron sin red y Firebase aún no lo sabe: hay que repetirlo. */
const POR_OLVIDAR = 'umbral.avisos.por-olvidar';
const UN_DIA_MS = 24 * 60 * 60 * 1000;

export type ResultadoAvisos = 'activados' | 'sin-permiso' | 'sin-servidor' | 'fallo';

/** A qué pantalla lleva un aviso. Los datos llegan de fuera: solo se acepta lo esperado. */
export function destinoDe(datos: Record<string, unknown>): string | null {
  if (datos['tipo'] === 'eventos') return '/eventos';
  const id = datos['id'];
  return datos['tipo'] === 'incidencia' && typeof id === 'string' && /^\d{1,10}$/.test(id) ? `/incidentes/${id}` : null;
}

/** Avisos en el teléfono: alta y baja de este dispositivo en la API y qué se abre al tocarlos. */
@Injectable({ providedIn: 'root' })
export class Avisos {
  private readonly movil = inject(ENTORNO).movil?.avisos;
  private readonly telefono = inject(ENTORNO).movil;
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  private readonly sesion = inject(Sesion);
  private identificador: string | null = null;
  private registroEnCurso: Promise<boolean> | null = null;
  private ultimoRegistro = 0;

  readonly disponibles = signal(false);
  readonly activos = signal(false);
  /** Aviso tocado con la app bloqueada o sin red: se abre en cuanto se pueda. */
  private destino: string | null = null;

  constructor() {
    if (!this.movil) return;
    void this.movil.disponibles().then(
      (si) => {
        this.disponibles.set(si);
        void this.reintentarOlvido();
      },
      () => undefined,
    );
    const alRecuperarRed = () => void this.reintentarOlvido();
    window.addEventListener('online', alRecuperarRed);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('online', alRecuperarRed));
    // La API deja de avisar a quien lleva una semana sin abrir la app: volver a ella también cuenta
    this.telefono!.alVolver(() => {
      if (!localStorage.getItem(PREFERENCIA) || !this.sesion.tokenAcceso()) return;
      if (Date.now() - this.ultimoRegistro > UN_DIA_MS) void this.registrar().catch(() => undefined);
    });
    this.movil.alTocar((datos) => this.abrir(destinoDe(datos)));
    this.sesion.antesDeSalir = () => this.alSalir();
    // Cada vez que se abre la sesión: Firebase cambia el identificador de vez en cuando, y al
    // cambiar la contraseña la API olvida los teléfonos
    effect(() => {
      if (this.sesion.aperturas() === 0 || !this.disponibles()) return;
      if (localStorage.getItem(PREFERENCIA)) untracked(() => void this.registrar().catch(() => undefined));
    });
  }

  async activar(): Promise<ResultadoAvisos> {
    try {
      if (!(await this.movil!.permitir())) return 'sin-permiso';
      if (!(await this.registrar())) return 'sin-servidor';
      localStorage.setItem(PREFERENCIA, '1');
      localStorage.removeItem(POR_OLVIDAR);
      return 'activados';
    } catch {
      return 'fallo';
    }
  }

  async desactivar(): Promise<void> {
    localStorage.removeItem(PREFERENCIA);
    this.activos.set(false);
    const token = this.identificador;
    this.identificador = null;
    // Primero el teléfono: aunque la API no conteste, deja de recibir
    localStorage.setItem(POR_OLVIDAR, '1');
    await this.reintentarOlvido();
    if (token && this.sesion.tokenAcceso()) {
      await firstValueFrom(this.http.post('/api/dispositivos/baja', { token })).catch(() => undefined);
    }
  }

  /** Dónde ir al desbloquear o recuperar la red. Solo vale una vez. */
  tomarDestino(): string | null {
    const destino = this.destino;
    this.destino = null;
    return destino;
  }

  private async reintentarOlvido(): Promise<void> {
    if (!localStorage.getItem(POR_OLVIDAR) || localStorage.getItem(PREFERENCIA)) return;
    try {
      await this.movil!.olvidar();
      localStorage.removeItem(POR_OLVIDAR);
    } catch {
      // Sin red: se repite al recuperarla o al volver a abrir la app
    }
  }

  private registrar(): Promise<boolean> {
    this.registroEnCurso ??= this.enviarRegistro().finally(() => (this.registroEnCurso = null));
    return this.registroEnCurso;
  }

  private async enviarRegistro(): Promise<boolean> {
    const token = await this.movil!.identificador();
    const r = await firstValueFrom(this.http.post<{ activo: boolean }>('/api/dispositivos', { token }));
    this.identificador = r.activo ? token : null;
    this.activos.set(r.activo);
    if (r.activo) this.ultimoRegistro = Date.now();
    return r.activo;
  }

  private async alSalir(): Promise<void> {
    if (localStorage.getItem(PREFERENCIA)) await this.desactivar();
  }

  private abrir(destino: string | null): void {
    if (!destino) return;
    // Bloqueada va primero: la sesión de detrás sigue ahí, pero no se puede usar
    if (this.sesion.bloqueada() || this.sesion.sinComprobar()) this.destino = destino;
    else if (this.sesion.autenticado()) void this.navegar(destino);
  }

  /** Abre la pantalla con datos frescos, aunque ya se esté en ella o en otra incidencia. */
  async navegar(destino: string): Promise<void> {
    const raiz = destino.split('/')[1];
    if (this.router.url.startsWith(`/${raiz}`)) {
      // El router reutiliza el componente si solo cambia el id: pasar por otra pantalla lo recrea
      await this.router.navigateByUrl('/cuenta', { skipLocationChange: true });
    }
    await this.router.navigateByUrl(destino);
  }
}
