import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';

import { Conexion } from '../core/conexion';
import { Sesion } from '../core/sesion';

/** Navegación de la app: barra inferior y aviso de red. La administración se queda en la web. */
@Component({
  selector: 'app-barra-app',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, RouterLinkActive],
  template: `
    @if (conexion.sinRed()) {
      <div role="status" class="red">
        <span>Sin conexión. Lo que ves puede no estar al día.</span>
        <button type="button" (click)="conexion.comprobar()">Reintentar</button>
      </div>
    }
    <nav aria-label="Principal" class="barra">
      @if (sesion.esAdmin()) {
        <a routerLink="/monitorizacion" routerLinkActive="activo" ariaCurrentWhenActive="page">
          <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12h4l3 8 4-16 3 8h4" /></svg>
          Panel
        </a>
        <a routerLink="/eventos" routerLinkActive="activo" ariaCurrentWhenActive="page">
          <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 12h16M4 18h10" /></svg>
          Eventos
        </a>
      }
      <a routerLink="/incidentes" routerLinkActive="activo" [routerLinkActiveOptions]="{ exact: true }" ariaCurrentWhenActive="page">
        <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l8 4v5c0 5-3.5 8-8 9-4.5-1-8-4-8-9V7z" /></svg>
        Incidencias
      </a>
      <a routerLink="/incidentes/nuevo" routerLinkActive="activo" ariaCurrentWhenActive="page">
        <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14" /></svg>
        Reportar
      </a>
      <a routerLink="/cuenta" routerLinkActive="activo" ariaCurrentWhenActive="page">
        <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4" /><path d="M4 21c1-4.2 4.2-6.5 8-6.5s7 2.3 8 6.5" /></svg>
        Cuenta
      </a>
    </nav>
  `,
  styles: `
    .barra {
      position: fixed; inset: auto 0 0; z-index: 10; display: flex; padding: 6px 6px calc(6px + env(safe-area-inset-bottom));
      background: rgba(16, 10, 18, 0.97); box-shadow: 0 -1px 0 rgba(255, 255, 255, 0.07);
    }
    .barra a {
      flex: 1 1 0; min-width: 0; min-height: 52px; display: flex; flex-direction: column; align-items: center; justify-content: center;
      gap: 4px; border-radius: 14px; color: var(--apagado); font-size: 11px; font-weight: 600; text-decoration: none;
    }
    .barra a.activo { color: #fff4f1; background: rgba(224, 30, 60, 0.22); }
    .red {
      position: sticky; top: env(safe-area-inset-top); z-index: 9; display: flex; align-items: center; justify-content: space-between; gap: 12px;
      padding: 4px 8px 4px 16px; background: #3a2c14; color: #f6e3c0; font-size: 13px;
    }
    .red button {
      min-height: 44px; padding: 0 12px; border: 0; background: none; color: var(--oro-claro); font: inherit; font-weight: 700; cursor: pointer;
    }
  `,
})
export class BarraApp {
  protected readonly sesion = inject(Sesion);
  protected readonly conexion = inject(Conexion);
}
