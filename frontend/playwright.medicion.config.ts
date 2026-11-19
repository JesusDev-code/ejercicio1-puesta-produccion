import { defineConfig, devices } from '@playwright/test';

/**
 * Medición de peticiones por minuto de un usuario real (no es un test de la CI).
 *
 * Navega por la app con un navegador real y cuenta lo que la web pide a la API, para saber si el
 * límite global por IP aguanta a muchas personas que comparten una IP pública (un aula, una
 * oficina). Usa las cuentas que genera estres/preparar.py. Ver medicion/README.md.
 */
export default defineConfig({
  testDir: './medicion',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  // Cada rol navega MEDICION_MINUTOS minutos: el timeout por prueba se calcula en la propia prueba
  timeout: 0,
  reporter: 'list',
  use: { trace: 'off', screenshot: 'off' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
