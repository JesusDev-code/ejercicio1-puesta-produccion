import { HttpErrorResponse, HttpInterceptorFn, HttpRequest, HttpResponse } from '@angular/common/http';
import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { catchError, switchMap, tap, throwError } from 'rxjs';

import { SesionBloqueada } from './bloqueo';
import { Conexion } from './conexion';
import { ENTORNO } from './entorno';
import { Sesion } from './sesion';

/**
 * Añade el Bearer a las llamadas a la API y gestiona el 401:
 * primero un refresco silencioso y se repite la petición una vez; si el refresco falla,
 * se borra la sesión y se vuelve al login.
 *
 * Las rutas /api/auth/* no llevan Bearer ni se reintentan: un 401 ahí es la respuesta final.
 */
export const interceptorApi: HttpInterceptorFn = (req, next) => {
  if (!req.url.startsWith('/api/') || req.url.startsWith('/api/auth/')) {
    return next(req);
  }

  const sesion = inject(Sesion);
  const router = inject(Router);
  const conToken = (r: HttpRequest<unknown>) => {
    const token = sesion.tokenAcceso();
    return token ? r.clone({ setHeaders: { Authorization: `Bearer ${token}` } }) : r;
  };

  return next(conToken(req)).pipe(
    catchError((error: unknown) => {
      if (!(error instanceof HttpErrorResponse) || error.status !== 401) {
        return throwError(() => error);
      }
      return sesion.refrescar().pipe(
        catchError((fallo: unknown) => {
          // Sin red no se sabe si la sesión sigue viva: no se cierra por perder la cobertura
          if (fallo instanceof HttpErrorResponse && fallo.status === 0) return throwError(() => fallo);
          // No ha puesto la huella: la sesión sigue guardada y se enseña la pantalla de bloqueo
          if (fallo instanceof SesionBloqueada) {
            sesion.bloquear();
            return throwError(() => error);
          }
          sesion.limpiar();
          void router.navigate(['/login'], { queryParams: { caducada: 1 } });
          return throwError(() => error);
        }),
        switchMap(() => next(conToken(req))),
      );
    }),
  );
};

/**
 * Va el último: completa las rutas /api/ con el origen de la API. Los demás trabajan siempre con
 * rutas relativas, y por eso el Bearer solo se añade a peticiones que acaban en la API propia.
 * Cada respuesta dice además si hay conexión.
 */
export const interceptorOrigen: HttpInterceptorFn = (req, next) => {
  const { api } = inject(ENTORNO);
  if (!api || !req.url.startsWith('/api/')) return next(req);

  const conexion = inject(Conexion);
  return next(req.clone({ url: api + req.url })).pipe(
    tap({
      next: (e) => {
        if (e instanceof HttpResponse) conexion.sinRed.set(false);
      },
      error: (e: unknown) => conexion.sinRed.set(e instanceof HttpErrorResponse && e.status === 0),
    }),
  );
};
