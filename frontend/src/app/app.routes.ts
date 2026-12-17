import { inject } from '@angular/core';
import { Routes } from '@angular/router';

import {
  conEmpresa,
  conMfa,
  requiereSesion,
  sinSesion,
  soloAdmin,
  soloGestor,
  soloInvitados,
  soloMfaPorActivar,
  soloPendientes,
  soloWeb,
} from './core/guardas';
import { Sesion } from './core/sesion';
import { Shell } from './ui/shell';

export const routes: Routes = [
  {
    // Web pública de venta. Con sesión no casa y `/` sigue llevando a la consola
    path: '',
    pathMatch: 'full',
    title: 'Kaelum Security · Ciberseguridad gestionada',
    canMatch: [sinSesion],
    loadComponent: () => import('./paginas/inicio').then((m) => m.Inicio),
  },
  {
    // Pública siempre, con o sin sesión: la enlaza la pantalla de consentimiento de Google
    path: 'privacidad',
    title: 'Política de privacidad · Kaelum Security',
    loadComponent: () => import('./paginas/privacidad').then((m) => m.Privacidad),
  },
  {
    path: 'login',
    title: 'Iniciar sesión · Kaelum Security',
    canActivate: [soloInvitados],
    loadComponent: () => import('./paginas/login').then((m) => m.Login),
  },
  {
    path: 'registro',
    title: 'Crear cuenta · Kaelum Security',
    canActivate: [soloInvitados],
    loadComponent: () => import('./paginas/registro').then((m) => m.Registro),
  },
  {
    // Fuera de la consola: una cuenta pendiente no tiene menú que ver
    path: 'unirse',
    title: 'Unirme a mi empresa · Kaelum Security',
    canActivate: [requiereSesion, soloPendientes],
    loadComponent: () => import('./paginas/unirse').then((m) => m.Unirse),
  },
  {
    // Igual que «Unirme»: fuera de la consola, el personal sin MFA no tiene menú que ver
    path: 'activar-mfa',
    title: 'Verificación en dos pasos · Kaelum Security',
    canActivate: [requiereSesion, soloMfaPorActivar],
    loadComponent: () => import('./paginas/activar-mfa').then((m) => m.ActivarMfa),
  },
  {
    path: '',
    component: Shell,
    canActivate: [requiereSesion, conEmpresa, conMfa],
    children: [
      // El admin aterriza en el Panel; el resto, en sus incidencias
      {
        path: '',
        pathMatch: 'full',
        redirectTo: () => {
          const sesion = inject(Sesion);
          // Solo pasa en la app, que no tiene landing: sin esto, cerrar sesión desde /incidentes
          // redirige a la misma URL y el router no se mueve
          if (!sesion.autenticado()) return '/login';
          return sesion.esAdmin() ? 'monitorizacion' : 'incidentes';
        },
      },
      {
        path: 'incidentes',
        title: 'Incidencias · Kaelum Security',
        loadComponent: () => import('./paginas/incidentes').then((m) => m.Incidentes),
      },
      {
        path: 'incidentes/nuevo',
        title: 'Reportar incidencia · Kaelum Security',
        loadComponent: () => import('./paginas/nuevo-incidente').then((m) => m.NuevoIncidente),
      },
      {
        path: 'incidentes/:id',
        title: 'Incidencia · Kaelum Security',
        loadComponent: () => import('./paginas/detalle').then((m) => m.Detalle),
      },
      {
        path: 'mi-empresa',
        canMatch: [soloWeb],
        title: 'Mi empresa · Kaelum Security',
        canActivate: [soloGestor],
        loadComponent: () => import('./paginas/mi-empresa').then((m) => m.MiEmpresa),
      },
      {
        path: 'usuarios',
        canMatch: [soloWeb],
        title: 'Usuarios · Kaelum Security',
        canActivate: [soloAdmin],
        loadComponent: () => import('./paginas/usuarios').then((m) => m.Usuarios),
      },
      {
        path: 'monitorizacion',
        title: 'Panel · Kaelum Security',
        canActivate: [soloAdmin],
        loadComponent: () => import('./paginas/monitorizacion').then((m) => m.Monitorizacion),
      },
      {
        path: 'eventos',
        title: 'Eventos · Kaelum Security',
        canActivate: [soloAdmin],
        loadComponent: () => import('./paginas/eventos').then((m) => m.Eventos),
      },
      {
        path: 'sensores',
        canMatch: [soloWeb],
        title: 'Sensores · Kaelum Security',
        canActivate: [soloAdmin],
        loadComponent: () => import('./paginas/sensores').then((m) => m.Sensores),
      },
      {
        path: 'clientes',
        canMatch: [soloWeb],
        title: 'Clientes · Kaelum Security',
        canActivate: [soloAdmin],
        loadComponent: () => import('./paginas/clientes').then((m) => m.ClientesPagina),
      },
      {
        path: 'auditoria',
        canMatch: [soloWeb],
        title: 'Auditoría · Kaelum Security',
        canActivate: [soloAdmin],
        loadComponent: () => import('./paginas/auditoria').then((m) => m.Auditoria),
      },
      {
        path: 'cuenta',
        title: 'Mi cuenta · Kaelum Security',
        loadComponent: () => import('./paginas/cuenta').then((m) => m.Cuenta),
      },
      {
        path: '**',
        title: 'No encontrado · Kaelum Security',
        loadComponent: () => import('./paginas/no-encontrado').then((m) => m.NoEncontrado),
      },
    ],
  },
];
