import { HttpClient } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';

/**
 * Si se puede hablar con la API. Solo se usa en la app: lo alimentan los avisos de red del
 * teléfono y el resultado de cada petición, porque tener wifi no garantiza llegar al servidor.
 */
@Injectable({ providedIn: 'root' })
export class Conexion {
  private readonly http = inject(HttpClient);
  readonly sinRed = signal(!navigator.onLine);

  constructor() {
    window.addEventListener('offline', () => this.sinRed.set(true));
    window.addEventListener('online', () => void this.comprobar());
  }

  /** El interceptor anota el resultado en `sinRed`; aquí solo se provoca una petición. */
  async comprobar(): Promise<void> {
    await firstValueFrom(this.http.get('/api/salud')).catch(() => undefined);
  }
}
