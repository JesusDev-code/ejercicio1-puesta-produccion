import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { Observable, defer, finalize, firstValueFrom, from, map, shareReplay } from 'rxjs';

import { AlmacenRefresco, ENTORNO } from './entorno';
import { DesafioMfa, ParTokens, TokenAcceso, Usuario } from './modelos';

/**
 * Estado de la sesión.
 *
 * - El token de acceso vive SOLO en memoria (una señal): ni localStorage ni sessionStorage,
 *   para que un XSS no tenga dónde leerlo de forma persistente.
 * - El token de refresco vive en una cookie HttpOnly que pone la API (/auth/web/*). Este
 *   código nunca lo ve: por eso al recargar la página la sesión se recupera con un refresco.
 * - En la app de Android no hay cookie: el origen es otro y SameSite=Strict no la enviaría. Se usan
 *   las rutas para clientes que no son navegador (/auth/*) y el token de refresco se guarda
 *   cifrado con el Keystore (ver `AlmacenRefresco`).
 */
@Injectable({ providedIn: 'root' })
export class Sesion {
  private readonly http = inject(HttpClient);
  private readonly almacen = inject(ENTORNO).almacen;
  private readonly rutas = this.almacen ? '/api/auth' : '/api/auth/web';
  private readonly token = signal<string | null>(null);
  private refrescoEnCurso: Observable<string> | null = null;

  readonly usuario = signal<Usuario | null>(null);
  readonly autenticado = computed(() => this.usuario() !== null);
  readonly esAdmin = computed(() => this.usuario()?.rol === 'admin');
  readonly esGestor = computed(() => this.usuario()?.rol === 'gestor');
  /** La app arrancó sin red: hay un token guardado, pero no se ha podido comprobar. */
  readonly sinComprobar = signal(false);
  /** Recién registrada y sin empresa: la consola entera le está cerrada. */
  readonly pendiente = computed(() => this.usuario()?.pendiente === true);
  /** Personal sin MFA: hasta activarlo, la consola le está cerrada. */
  readonly mfaPorActivar = computed(() => this.usuario()?.mfa_por_activar === true);

  tokenAcceso(): string | null {
    return this.token();
  }

  /**
   * Primer paso. Sin MFA, la sesión queda abierta y devuelve null. Con MFA devuelve el desafío,
   * que se completa con `completarMfa`: hasta entonces no hay ni token ni cookie.
   */
  async entrar(email: string, contrasena: string): Promise<string | null> {
    const r = await firstValueFrom(
      this.http.post<TokenAcceso | ParTokens | DesafioMfa>(`${this.rutas}/login`, { email, contrasena }),
    );
    if ('mfa_requerido' in r) return r.desafio;
    await this.guardar(r);
    await this.cargarUsuario();
    return null;
  }

  async completarMfa(desafio: string, codigo: string): Promise<void> {
    const r = await firstValueFrom(
      this.http.post<TokenAcceso | ParTokens>(`${this.rutas}/mfa`, { desafio, codigo }),
    );
    await this.guardar(r);
    await this.cargarUsuario();
  }

  /**
   * Un único refresco a la vez: si varias peticiones reciben 401 a la vez, todas esperan al
   * mismo. Dos refrescos en paralelo usarían la misma cookie dos veces, y la API lo trataría
   * como reutilización de un token robado y revocaría la familia entera.
   */
  refrescar(): Observable<string> {
    this.refrescoEnCurso ??= (
      this.almacen ? defer(() => from(this.refrescarConAlmacen(this.almacen!))) : this.refrescarConCookie()
    ).pipe(
      finalize(() => (this.refrescoEnCurso = null)),
      shareReplay(1),
    );
    return this.refrescoEnCurso;
  }

  /** Al arrancar: si hay un token de refresco válido, se recupera la sesión. */
  async restaurar(): Promise<void> {
    try {
      await firstValueFrom(this.refrescar());
      await this.cargarUsuario();
      this.sinComprobar.set(false);
    } catch (e) {
      this.limpiar();
      // En la app el token sigue guardado: pedir la contraseña por falta de cobertura sobra
      this.sinComprobar.set(this.almacen !== null && e instanceof HttpErrorResponse && e.status === 0);
    }
  }

  async cargarUsuario(): Promise<Usuario> {
    const usuario = await firstValueFrom(this.http.get<Usuario>('/api/usuarios/yo'));
    this.usuario.set(usuario);
    return usuario;
  }

  async salir(): Promise<void> {
    try {
      // En la web el token va en la cookie; en la app hay que mandarlo
      const cuerpo = this.almacen ? { token_refresco: await this.almacen.leer() } : null;
      if (!cuerpo || cuerpo.token_refresco) {
        await firstValueFrom(this.http.post(`${this.rutas}/logout`, cuerpo));
      }
    } catch {
      // Sin red el token no se revoca en la API, pero la sesión local se borra igual
    } finally {
      await this.almacen?.borrar().catch(() => undefined);
      this.limpiar();
    }
  }

  private refrescarConCookie(): Observable<string> {
    return this.http.post<TokenAcceso>(`${this.rutas}/refrescar`, null).pipe(
      map((r) => {
        this.token.set(r.token_acceso);
        return r.token_acceso;
      }),
    );
  }

  private async refrescarConAlmacen(almacen: AlmacenRefresco): Promise<string> {
    const token_refresco = await almacen.leer();
    // Mismo error que daría la API sin cookie: quien llama lo trata igual en la web y en la app
    if (!token_refresco) throw new HttpErrorResponse({ status: 401, statusText: 'Sin token de refresco' });
    try {
      const r = await firstValueFrom(
        this.http.post<ParTokens>(`${this.rutas}/refrescar`, { token_refresco }),
      );
      await this.guardar(r);
      return r.token_acceso;
    } catch (e) {
      // Solo se descarta si la API lo rechaza. Sin red sigue siendo bueno
      if (e instanceof HttpErrorResponse && e.status === 401) await almacen.borrar();
      throw e;
    }
  }

  /** Primero el refresco: la API ya ha anulado el anterior y perder el nuevo cerraría la sesión. */
  private async guardar(r: TokenAcceso | ParTokens): Promise<void> {
    if (this.almacen && 'token_refresco' in r) await this.almacen.guardar(r.token_refresco);
    this.token.set(r.token_acceso);
  }

  limpiar(): void {
    this.token.set(null);
    this.usuario.set(null);
  }
}
