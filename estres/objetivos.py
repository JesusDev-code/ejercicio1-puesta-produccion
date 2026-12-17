"""Lista cerrada de objetivos y límites de cada uno.

Una herramienta que acepta cualquier URL es, técnicamente, una herramienta de denegación de
servicio. Por eso el objetivo no se escribe: se elige por nombre de esta lista, y los topes de
producción son constantes del código, no parámetros que se puedan subir desde la terminal.
"""

import os
from dataclasses import dataclass
from pathlib import Path

PRODUCCION_WEB = "https://ejercicios-de-ciberseguridad-apiincident-d84d64-51-77-145-58.sslip.io"


@dataclass(frozen=True)
class Limites:
    max_usuarios: int  # usuarios simulados a la vez, como mucho
    max_ritmo: float  # usuarios nuevos por segundo, como mucho
    max_duracion: int  # segundos; al llegar, la prueba termina
    max_errores: float  # proporción de errores en la ventana de 10 s que corta la prueba
    max_p95_ms: int  # p95 en la ventana de 10 s que corta la prueba


@dataclass(frozen=True)
class Objetivo:
    nombre: str
    api: str
    produccion: bool
    limites: Limites
    perfiles: frozenset[str]


# En local se busca el punto de ruptura: el corte por p95 o errores ES el resultado.
LIMITES_LOCAL = Limites(
    max_usuarios=500, max_ritmo=20, max_duracion=900, max_errores=0.05, max_p95_ms=2000
)

# El VPS es compartido con Dokploy y el resto de aplicaciones: aquí solo se confirma.
LIMITES_PRODUCCION = Limites(
    max_usuarios=20, max_ritmo=1, max_duracion=300, max_errores=0.02, max_p95_ms=1500
)


@dataclass(frozen=True)
class Presupuesto:
    """Lo que el perfil `ci` exige al total de la prueba. Es un control de regresiones graves, no
    una medida de capacidad: los runners de GitHub son compartidos y su rendimiento varía."""

    max_p95_ms: int
    # Por ruta: en el total, una ruta con pocas peticiones se degradaría sin mover el p95. Se usa la
    # mediana porque con una docena de muestras el p95 es casi el máximo y fallaría al azar
    max_mediana_ruta_ms: int
    max_errores: float
    min_peticiones: int  # sin esto, una prueba que apenas envía tráfico pasaría siempre


PRESUPUESTO_CI = Presupuesto(
    max_p95_ms=500, max_mediana_ruta_ms=400, max_errores=0.01, min_peticiones=500
)


def _api_local() -> str:
    # Solo cambia el puerto, nunca el host: local es siempre la propia máquina
    puerto = int(os.environ.get("ESTRES_PUERTO_LOCAL", "8000"))
    if not 1 <= puerto <= 65535:
        raise SystemExit(f"ESTRES_PUERTO_LOCAL fuera de rango: {puerto}")
    return f"http://127.0.0.1:{puerto}/api"


def objetivos() -> dict[str, Objetivo]:
    return {
        "local": Objetivo(
            nombre="local",
            api=_api_local(),
            produccion=False,
            limites=LIMITES_LOCAL,
            perfiles=frozenset({"carga", "estres", "pico", "limitador", "ci"}),
        ),
        "produccion": Objetivo(
            nombre="produccion",
            api=f"{PRODUCCION_WEB}/api",
            produccion=True,
            limites=LIMITES_PRODUCCION,
            # Ni rampa hasta romper ni ráfaga de ingesta: en producción solo se confirma
            perfiles=frozenset({"confirmacion", "limitador"}),
        ),
    }


def cargar_entorno(nombre: str) -> None:
    """Lee estres/.env.<objetivo> (lo genera preparar.py y está en el .gitignore). Lo que ya
    esté en el entorno manda sobre el fichero."""
    fichero = Path(__file__).with_name(f".env.{nombre}")
    if not fichero.exists():
        return
    for linea in fichero.read_text(encoding="utf-8").splitlines():
        linea = linea.strip()
        if not linea or linea.startswith("#") or "=" not in linea:
            continue
        clave, valor = linea.split("=", 1)
        os.environ.setdefault(clave.strip(), valor.strip())


def objetivo_actual() -> Objetivo:
    nombre = os.environ.get("ESTRES_OBJETIVO", "local")
    disponibles = objetivos()
    if nombre not in disponibles:
        raise SystemExit(
            f"Objetivo desconocido: {nombre!r}. Permitidos: {', '.join(sorted(disponibles))}"
        )
    cargar_entorno(nombre)
    return disponibles[nombre]
