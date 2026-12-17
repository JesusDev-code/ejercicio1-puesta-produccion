import { provideHttpClient, withXhr } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { Avisos, destinoDe } from './avisos';
import { AvisosMovil, ENTORNO } from './entorno';
import { Usuario } from './modelos';
import { Sesion } from './sesion';

const turno = () => new Promise((r) => setTimeout(r));
const TOKEN = 'identificador-de-firebase';

describe('Avisos', () => {
  let tocar: (datos: Record<string, unknown>) => void;
  let movil: AvisosMovil;
  let olvidados: number;
  let volver: () => void;
  let permiso: boolean;
  let avisos: Avisos;
  let sesion: Sesion;
  let backend: HttpTestingController;

  beforeEach(async () => {
    localStorage.clear();
    olvidados = 0;
    permiso = true;
    movil = {
      disponibles: async () => true,
      permitir: async () => permiso,
      identificador: async () => TOKEN,
      olvidar: async () => void olvidados++,
      alTocar: (accion) => void (tocar = accion),
    };
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withXhr()),
        provideHttpClientTesting(),
        { provide: ENTORNO, useValue: { api: '', almacen: null, movil: { avisos: movil, alVolver: (a: () => void) => void (volver = a) } } },
      ],
    });
    sesion = TestBed.inject(Sesion);
    avisos = TestBed.inject(Avisos);
    backend = TestBed.inject(HttpTestingController);
    await turno();
  });

  afterEach(() => {
    backend.verify();
    localStorage.clear();
  });

  async function activar(activo = true) {
    const r = avisos.activar();
    await turno();
    const p = backend.expectOne('/api/dispositivos');
    expect(p.request.body).toEqual({ token: TOKEN });
    p.flush({ activo });
    return r;
  }

  it('solo acepta los destinos esperados', () => {
    expect(destinoDe({ tipo: 'incidencia', id: '12' })).toBe('/incidentes/12');
    expect(destinoDe({ tipo: 'eventos' })).toBe('/eventos');
    for (const datos of [{}, { tipo: 'otro' }, { tipo: 'incidencia' }, { tipo: 'incidencia', id: '../cuenta' }, { tipo: 'incidencia', id: 'https://example.com' }]) {
      expect(destinoDe(datos)).toBeNull();
    }
  });

  it('sin permiso no llama a la API, y si el servidor no los tiene lo dice', async () => {
    permiso = false;
    expect(await avisos.activar()).toBe('sin-permiso');
    permiso = true;
    expect(await activar(false)).toBe('sin-servidor');
    expect(localStorage.length).toBe(0);
    expect(avisos.activos()).toBe(false);
  });

  it('una vez activados, se renueva el registro al abrir la sesión', async () => {
    expect(await activar()).toBe('activados');
    sesion.aperturas.set(1);
    TestBed.tick();
    await turno();
    backend.expectOne('/api/dispositivos').flush({ activo: true });
    await turno();
    expect(avisos.activos()).toBe(true);
  });

  it('al salir, el teléfono deja de recibir aunque no se pueda avisar a la API', async () => {
    await activar();
    await sesion.antesDeSalir!();
    expect(olvidados).toBe(1);
    expect(localStorage.length).toBe(0);
  });

  it('si se desactivan sin red, se repite al recuperarla', async () => {
    await activar();
    const olvidar = movil.olvidar;
    movil.olvidar = () => Promise.reject(new Error('sin red'));
    await avisos.desactivar();
    expect(olvidados).toBe(0);
    movil.olvidar = olvidar;
    window.dispatchEvent(new Event('online'));
    await turno();
    expect(olvidados).toBe(1);
    expect(localStorage.length).toBe(0);
  });

  it('al volver a la app renueva el registro como mucho una vez al día', async () => {
    await activar();
    vi.spyOn(sesion, 'tokenAcceso').mockReturnValue('acceso');
    volver();
    await turno();
    backend.expectNone('/api/dispositivos');
    const ahora = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(ahora + 25 * 60 * 60 * 1000);
    volver();
    await turno();
    backend.expectOne('/api/dispositivos').flush({ activo: true });
    await turno();
    vi.restoreAllMocks();
  });

  it('un aviso tocado con la app bloqueada se abre después, una sola vez', () => {
    const navegar = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    sesion.bloqueada.set(true);
    tocar({ tipo: 'incidencia', id: '7' });
    expect(navegar).not.toHaveBeenCalled();
    expect(avisos.tomarDestino()).toBe('/incidentes/7');
    expect(avisos.tomarDestino()).toBeNull();

    sesion.bloqueada.set(false);
    sesion.usuario.set({ id: 1 } as Usuario);
    tocar({ tipo: 'eventos' });
    expect(navegar).toHaveBeenCalledWith('/eventos');
  });
});
