import { ChangeDetectionStrategy, Component, input, signal } from '@angular/core';

import { Marca } from './marca';

/** Pantalla completa al abrir la app sin red, con la sesión todavía guardada. */
@Component({
  selector: 'app-sin-conexion',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Marca],
  template: `
    <main class="pagina centro">
      <app-marca nombre="Kaelum" subtitulo="SECURITY · UMBRAL" />
      <h1 class="titulo-2">Sin conexión</h1>
      <p class="subtitulo">No se puede comprobar tu sesión sin internet. Sigue guardada: en cuanto vuelva la red, entrarás sin escribir la contraseña.</p>
      <button type="button" class="btn btn-sangre" [disabled]="probando()" (click)="probar()">
        {{ probando() ? 'Probando…' : 'Reintentar' }}
      </button>
    </main>
  `,
  styles: `
    .centro { display: flex; flex-direction: column; align-items: flex-start; justify-content: center; gap: 20px; padding: 32px 24px; }
  `,
})
export class SinConexion {
  readonly accion = input.required<() => Promise<void>>();
  protected readonly probando = signal(false);

  async probar(): Promise<void> {
    this.probando.set(true);
    await this.accion()();
    this.probando.set(false);
  }
}
