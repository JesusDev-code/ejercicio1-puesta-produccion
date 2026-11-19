import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { Page, expect, test } from '@playwright/test';

/**
 * Peticiones por minuto que genera una persona usando la web, por rol.
 *
 * Navega con clics de verdad (nunca page.goto tras el login: recargaría la página y forzaría un
 * refresco de sesión que un usuario real no hace) y anota cada petición a /api. Al final
 * calcula el máximo en cualquier ventana de 60 s, que es como cuenta el límite global.
 */

const OBJETIVOS = {
  local: 'http://localhost:4200',
  produccion: 'https://ejercicios-de-ciberseguridad-apiincident-d84d64-51-77-145-58.sslip.io',
} as const;

type Objetivo = keyof typeof OBJETIVOS;
const objetivo = (process.env['MEDICION_OBJETIVO'] ?? 'local') as Objetivo;
if (!(objetivo in OBJETIVOS)) throw new Error(`MEDICION_OBJETIVO desconocido: ${objetivo}`);
const WEB = OBJETIVOS[objetivo];

const MINUTOS = Number(process.env['MEDICION_MINUTOS'] ?? '2');
// Pausa media entre acciones: 4 s es alguien trabajando con soltura; 2 s, alguien con mucha prisa
const PAUSA_MS = Number(process.env['MEDICION_PAUSA_MS'] ?? '4000');
const LIMITE_GLOBAL = Number(process.env['MEDICION_LIMITE'] ?? '1200');

// Rutas que no consumen del límite global: tienen límite propio o están exentas (app/limitador.py)
const FUERA_DEL_GLOBAL = [
  /\/api\/salud$/,
  /\/api\/eventos\/stream/,
  /\/api\/auth\/(web\/)?(login|mfa|refrescar|registro)$/,
  /\/api\/auth\/oauth\/[^/]+\/(inicio|callback)/,
];

// Lo que cada rol ve en el menú lateral
const SECCIONES: Record<string, string[]> = {
  admin: [
    '/monitorizacion',
    '/eventos',
    '/sensores',
    '/incidentes',
    '/clientes',
    '/usuarios',
    '/auditoria',
  ],
  analista: ['/incidentes', '/cuenta'],
  gestor: ['/incidentes', '/mi-empresa', '/cuenta'],
  usuario: ['/incidentes', '/cuenta'],
};

function leerCuentas(): Record<string, string> {
  const fichero = resolve(__dirname, '..', '..', 'estres', `.env.${objetivo}`);
  if (!existsSync(fichero)) return {};
  const valores: Record<string, string> = {};
  for (const linea of readFileSync(fichero, 'utf-8').split(/\r?\n/)) {
    const i = linea.indexOf('=');
    if (i > 0 && !linea.startsWith('#'))
      valores[linea.slice(0, i).trim()] = linea.slice(i + 1).trim();
  }
  return valores;
}

const CUENTAS = leerCuentas();

/** Máximo de peticiones en cualquier ventana de 60 s. */
function maximoEn60s(tiempos: number[]): number {
  let max = 0;
  let inicio = 0;
  for (let fin = 0; fin < tiempos.length; fin++) {
    while (tiempos[fin] - tiempos[inicio] >= 60_000) inicio++;
    max = Math.max(max, fin - inicio + 1);
  }
  return max;
}

const azar = <T>(lista: T[]): T => lista[Math.floor(Math.random() * lista.length)];

async function accion(page: Page, secciones: string[]): Promise<void> {
  const enIncidencias = new URL(page.url()).pathname === '/incidentes';
  const filas = page.locator('a.enlace-fila');
  const siguiente = page.getByRole('button', { name: 'Página siguiente' });
  const tirada = Math.random();
  if (enIncidencias && tirada < 0.4 && (await filas.count()) > 0) {
    await filas.nth(Math.floor(Math.random() * Math.min(await filas.count(), 10))).click();
  } else if (tirada < 0.55 && (await siguiente.isVisible()) && (await siguiente.isEnabled())) {
    await siguiente.click();
  } else {
    // a.item: el enlace del menú, no la tarjeta del usuario (que también lleva a /cuenta)
    await page.locator(`nav[aria-label="Principal"] a.item[href="${azar(secciones)}"]`).click();
  }
  await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined);
}

for (const rol of Object.keys(SECCIONES)) {
  const clave = rol.toUpperCase();
  const email = CUENTAS[`ESTRES_${clave}_EMAIL`];
  const contrasena = CUENTAS[`ESTRES_${clave}_CONTRASENA`];

  test(`peticiones por minuto: ${rol}`, async ({ page }) => {
    test.skip(
      !email || !contrasena,
      `sin cuenta de ${rol} en estres/.env.${objetivo} (preparar.py)`,
    );
    test.setTimeout((MINUTOS * 60 + 90) * 1000);

    await page.goto(`${WEB}/login`);
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Contraseña').fill(contrasena);
    await page.getByRole('button', { name: /Entrar/ }).click();
    await page.waitForURL(/\/(monitorizacion|incidentes)$/);

    // Se cuenta desde aquí: el login es una vez por sesión, no uso continuo
    const peticiones: { t: number; metodo: string; ruta: string; global: boolean }[] = [];
    page.on('request', (r) => {
      const url = new URL(r.url());
      if (!url.pathname.startsWith('/api/')) return;
      const global = !FUERA_DEL_GLOBAL.some((patron) => patron.test(url.pathname));
      peticiones.push({ t: Date.now(), metodo: r.method(), ruta: url.pathname, global });
    });

    const fin = Date.now() + MINUTOS * 60_000;
    let acciones = 0;
    while (Date.now() < fin) {
      await accion(page, SECCIONES[rol]);
      acciones++;
      await page.waitForTimeout(PAUSA_MS * (0.5 + Math.random()));
    }

    const globales = peticiones.filter((p) => p.global).map((p) => p.t);
    const resumen = {
      objetivo,
      rol,
      minutos: MINUTOS,
      pausa_media_ms: PAUSA_MS,
      acciones,
      peticiones: peticiones.length,
      cuentan_para_el_global: globales.length,
      media_por_minuto: Math.round(globales.length / MINUTOS),
      maximo_en_60s: maximoEn60s(globales),
      usuarios_que_caben_en_una_ip: Math.floor(LIMITE_GLOBAL / Math.max(1, maximoEn60s(globales))),
      por_ruta: Object.fromEntries(
        Object.entries(
          peticiones.reduce<Record<string, number>>((a, p) => {
            const ruta = `${p.metodo} ${p.ruta.replace(/\/\d+(?=\/|$)/g, '/[id]')}`;
            a[ruta] = (a[ruta] ?? 0) + 1;
            return a;
          }, {}),
        ).sort((x, y) => y[1] - x[1]),
      ),
    };

    const carpeta = resolve(__dirname, '..', '..', 'estres', 'resultados');
    mkdirSync(carpeta, { recursive: true });
    writeFileSync(
      resolve(carpeta, `navegacion-${objetivo}-${rol}-${PAUSA_MS}ms.json`),
      JSON.stringify(resumen, null, 2),
    );
    console.log(JSON.stringify(resumen, null, 2));
    expect(acciones).toBeGreaterThan(0);
  });
}
