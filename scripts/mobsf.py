"""Analiza un APK con MobSF y falla si hay hallazgos de gravedad alta que no estén aceptados.

Uso: python scripts/mobsf.py <apk> <informe.json>
MobSF escucha en MOBSF_URL (por defecto http://127.0.0.1:8000) con la clave MOBSF_CLAVE.
"""

import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

URL = os.environ.get("MOBSF_URL", "http://127.0.0.1:8000")
CLAVE = os.environ["MOBSF_CLAVE"]

# Hallazgos altos revisados: título que da MobSF -> en cuántos ficheros se acepta. Cada uno se
# explica en docs/app-movil.md. Uno nuevo, o el mismo en otro sitio, hace fallar la comprobación
ACEPTADOS: dict[str, int] = {
    # androidx.biometric crea una clave de prueba para saber si el sensor es de clase fuerte
    "The App uses the encryption mode CBC with PKCS5/PKCS7 padding. "
    "This configuration is vulnerable to padding oracle attacks.": 1,
}


def pedir(ruta: str, cuerpo: bytes, tipo: str) -> dict:
    peticion = urllib.request.Request(  # noqa: S310  (URL propia, no llega de fuera)
        URL + ruta, data=cuerpo, headers={"Authorization": CLAVE, "Content-Type": tipo}
    )
    with urllib.request.urlopen(peticion, timeout=900) as respuesta:  # noqa: S310
        return json.load(respuesta)


def formulario(ruta: str, **campos: str) -> dict:
    datos = urllib.parse.urlencode(campos).encode()
    return pedir(ruta, datos, "application/x-www-form-urlencoded")


def esperar() -> None:
    for _ in range(60):
        try:
            urllib.request.urlopen(URL + "/login/", timeout=5)  # noqa: S310
            return
        except (urllib.error.URLError, ConnectionError, TimeoutError):
            time.sleep(3)
    sys.exit("MobSF no ha arrancado")


def subir(apk: Path) -> str:
    limite = uuid.uuid4().hex
    cabecera = (
        f'--{limite}\r\nContent-Disposition: form-data; name="file"; filename="{apk.name}"\r\n'
        "Content-Type: application/octet-stream\r\n\r\n"
    )
    cuerpo = cabecera.encode() + apk.read_bytes() + f"\r\n--{limite}--\r\n".encode()
    return pedir("/api/v1/upload", cuerpo, f"multipart/form-data; boundary={limite}")["hash"]


def main() -> None:
    apk, destino = Path(sys.argv[1]), Path(sys.argv[2])
    esperar()
    resumen = subir(apk)
    formulario("/api/v1/scan", hash=resumen)
    informe = formulario("/api/v1/scorecard", hash=resumen)
    destino.parent.mkdir(parents=True, exist_ok=True)
    destino.write_text(json.dumps(informe, indent=2, ensure_ascii=False), encoding="utf-8")

    print(f"Puntuación de MobSF: {informe.get('security_score')}/100")
    altos = informe.get("high", [])
    for nivel in ("high", "warning"):
        for h in informe.get(nivel, []):
            print(f"  [{nivel}] {h.get('section')}: {h.get('title')}")
    nuevos = [
        h for h in altos if h["description"].count(".java, line") > ACEPTADOS.get(h["title"], -1)
    ]
    if nuevos:
        sys.exit(f"{len(nuevos)} hallazgos altos sin revisar")


if __name__ == "__main__":
    main()
