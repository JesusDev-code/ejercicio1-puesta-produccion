import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';

import { Avisos, ResultadoAvisos } from '../core/avisos';
import { ENTORNO } from '../core/entorno';

const FALLOS: Record<Exclude<ResultadoAvisos, 'activados'>, string> = {
  'sin-permiso': 'Android no deja enviar avisos. Actívalos para Umbral en los ajustes del teléfono.',
  'sin-servidor': 'El servidor no tiene los avisos activados.',
  fallo: 'No se han podido activar los avisos. Inténtalo de nuevo.',
};

/** Ajustes que solo existen en la app: bloqueo con huella y avisos. */
@Component({
  selector: 'app-panel-telefono',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section aria-labelledby="t-titulo" class="cristal tarjeta">
      <div class="textos">
        <span class="etiqueta-mono">ESTE TELÉFONO</span>
        <h2 id="t-titulo" class="titulo-2 grande">Bloqueo y avisos</h2>
      </div>
      @if (error(); as e) { <div role="alert" class="aviso aviso-error">{{ e }}</div> }

      <div class="ajuste">
        <h3>Bloqueo con huella</h3>
        @if (huella().disponible || huella().activa) {
          <p class="nota">Pide la huella o la cara al abrir la app y al volver después de dos minutos. Si registras otra huella en el teléfono, tendrás que entrar con la contraseña.</p>
          <button type="button" class="btn compacto" [class]="huella().activa ? 'btn-suave' : 'btn-oro'" [disabled]="ocupado()" (click)="cambiarHuella()">
            {{ huella().activa ? 'Quitar el bloqueo' : 'Activar el bloqueo' }}
          </button>
        } @else {
          <p class="nota">Este teléfono no tiene una huella o una cara registrada que sirva para proteger la sesión.</p>
        }
      </div>

      <div class="ajuste">
        <h3>Avisos</h3>
        @if (avisos.disponibles()) {
          <p class="nota">Te avisan con la app cerrada. El aviso no lleva datos de la incidencia: se ven al abrir la app.</p>
          <button type="button" class="btn compacto" [class]="avisos.activos() ? 'btn-suave' : 'btn-oro'" [disabled]="ocupado()" (click)="cambiarAvisos()">
            {{ avisos.activos() ? 'Desactivar los avisos' : 'Activar los avisos' }}
          </button>
        } @else {
          <p class="nota">Esta versión de la app no incluye avisos.</p>
        }
      </div>
    </section>
  `,
  styles: `
    .tarjeta { border-radius: 24px; padding: 22px; display: flex; flex-direction: column; gap: 22px; }
    .textos { display: flex; flex-direction: column; gap: 6px; }
    .grande { font-size: 34px; }
    .ajuste { display: flex; flex-direction: column; align-items: flex-start; gap: 10px; }
    h3 { margin: 0; font-size: 16px; font-weight: 700; }
    .nota { margin: 0; font-size: 13px; line-height: 1.6; color: var(--tenue); }
  `,
})
export class PanelTelefono implements OnInit {
  protected readonly avisos = inject(Avisos);
  private readonly movil = inject(ENTORNO).movil!;
  protected readonly huella = signal({ disponible: false, activa: false });
  protected readonly ocupado = signal(false);
  protected readonly error = signal<string | null>(null);

  ngOnInit(): void {
    void this.leerHuella();
  }

  async cambiarHuella(): Promise<void> {
    this.ocupado.set(true);
    this.error.set(null);
    try {
      await (this.huella().activa ? this.movil.huella.desactivar() : this.movil.huella.activar());
    } catch (e) {
      // Cancelar el diálogo no es un error
      if ((e as { code?: string }).code !== 'BLOQUEADA') this.error.set('No se ha podido cambiar el bloqueo.');
    }
    await this.leerHuella();
    this.ocupado.set(false);
  }

  async cambiarAvisos(): Promise<void> {
    this.ocupado.set(true);
    this.error.set(null);
    if (this.avisos.activos()) await this.avisos.desactivar();
    else {
      const r = await this.avisos.activar();
      if (r !== 'activados') this.error.set(FALLOS[r]);
    }
    this.ocupado.set(false);
  }

  private async leerHuella(): Promise<void> {
    const estado = await this.movil.huella.estado().catch(() => null);
    if (estado) this.huella.set(estado);
  }
}
