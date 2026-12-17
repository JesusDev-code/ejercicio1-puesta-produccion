"""Llena la tabla de eventos antes de medir: con la tabla vacía, las consultas del panel responden
rápido aunque estén mal hechas.

    uv run python sembrar_eventos.py

Solo contra local (la dirección sale de objetivos.py), con el token de ingesta de desarrollo.
"""

import os
import random
import sys

import requests

from objetivos import objetivos

EVENTOS = 10_000
LOTE = 100  # máximo que admite la API por petición
TIPOS = ["sondeo_rutas", "fichero_sensible", "fuerza_bruta", "inyeccion", "escaner"]
RUTAS = ["/wp-login.php", "/.env", "/admin", "/phpmyadmin/", "/.git/config", "/login"]
INGESTA_TOKEN = os.environ.get(
    "ESTRES_INGESTA_TOKEN", "ingesta-de-desarrollo-local-no-usar-en-produccion"
)


def evento() -> dict[str, str]:
    return {
        # 203.0.113.0/24: rango reservado para documentación (RFC 5737), nunca real
        "origen_ip": f"203.0.113.{random.randint(1, 254)}",
        "tipo": random.choice(TIPOS),
        "severidad": random.choice(["baja", "media", "alta"]),
        "metodo": "GET",
        "ruta": random.choice(RUTAS),
        "agente": "estres-umbral",
        "servicio": "carga",
    }


def main() -> None:
    api = objetivos()["local"].api
    with requests.Session() as sesion:
        for _ in range(EVENTOS // LOTE):
            r = sesion.post(
                f"{api}/eventos",
                json={"eventos": [evento() for _ in range(LOTE)]},
                headers={"X-Ingesta-Token": INGESTA_TOKEN},
                timeout=30,
            )
            if r.status_code != 202:
                sys.exit(f"Ingesta: {r.status_code} {r.text[:200]}")
    print(f"{EVENTOS} eventos en {api}")


if __name__ == "__main__":
    main()
