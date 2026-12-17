import { provideHttpClient, withInterceptors, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';

import { SesionBloqueada } from './bloqueo';
import { AlmacenRefresco, ENTORNO } from './entorno';
import { interceptorApi, interceptorOrigen } from './interceptor';
import { Sesion } from './sesion';

const API = 'https://api.example.com';
const PAR = { token_acceso: 'acceso-1', token_refresco: 'refresco-1', tipo_token: 'bearer', expira_en_segundos: 900 };
const USUARIO = { id: 1, email: 'ana@ibarra.example.com', rol: 'usuario' };

/** La lectura y la escritura del almacén son promesas: hay que dejarlas terminar. */
const turno = () => new Promise((r) => setTimeout(r));

describe('Sesion en la app de Android', () => {
  let guardado: string | null;
  let almacen: AlmacenRefresco;
  let sesion: Sesion;
  let backend: HttpTestingController;

  beforeEach(() => {
    guardado = null;
    almacen = {
      leer: async () => guardado,
      guardar: async (t) => void (guardado = t),
      borrar: async () => void (guardado = null),
    };
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withXhr(), withInterceptors([interceptorApi, interceptorOrigen])),
        provideHttpClientTesting(),
        { provide: ENTORNO, useValue: { api: API, almacen, movil: null } },
      ],
    });
    sesion = TestBed.inject(Sesion);
    backend = TestBed.inject(HttpTestingController);
  });

  afterEach(() => backend.verify());

  it('entra por la ruta sin cookie y guarda el refresco solo en el almacén', async () => {
    const entrada = sesion.entrar('ana@ibarra.example.com', 'x');
    backend.expectOne(`${API}/api/auth/login`).flush(PAR);
    await turno();
    const yo = backend.expectOne(`${API}/api/usuarios/yo`);
    expect(yo.request.headers.get('Authorization')).toBe('Bearer acceso-1');
    yo.flush(USUARIO);
    await entrada;

    expect(guardado).toBe('refresco-1');
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('si no se puede guardar el refresco, no abre la sesión', async () => {
    almacen.guardar = () => Promise.reject(new Error('Keystore'));
    const entrada = sesion.entrar('ana@ibarra.example.com', 'x');
    const fallo = expect(entrada).rejects.toThrow('Keystore');
    backend.expectOne(`${API}/api/auth/login`).flush(PAR);
    await fallo;
    expect(sesion.tokenAcceso()).toBeNull();
  });

  it('al refrescar envía el token guardado y lo cambia por el nuevo', async () => {
    guardado = 'refresco-1';
    const a = firstValueFrom(sesion.refrescar());
    const b = firstValueFrom(sesion.refrescar());
    await turno();
    const peticion = backend.expectOne(`${API}/api/auth/refrescar`);
    expect(peticion.request.body).toEqual({ token_refresco: 'refresco-1', intento: expect.stringMatching(/^[0-9a-f]{64}$/) });
    peticion.flush({ ...PAR, token_acceso: 'acceso-2', token_refresco: 'refresco-2' });
    expect(await a).toBe('acceso-2');
    expect(await b).toBe('acceso-2');
    expect(guardado).toBe('refresco-2');
  });

  it('sin token guardado no llama a la API', async () => {
    await sesion.restaurar();
    expect(sesion.autenticado()).toBe(false);
  });

  it('un refresco rechazado borra el token; un fallo de red lo conserva', async () => {
    guardado = 'refresco-1';
    const sinRed = sesion.restaurar();
    await turno();
    backend.expectOne(`${API}/api/auth/refrescar`).error(new ProgressEvent('error'));
    await sinRed;
    expect(sesion.sinComprobar()).toBe(true);
    expect(guardado).toBe('refresco-1');

    const rechazado = sesion.restaurar();
    await turno();
    backend.expectOne(`${API}/api/auth/refrescar`).flush(null, { status: 401, statusText: 'No' });
    await rechazado;
    expect(sesion.sinComprobar()).toBe(false);
    expect(guardado).toBeNull();
  });

  it('sin la huella queda bloqueada y conserva el token; al ponerla se abre', async () => {
    guardado = 'refresco-1';
    const leer = almacen.leer;
    almacen.leer = () => Promise.reject(new SesionBloqueada());
    await sesion.restaurar();
    expect(sesion.bloqueada()).toBe(true);
    expect(sesion.sinComprobar()).toBe(false);
    expect(guardado).toBe('refresco-1');

    almacen.leer = leer;
    const abierta = sesion.restaurar();
    await turno();
    backend.expectOne(`${API}/api/auth/refrescar`).flush(PAR);
    await turno();
    backend.expectOne(`${API}/api/usuarios/yo`).flush(USUARIO);
    await abierta;
    expect(sesion.bloqueada()).toBe(false);
    expect(sesion.autenticado()).toBe(true);
    expect(sesion.aperturas()).toBe(1);
  });

  it('salir con la app bloqueada no pide la huella y borra el token', async () => {
    guardado = 'refresco-1';
    almacen.leer = () => Promise.reject(new SesionBloqueada());
    await sesion.restaurar();
    const leer = vi.spyOn(almacen, 'leer');
    await sesion.salir();
    expect(leer).not.toHaveBeenCalled();
    expect(guardado).toBeNull();
    expect(sesion.bloqueada()).toBe(false);
  });

  it('si se pierde la respuesta, repite con la misma clave de intento', async () => {
    guardado = 'refresco-1';
    const claves: string[] = [];
    for (let i = 0; i < 2; i++) {
      const r = firstValueFrom(sesion.refrescar()).catch(() => null);
      await turno();
      const p = backend.expectOne(`${API}/api/auth/refrescar`);
      claves.push(p.request.body.intento);
      if (i === 0) p.error(new ProgressEvent('error'));
      else p.flush(PAR);
      await r;
    }
    expect(claves[1]).toBe(claves[0]);
  });

  it('un refresco en marcha al bloquear no abre la app sin la huella', async () => {
    guardado = 'refresco-1';
    const enMarcha = firstValueFrom(sesion.refrescar());
    await turno();
    const peticion = backend.expectOne(`${API}/api/auth/refrescar`);
    sesion.bloquear();
    almacen.leer = () => Promise.reject(new SesionBloqueada());
    const apertura = sesion.restaurar();
    peticion.flush(PAR);
    await enMarcha;
    await apertura;
    expect(sesion.bloqueada()).toBe(true);
    expect(sesion.tokenAcceso()).toBeNull();
    // Y una petición suelta tampoco saca el diálogo
    const leer = vi.spyOn(almacen, 'leer');
    await expect(firstValueFrom(sesion.refrescar())).rejects.toThrow(SesionBloqueada);
    expect(leer).not.toHaveBeenCalled();
  });

  it('salir revoca el token en la API y lo borra del teléfono, también sin red', async () => {
    guardado = 'refresco-1';
    const salida = sesion.salir();
    await turno();
    const peticion = backend.expectOne(`${API}/api/auth/logout`);
    expect(peticion.request.body).toEqual({ token_refresco: 'refresco-1' });
    peticion.error(new ProgressEvent('error'));
    await salida;
    expect(guardado).toBeNull();
    expect(sesion.tokenAcceso()).toBeNull();
  });
});
