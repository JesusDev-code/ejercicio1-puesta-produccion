import { existsSync, readFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';

import { Page } from '@playwright/test';

import { expect, menu, test } from './ayudas';
import { CONTRASENA, CUENTAS, PUERTOS } from './datos.mjs';

/**
 * La compilación de la app de Android en un navegador: se carga desde https://localhost, como hace
 * Capacitor, con la CSP de index.android.html, y habla con la API real desde otro origen. Lo único
 * simulado es el almacén nativo (el Keystore solo existe en el teléfono).
 */
const DIST = resolve(__dirname, '..', 'dist', 'android', 'browser');
const API_LOCAL = `http://127.0.0.1:${PUERTOS.web}`;
const TIPOS: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

// Chrome pide permiso para llamar a la propia máquina. Solo afecta a la prueba: la API real es pública
test.use({ launchOptions: { args: ['--disable-features=LocalNetworkAccessChecks'] } });

const index = () => readFileSync(join(DIST, 'index.html'), 'utf8');
const apiProduccion = () => /connect-src (https:[^;]+);/.exec(index())![1];

/** Deja la app lista en la página. Devuelve el contenido del almacén nativo simulado. */
async function prepararApp(page: Page): Promise<{ token: string | null }> {
  const almacen: { token: string | null } = { token: null };
  const produccion = apiProduccion();
  // Ninguna prueba debe llegar a la API de producción
  await page.route(`${produccion}/**`, (ruta) => ruta.abort());
  await page.route('https://localhost/**', async (ruta) => {
    const pedido = join(DIST, new URL(ruta.request().url()).pathname);
    const fichero = extname(pedido) && existsSync(pedido) ? pedido : join(DIST, 'index.html');
    const extension = extname(fichero);
    const cuerpo = readFileSync(fichero);
    const texto = extension === '.html' || extension === '.js';
    await ruta.fulfill({
      contentType: TIPOS[extension] ?? 'application/octet-stream',
      body: texto ? cuerpo.toString('utf8').replaceAll(produccion, API_LOCAL) : cuerpo,
    });
  });
  await page.exposeFunction('almacenE2E', (accion: string, valor?: string) => {
    if (accion === 'guardar') almacen.token = valor ?? null;
    if (accion === 'borrar') almacen.token = null;
    return almacen.token;
  });
  // El puente nativo, como lo deja Capacitor en el WebView antes de cargar la página
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    const llamar = (accion: string, valor?: string) =>
      (w['almacenE2E'] as (accion: string, valor?: string) => Promise<string | null>)(accion, valor);
    w['androidBridge'] = {};
    w['Capacitor'] = {
      PluginHeaders: [
        { name: 'AlmacenSeguro', methods: ['leer', 'guardar', 'borrar'].map((name) => ({ name, rtype: 'promise' })) },
      ],
      nativePromise: async (_complemento: string, metodo: string, opciones?: { valor?: string }) => {
        const valor = await llamar(metodo, opciones?.valor);
        return metodo === 'leer' ? { valor } : undefined;
      },
    };
  });
  return almacen;
}

async function entrarEnApp(page: Page, email: string, destino: RegExp): Promise<void> {
  await page.goto('https://localhost/');
  await expect(page).toHaveURL('https://localhost/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Contraseña').fill(CONTRASENA);
  await page.getByRole('button', { name: /Entrar/ }).click();
  await page.waitForURL(destino);
}

test('la dirección de la API coincide en la CSP y en el código', () => {
  const fuente = readFileSync(resolve(DIST, '../../../src/app/core/plataforma.android.ts'), 'utf8');
  expect(fuente).toContain(`api: '${apiProduccion()}'`);
});

test('la app entra sin cookies, conserva la sesión y al salir la revoca', async ({ page, context, request }) => {
  const almacen = await prepararApp(page);
  await entrarEnApp(page, CUENTAS.ibarra, /\/incidentes$/);

  const primero = almacen.token;
  expect(primero).toBeTruthy();
  expect(await context.cookies()).toEqual([]);
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);

  // Cerrar y volver a abrir: la sesión sigue y el token de refresco ha rotado
  await page.goto('https://localhost/');
  await page.waitForURL(/\/incidentes$/);
  const segundo = almacen.token;
  expect(segundo).toBeTruthy();
  expect(segundo).not.toBe(primero);

  await page.getByRole('button', { name: 'Cerrar sesión' }).click();
  await expect(page).toHaveURL('https://localhost/login');
  expect(almacen.token).toBeNull();
  const reutilizado = await request.post(`${API_LOCAL}/api/auth/refrescar`, { data: { token_refresco: segundo } });
  expect(reutilizado.status()).toBe(401);
});

test('el admin recibe los eventos en vivo desde la app', async ({ page }) => {
  await prepararApp(page);
  await entrarEnApp(page, CUENTAS.admin, /\/monitorizacion$/);
  const flujo = page.waitForResponse((r) => r.url() === `${API_LOCAL}/api/eventos/stream`);
  await menu(page, 'Eventos');
  expect((await flujo).status()).toBe(200);
});
