import { Location } from '@angular/common';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { Atras } from './atras';
import { ENTORNO } from './entorno';
import { Sesion } from './sesion';

describe('Botón atrás de Android', () => {
  const esAdmin = signal(false);
  const bloqueada = signal(false);
  const router = { url: '/', navigateByUrl: vi.fn() };
  const location = { back: vi.fn() };
  const movil = { alPulsarAtras: vi.fn(), minimizar: vi.fn() };

  const pulsar = (url: string, admin = false) => {
    router.url = url;
    esAdmin.set(admin);
    TestBed.inject(Atras).pulsar();
  };

  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.configureTestingModule({
      providers: [
        { provide: ENTORNO, useValue: { api: '', almacen: null, movil } },
        { provide: Router, useValue: router },
        { provide: Location, useValue: location },
        { provide: Sesion, useValue: { esAdmin, bloqueada, sinComprobar: signal(false) } },
      ],
    });
  });

  it('en la pantalla inicial y en el login deja la app en segundo plano', () => {
    pulsar('/incidentes');
    pulsar('/monitorizacion', true);
    pulsar('/login?caducada=1');
    expect(movil.minimizar).toHaveBeenCalledTimes(3);
    expect(location.back).not.toHaveBeenCalled();
  });

  it('en otra pestaña vuelve a la inicial de cada rol', () => {
    pulsar('/cuenta');
    expect(router.navigateByUrl).toHaveBeenLastCalledWith('/incidentes');
    pulsar('/eventos?ip=203.0.113.7', true);
    expect(router.navigateByUrl).toHaveBeenLastCalledWith('/monitorizacion');
  });

  it('con la app bloqueada no navega por detrás', () => {
    bloqueada.set(true);
    pulsar('/incidentes/7');
    bloqueada.set(false);
    expect(movil.minimizar).toHaveBeenCalledTimes(1);
    expect(location.back).not.toHaveBeenCalled();
  });

  it('en un detalle vuelve a la pantalla anterior', () => {
    pulsar('/incidentes/7');
    expect(location.back).toHaveBeenCalledOnce();
    expect(movil.minimizar).not.toHaveBeenCalled();
  });

  it('con un desplegable abierto solo lo cierra', () => {
    const panel = document.createElement('div');
    panel.className = 'cdk-overlay-pane';
    document.body.append(panel);
    const tecla = vi.fn();
    document.addEventListener('keydown', tecla);
    pulsar('/cuenta');
    document.removeEventListener('keydown', tecla);
    panel.remove();
    expect(tecla.mock.calls[0][0].key).toBe('Escape');
    expect(router.navigateByUrl).not.toHaveBeenCalled();
  });
});
