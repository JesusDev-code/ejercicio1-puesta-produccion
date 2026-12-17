import { HttpClient } from '@angular/common/http';
import { Injectable, effect, inject, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';

import { ENTORNO } from './entorno';
import { Sesion } from './sesion';

/** Solo recuerda que se activaron en este teléfono. No es un secreto. */
const PREFERENCIA = 'umbral.avisos';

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
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  private readonly sesion = inject(Sesion);
  private identificador: string | null = null;

  readonly disponibles = signal(false);
  readonly activos = signal(false);
  /** Aviso tocado con la app bloqueada o sin red: se abre en cuanto se pueda. */
  private destino: string | null = null;

  constructor() {
    if (!this.movil) return;
    void this.movil.disponibles().then((si) => this.disponibles.set(si), () => undefined);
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
    await this.movil!.olvidar().catch(() => undefined);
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

  private async registrar(): Promise<boolean> {
    const token = await this.movil!.identificador();
    const r = await firstValueFrom(this.http.post<{ activo: boolean }>('/api/dispositivos', { token }));
    this.identificador = r.activo ? token : null;
    this.activos.set(r.activo);
    return r.activo;
  }

  private async alSalir(): Promise<void> {
    if (localStorage.getItem(PREFERENCIA)) await this.desactivar();
  }

  private abrir(destino: string | null): void {
    if (!destino) return;
    if (this.sesion.autenticado()) void this.router.navigateByUrl(destino);
    else if (this.sesion.bloqueada() || this.sesion.sinComprobar()) this.destino = destino;
  }
}
