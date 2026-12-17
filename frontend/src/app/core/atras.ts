import { Location } from '@angular/common';
import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';

import { ENTORNO } from './entorno';
import { Sesion } from './sesion';

/** Pantallas de la barra inferior: atrás lleva a la primera, no al historial. */
const PESTANAS = ['/monitorizacion', '/eventos', '/incidentes', '/incidentes/nuevo', '/cuenta'];
/** Sin nada detrás a lo que volver. */
const ENTRADAS = ['/', '/login', '/unirse', '/activar-mfa'];

/** Botón (o gesto) atrás de Android. Sin esto, cierra la app desde cualquier pantalla. */
@Injectable({ providedIn: 'root' })
export class Atras {
  private readonly movil = inject(ENTORNO).movil;
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  private readonly sesion = inject(Sesion);

  escuchar(): void {
    this.movil?.alPulsarAtras(() => this.pulsar());
  }

  pulsar(): void {
    // Con la app tapada no se navega por detrás
    if (this.sesion.bloqueada() || this.sesion.sinComprobar()) {
      this.movil?.minimizar();
      return;
    }
    // Un desplegable abierto se cierra antes de salir de la pantalla
    if (document.querySelector('.cdk-overlay-pane')) {
      document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      return;
    }
    const ruta = this.router.url.split(/[?#]/)[0];
    const inicio = this.sesion.esAdmin() ? '/monitorizacion' : '/incidentes';
    if (ruta === inicio || ENTRADAS.includes(ruta)) this.movil?.minimizar();
    else if (PESTANAS.includes(ruta)) void this.router.navigateByUrl(inicio);
    else this.location.back();
  }
}
