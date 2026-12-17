# Pruebas de carga y estrés (Locust)

Miden si la API **aguanta**, no si **funciona** (eso lo cubren pytest, Playwright y Postman).
Se reparten entre los dos despliegues:

- **Local**: se busca el límite. Rampa hasta que algo rompe.
- **Producción**: solo se confirma. El VPS es compartido con Dokploy y otras aplicaciones, así que
  aquí nunca se busca el punto de ruptura.

**La campaña de capacidad es puntual**: se hizo una vez y se lanza a mano, para no cargar un servidor
compartido en cada cambio. La CI ejecuta solo el perfil `ci`, corto y contra una API levantada en el
propio runner. Resultados en [`docs/UMBRAL.md` §16](../docs/UMBRAL.md#16-pruebas-de-carga-y-estrés).

## Perfiles

| Perfil | Dónde | Qué hace | Qué responde |
|---|---|---|---|
| `carga` | local | 20 usuarios realistas durante 3 min | ¿Va bien con el uso normal? |
| `ci` | local (y la CI en cada push) | 40 usuarios durante 75 s, con un presupuesto: p95 de 500 ms, mediana de 400 ms en cada ruta, 1 % de errores y 500 peticiones como mínimo | ¿Este cambio ha degradado gravemente el rendimiento? |
| `estres` | local | +20 usuarios cada 30 s hasta que salta el corte | ¿Dónde rompe y qué falla primero? |
| `pico` | local | Ingesta: 5 sensores → 100 de golpe → 5 | ¿Se recupera tras una ráfaga? |
| `limitador` | local y producción | Fuerza bruta al login (límite propio, 5/min) e inundación de una ruta sin límite propio (límite global, 1200/min por IP) | ¿Corta con 429 en lugar de caerse? (protección anti-DoS) |
| `confirmacion` | producción | Rampa lenta a 20 usuarios, solo lecturas, 5 min | ¿El despliegue real cumple los umbrales? |

Usuarios simulados: **Cliente** (lista, abre y, solo en local, crea incidencias), **Analista**
(cola filtrada), **Admin** (panel de eventos; solo local), **Sensor** (lotes de ingesta; solo
local) y **Limitador**.

## Salvaguardas

La herramienta se protege a sí misma porque una herramienta de carga mal usada es un DoS:

- **Lista cerrada de objetivos** (`objetivos.py`): `local` (siempre `127.0.0.1`) o `produccion`.
  `-H/--host` se rechaza.
- **Topes de producción en el código**, no en parámetros: 20 usuarios, 1 usuario nuevo/s,
  300 s. Se aplican a cualquier perfil.
- **Perfiles permitidos por objetivo**: `estres` y `pico` no existen en producción.
- **Corte automático**: p95 o errores en una ventana deslizante de 10 s por encima del umbral
  (local: 2000 ms / 5 %; producción: 1500 ms / 2 %) paran la prueba.
- **Vigilante de vecinos** (obligatorio en producción): comprueba cada 10 s las URLs de
  `ESTRES_VIGILAR`. Si una ya va mal no se empieza, y si se degrada dos veces seguidas la
  prueba se para.
- **Solo `--headless` en producción** y solo modo local (sin `--master`/`--worker`): la
  interfaz web y los workers permitirían saltarse los topes.
- **Sin admin en producción** ni escrituras: solo lecturas con cuentas de una empresa dedicada.
- **Una sesión por cuenta**: el login (5/min por IP) se hace una vez y el token se reutiliza;
  el refresco va bajo un cerrojo porque los refresh tokens rotan.

## Uso

```bash
cd estres
uv sync

# 1. Cuentas de prueba (pide un admin; escribe .env.<objetivo>, que no se sube)
uv run python preparar.py local

# Opcional, recomendado para el perfil ci: 10.000 eventos para que el panel tenga datos
uv run python sembrar_eventos.py

# 2. Pruebas (los CSV van a resultados/, que tampoco se sube)
ESTRES_PERFIL=carga     uv run locust --headless --csv resultados/carga
ESTRES_PERFIL=estres    uv run locust --headless --csv resultados/estres
ESTRES_PERFIL=pico      uv run locust --headless --csv resultados/pico
ESTRES_PERFIL=limitador uv run locust --headless --csv resultados/limitador
```

En PowerShell, las variables se ponen antes: `$env:ESTRES_PERFIL='carga'; uv run locust --headless`.

Para medir la **capacidad** en local (perfil `estres`) y para el perfil `ci`, la API se levanta con el limitador
apagado: `LIMITADOR_ACTIVO=false docker compose up -d`. Todo Locust sale de una sola IP y el
límite global (1200/min) cortaría la rampa enseguida: se mediría el limitador, no la API. Para el
resto de perfiles, encendido (es el valor por defecto).

En producción el limitador no se puede apagar. Tras el perfil `limitador` tu IP queda cortada
hasta un minuto: espera antes de lanzar `confirmacion`.

**Código de salida:** 0 si todo va bien (y en `estres` cuando el corte marca el punto de
ruptura), 1 si el limitador no se comporta o
`ci` incumple su presupuesto, 2 si la prueba se cortó por un motivo de seguridad.

### Antivirus con inspección TLS

Si un antivirus intercepta HTTPS (Avast Web Shield, por ejemplo), las peticiones a producción
fallan con un error de certificado y, además, el antivirus añade latencia a cada medida.
Desactiva la inspección durante la prueba en lugar de confiar en su certificado.
