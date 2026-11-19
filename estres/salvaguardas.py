"""Corte automático y vigilante de los vecinos del VPS.

- Corte por umbrales: p95 y proporción de errores en una ventana deslizante de 10 s. Se calcula
  aquí y no con las estadísticas acumuladas de Locust, que tardan en reflejar un deterioro.
- Vigilante: durante una prueba en producción comprueba que las demás aplicaciones del VPS
  siguen respondiendo. Si alguna se degrada, la prueba se para: medir Umbral no justifica
  tumbar a sus vecinos.
"""

import logging
import time
from collections import deque

import gevent
import requests

from objetivos import Limites

log = logging.getLogger("estres")

VENTANA = 10  # segundos
MINIMO_MUESTRAS = 30  # no se corta con cuatro peticiones sueltas
VIGILANTE_CADA = 10
VIGILANTE_TIMEOUT = 5
VIGILANTE_LENTO = 3.0  # segundos; una respuesta así ya cuenta como degradada
VIGILANTE_FALLOS_SEGUIDOS = 2


class Ventana:
    def __init__(self) -> None:
        self._muestras: deque[tuple[float, float, bool]] = deque()

    def anotar(self, tiempo_ms: float, error: bool) -> None:
        self._muestras.append((time.monotonic(), tiempo_ms, error))

    def estado(self) -> tuple[int, float, float]:
        """(muestras, p95 en ms, proporción de errores) de los últimos VENTANA segundos."""
        limite = time.monotonic() - VENTANA
        while self._muestras and self._muestras[0][0] < limite:
            self._muestras.popleft()
        n = len(self._muestras)
        if n == 0:
            return 0, 0.0, 0.0
        tiempos = sorted(m[1] for m in self._muestras)
        p95 = tiempos[min(n - 1, int(n * 0.95))]
        errores = sum(1 for m in self._muestras if m[2]) / n
        return n, p95, errores


class Corte:
    """Guarda por qué se cortó la prueba, para el resumen final."""

    def __init__(self) -> None:
        self.motivo: str | None = None
        self.usuarios: int | None = None

    def cortar(self, environment, motivo: str) -> None:
        if self.motivo:
            return
        self.motivo = motivo
        self.usuarios = environment.runner.user_count
        log.error("CORTE AUTOMÁTICO con %d usuarios: %s", self.usuarios, motivo)
        environment.runner.quit()


def vigilar_umbrales(environment, ventana: Ventana, limites: Limites, corte: Corte) -> None:
    segundos = 0
    while not corte.motivo:
        gevent.sleep(1)
        segundos += 1
        n, p95, errores = ventana.estado()
        # Las estadísticas de Locust son acumuladas: este registro es el que muestra la evolución
        # real (por ejemplo, si el sistema se recupera tras un pico)
        if segundos % VENTANA == 0:
            log.info(
                "Ventana %ds · usuarios %d · %.1f req/s · p95 %.0f ms · errores %.1f%%",
                VENTANA,
                environment.runner.user_count,
                n / VENTANA,
                p95,
                errores * 100,
            )
        if n < MINIMO_MUESTRAS:
            continue
        if errores > limites.max_errores:
            corte.cortar(environment, f"errores {errores:.1%} > {limites.max_errores:.0%}")
        elif p95 > limites.max_p95_ms:
            corte.cortar(environment, f"p95 {p95:.0f} ms > {limites.max_p95_ms} ms")


def comprobar_vecino(url: str) -> str | None:
    """None si responde bien; si no, el motivo."""
    inicio = time.monotonic()
    try:
        r = requests.get(url, timeout=VIGILANTE_TIMEOUT, allow_redirects=False)
    except requests.RequestException as exc:
        return f"{url} no responde ({type(exc).__name__})"
    duracion = time.monotonic() - inicio
    if r.status_code >= 500:
        return f"{url} devuelve {r.status_code}"
    if duracion > VIGILANTE_LENTO:
        return f"{url} tarda {duracion:.1f} s"
    return None


def vigilar_vecinos(environment, urls: list[str], corte: Corte) -> None:
    fallos = dict.fromkeys(urls, 0)
    while not corte.motivo:
        gevent.sleep(VIGILANTE_CADA)
        for url in urls:
            motivo = comprobar_vecino(url)
            fallos[url] = fallos[url] + 1 if motivo else 0
            if motivo:
                log.warning("Vigilante: %s", motivo)
            if fallos[url] >= VIGILANTE_FALLOS_SEGUIDOS:
                corte.cortar(environment, f"vecino degradado: {motivo}")
                return
