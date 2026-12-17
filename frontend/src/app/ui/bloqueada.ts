import { ChangeDetectionStrategy, Component, input, signal } from '@angular/core';

import { Marca } from './marca';

/** Pantalla completa mientras no se pone la huella. */
@Component({
  selector: 'app-bloqueada',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Marca],
  template: `
    <main class="pagina centro">
      <app-marca nombre="Kaelum" subtitulo="SECURITY · UMBRAL" />
      <h1 class="titulo-2">Umbral está bloqueado</h1>
      <p class="subtitulo">Tu sesión sigue abierta. Usa la huella o la cara para volver a entrar.</p>
      <button type="button" class="btn btn-sangre" [disabled]="ocupado()" (click)="hacer(desbloquear())">Desbloquear</button>
      <button type="button" class="btn btn-suave" [disabled]="ocupado()" (click)="hacer(salir())">Entrar con la contraseña</button>
    </main>
  `,
  styles: `
    .centro { display: flex; flex-direction: column; align-items: flex-start; justify-content: center; gap: 20px; padding: 32px 24px; }
  `,
})
export class Bloqueada {
  readonly desbloquear = input.required<() => Promise<void>>();
  readonly salir = input.required<() => Promise<void>>();
  protected readonly ocupado = signal(false);

  async hacer(accion: () => Promise<void>): Promise<void> {
    this.ocupado.set(true);
    await accion();
    this.ocupado.set(false);
  }
}
