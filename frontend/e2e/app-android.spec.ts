import { existsSync, readFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';

import { Page, Route } from '@playwright/test';

import { expect, menu, test, unico } from './ayudas';
import { CONTRASENA, CUENTAS, INGESTA_TOKEN, PUERTOS } from './datos.mjs';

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
test.use({
  launchOptions: { args: ['--disable-features=LocalNetworkAccessChecks'] },
  // Un móvil pequeño: si cabe aquí, cabe en los demás
  viewport: { width: 360, height: 740 },
  hasTouch: true,
});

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
        {
          name: 'App',
          methods: [{ name: 'addListener' }, { name: 'removeListener' }, { name: 'minimizeApp', rtype: 'promise' }],
        },
      ],
      nativeCallback: (_complemento: string, metodo: string, _opciones: unknown, aviso: () => void) => {
        if (metodo === 'addListener') w['pulsarAtras'] = aviso;
        return Promise.resolve('1');
      },
      nativePromise: async (complemento: string, metodo: string, opciones?: { valor?: string }) => {
        if (complemento === 'App') {
          w['minimizada'] = metodo === 'minimizeApp';
          return undefined;
        }
        const valor = await llamar(metodo, opciones?.valor);
        return metodo === 'leer' ? { valor } : undefined;
      },
    };
  });
  return almacen;
}

const atras = (page: Page) => page.evaluate(() => (window as unknown as { pulsarAtras: () => void }).pulsarAtras());

/** Nada se sale de la pantalla por la derecha. Con CAPTURAS=carpeta, guarda además una imagen. */
async function sinCortes(page: Page, nombre: string): Promise<void> {
  const sobrantes = await page.evaluate(() => {
    const ancho = document.documentElement.clientWidth;
    return [...document.querySelectorAll('main *, nav *')]
      .filter((e) => !e.closest('app-glifos, thead, svg, [class*="halo"]') && e.getBoundingClientRect().right > ancho + 1)
      .map((e) => `${e.tagName}.${e.className}`);
  });
  if (process.env['CAPTURAS']) await page.screenshot({ path: `${process.env['CAPTURAS']}/${nombre}.png`, fullPage: true });
  expect(sobrantes, `elementos fuera de la pantalla en ${nombre}`).toEqual([]);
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

  await menu(page, 'Cuenta');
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

test('se reporta y se consulta una incidencia sin pantallas cortadas, con el botón atrás', async ({ page }) => {
  await prepararApp(page);
  await page.goto('https://localhost/');
  await expect(page.getByRole('button', { name: /Entrar/ })).toBeVisible();
  await sinCortes(page, 'login');
  await entrarEnApp(page, CUENTAS.ibarra, /\/incidentes$/);

  await menu(page, 'Reportar');
  const titulo = unico('Correo sospechoso recibido en el departamento de administración');
  await page.getByLabel('Título').fill(titulo);
  await page.getByRole('radio', { name: /Alta/ }).check();
  const categoria = page.getByRole('combobox', { name: 'Categoría' });
  await categoria.click();
  await expect(page.getByRole('listbox')).toBeVisible();
  await atras(page);
  await expect(page.getByRole('listbox')).toBeHidden();
  await expect(page).toHaveURL(/nuevo$/);
  await categoria.click();
  await page.getByRole('option').first().click();
  await page.getByLabel('Descripción').fill('https://example.com/' + 'a'.repeat(120));
  await sinCortes(page, 'reportar');
  await page.getByRole('button', { name: /Enviar reporte/ }).click();
  await expect(page.getByRole('heading', { name: titulo })).toBeVisible();
  await sinCortes(page, 'detalle');

  await menu(page, 'Incidencias');
  await expect(page.getByRole('link', { name: titulo })).toBeVisible();
  await sinCortes(page, 'incidencias');
  await page.getByRole('link', { name: titulo }).click();
  await expect(page).toHaveURL(/\/incidentes\/\d+$/);
  await atras(page);
  await expect(page).toHaveURL(/\/incidentes$/);
  await atras(page);
  expect(await page.evaluate(() => (window as unknown as { minimizada?: boolean }).minimizada)).toBe(true);
});

test('el admin ve panel, eventos y cuenta sin cortes, y la administración no está', async ({ page, request }) => {
  const envio = await request.post('/api/eventos', {
    headers: { 'X-Ingesta-Token': INGESTA_TOKEN },
    data: {
      eventos: [
        { origen_ip: '203.0.113.90', tipo: 'fichero_sensible', severidad: 'critica', metodo: 'GET', servicio: 'senuelo', ruta: `/${'copia-de-seguridad/'.repeat(6)}.env`, empresa: 'clinica-solana' },
      ],
    },
  });
  expect(envio.status()).toBe(202);
  await prepararApp(page);
  await entrarEnApp(page, CUENTAS.admin, /\/monitorizacion$/);
  await expect(page.getByRole('heading', { name: 'Por severidad' })).toBeVisible();
  await sinCortes(page, 'panel');
  await menu(page, 'Eventos');
  await expect(page.getByRole('button', { name: 'Revisado' }).first()).toBeVisible();
  await sinCortes(page, 'eventos');
  await page.getByRole('button', { name: 'Filtrar' }).click();
  await sinCortes(page, 'eventos-filtros');
  await menu(page, 'Cuenta');
  await expect(page.getByRole('heading', { name: 'Mi cuenta' })).toBeVisible();
  await sinCortes(page, 'cuenta');
  const barra = page.getByRole('navigation', { name: 'Principal' });
  await expect(barra.getByRole('link')).toHaveText([/Panel/, /Eventos/, /Incidencias/, /Reportar/, /Cuenta/]);
});

test('sin red avisa, y al abrir sin red no pide la contraseña', async ({ page }) => {
  const almacen = await prepararApp(page);
  await entrarEnApp(page, CUENTAS.ibarra, /\/incidentes$/);
  const cortar = (ruta: Route) => ruta.abort('internetdisconnected');
  await page.route(`${API_LOCAL}/api/**`, cortar);
  await menu(page, 'Cuenta');
  await expect(page.getByText(/^Sin conexión\./)).toBeVisible();
  await sinCortes(page, 'sin-red');

  const guardado = almacen.token;
  await page.goto('https://localhost/');
  await expect(page.getByRole('heading', { name: 'Sin conexión' })).toBeVisible();
  await sinCortes(page, 'arranque-sin-red');
  expect(almacen.token).toBe(guardado);
  const reintentar = page.getByRole('button', { name: 'Reintentar' });
  await reintentar.click();
  await expect(reintentar).toBeEnabled();

  await page.unroute(`${API_LOCAL}/api/**`, cortar);
  await reintentar.click();
  await page.waitForURL(/\/incidentes$/);
  await expect(page.getByText(/^Sin conexión\./)).toBeHidden();
});
