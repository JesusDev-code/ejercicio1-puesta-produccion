import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Router, RouterOutlet } from '@angular/router';

import { Atras } from './core/atras';
import { ENTORNO } from './core/entorno';
import { Sesion } from './core/sesion';
import { SinConexion } from './ui/sin-conexion';

@Component({
  selector: 'app-root',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterOutlet, SinConexion],
  template: `
    @if (sesion.sinComprobar()) {
      <app-sin-conexion [accion]="reintentar" />
    } @else {
      <router-outlet />
    }
  `,
})
export class App {
  protected readonly sesion = inject(Sesion);
  private readonly router = inject(Router);

  constructor() {
    if (!inject(ENTORNO).movil) return;
    inject(Atras).escuchar();
    window.addEventListener('online', () => {
      if (this.sesion.sinComprobar()) void this.reintentar();
    });
  }

  protected readonly reintentar = async (): Promise<void> => {
    await this.sesion.restaurar();
    if (!this.sesion.sinComprobar()) await this.router.navigateByUrl('/');
  };
}
