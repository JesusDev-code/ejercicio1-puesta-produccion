import { ChangeDetectionStrategy, Component, effect, inject } from '@angular/core';
import { Router, RouterOutlet } from '@angular/router';

import { Atras } from './core/atras';
import { Avisos } from './core/avisos';
import { ENTORNO } from './core/entorno';
import { Sesion } from './core/sesion';
import { Bloqueada } from './ui/bloqueada';
import { SinConexion } from './ui/sin-conexion';

@Component({
  selector: 'app-root',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterOutlet, SinConexion, Bloqueada],
  template: `
    @if (sesion.bloqueada()) {
      <app-bloqueada [desbloquear]="reintentar" [salir]="salir" />
    }
    <!-- Se tapa y no se quita: al desbloquear se sigue donde se estaba, con lo que hubiera a medias -->
    <div class="contenido" [class.tapado]="sesion.bloqueada()" [inert]="sesion.bloqueada()">
      @if (sesion.sinComprobar()) {
        <app-sin-conexion [accion]="reintentar" />
      } @else {
        <router-outlet />
      }
    </div>
  `,
  styles: `
    .contenido { display: contents; }
    .contenido.tapado { display: none; }
  `,
})
export class App {
  protected readonly sesion = inject(Sesion);
  private readonly router = inject(Router);
  private readonly avisos = inject(Avisos);

  constructor() {
    const movil = inject(ENTORNO).movil;
    if (!movil) return;
    // Los desplegables y diálogos cuelgan de body, fuera de la aplicación
    effect(() => document.body.classList.toggle('bloqueada', this.sesion.bloqueada()));
    inject(Atras).escuchar();
    movil.huella.alBloquear(() => {
      this.sesion.bloquear();
      void this.reintentar();
    });
    window.addEventListener('online', () => {
      if (this.sesion.sinComprobar()) void this.reintentar();
    });
  }

  protected readonly reintentar = async (): Promise<void> => {
    await this.sesion.restaurar();
    if (this.sesion.sinComprobar() || this.sesion.bloqueada()) return;
    const destino = this.avisos.tomarDestino();
    if (destino && this.sesion.autenticado()) await this.avisos.navegar(destino);
    // Al volver de un bloqueo se sigue en la misma pantalla
    else if (!this.sesion.autenticado() || this.router.url === '/' || this.router.url.startsWith('/login')) {
      await this.router.navigateByUrl('/');
    }
  };

  protected readonly salir = async (): Promise<void> => {
    await this.sesion.salir();
    await this.router.navigateByUrl('/login');
  };
}
