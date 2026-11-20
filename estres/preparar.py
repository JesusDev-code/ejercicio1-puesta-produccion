"""Crea (o restablece) la empresa y las cuentas de la prueba de carga en un objetivo.

    uv run python preparar.py local
    uv run python preparar.py produccion

- Pide el email y la contraseña de un admin sin mostrarla y no la guarda.
- Crea la empresa `pruebas-carga` y una cuenta por rol, con contraseñas aleatorias.
- Escribe estres/.env.<objetivo>, que está en el .gitignore: nunca se sube.
- En producción NO crea cuenta de admin: la herramienta nunca tiene esas credenciales.
- Se puede repetir: si una cuenta ya existe, le restablece la contraseña.
"""

import getpass
import os
import secrets
import sys
from pathlib import Path

import requests

from objetivos import objetivos

EMPRESA = {"codigo": "pruebas-carga", "nombre": "Pruebas de carga", "sector": "Pruebas"}
TIMEOUT = 15


def _fallar(r: requests.Response, que: str) -> None:
    sys.exit(f"{que}: {r.status_code} {r.text[:200]}")


def entrar(api: str) -> dict[str, str]:
    email = input("Email de admin: ").strip()
    contrasena = getpass.getpass("Contraseña: ")
    r = requests.post(
        f"{api}/auth/login", json={"email": email, "contrasena": contrasena}, timeout=TIMEOUT
    )
    if r.status_code != 200:
        _fallar(r, "Login")
    datos = r.json()
    if datos.get("mfa_requerido"):
        codigo = input("Código MFA: ").strip()
        r = requests.post(
            f"{api}/auth/mfa", json={"desafio": datos["desafio"], "codigo": codigo}, timeout=TIMEOUT
        )
        if r.status_code != 200:
            _fallar(r, "MFA")
        datos = r.json()
    return {"Authorization": f"Bearer {datos['token_acceso']}"}


def empresa_id(api: str, cab: dict[str, str]) -> int:
    r = requests.post(f"{api}/empresas", json=EMPRESA, headers=cab, timeout=TIMEOUT)
    if r.status_code == 201:
        return r.json()["id"]
    if r.status_code != 409:
        _fallar(r, "Crear empresa")
    r = requests.get(f"{api}/empresas?limite=100", headers=cab, timeout=TIMEOUT)
    for e in r.json()["elementos"]:
        if e["codigo"] == EMPRESA["codigo"]:
            return e["id"]
    sys.exit("La empresa existe pero no aparece en el listado")


def cuenta(api: str, cab: dict[str, str], email: str, rol: str, empresa: int | None) -> str:
    contrasena = secrets.token_urlsafe(24)
    datos = {"email": email, "contrasena": contrasena, "rol": rol, "empresa_id": empresa}
    r = requests.post(f"{api}/usuarios", json=datos, headers=cab, timeout=TIMEOUT)
    if r.status_code == 201:
        return contrasena
    if r.status_code != 409:
        _fallar(r, f"Crear {email}")
    r = requests.get(f"{api}/usuarios", params={"email": email}, headers=cab, timeout=TIMEOUT)
    usuario = next((u for u in r.json()["elementos"] if u["email"] == email), None)
    if usuario is None:
        sys.exit(f"{email} existe pero no aparece en el listado")
    r = requests.patch(
        f"{api}/usuarios/{usuario['id']}/contrasena",
        json={"contrasena_nueva": contrasena},
        headers=cab,
        timeout=TIMEOUT,
    )
    if r.status_code != 204:
        _fallar(r, f"Restablecer {email}")
    return contrasena


def main() -> None:
    disponibles = objetivos()
    if len(sys.argv) != 2 or sys.argv[1] not in disponibles:
        sys.exit(f"Uso: uv run python preparar.py {{{'|'.join(sorted(disponibles))}}}")
    objetivo = disponibles[sys.argv[1]]
    print(f"Objetivo: {objetivo.nombre} ({objetivo.api})")

    cab = entrar(objetivo.api)
    eid = empresa_id(objetivo.api, cab)
    cuentas = [
        ("USUARIO", "carga.usuario@example.com", "usuario", eid),
        ("GESTOR", "carga.gestor@example.com", "gestor", eid),
        ("ANALISTA", "carga.analista@example.com", "analista", None),
    ]
    if not objetivo.produccion:
        cuentas.append(("ADMIN", "carga.admin@example.com", "admin", None))

    lineas = [f"# Generado por preparar.py para {objetivo.nombre}. NUNCA se sube al repo."]
    for clave, email, rol, empresa in cuentas:
        contrasena = cuenta(objetivo.api, cab, email, rol, empresa)
        lineas += [f"ESTRES_{clave}_EMAIL={email}", f"ESTRES_{clave}_CONTRASENA={contrasena}"]
        print(f"  {rol:<9} {email}")

    destino = Path(__file__).with_name(f".env.{objetivo.nombre}")
    # ESTRES_VIGILAR (las URLs de las demás apps del VPS) no es una credencial, pero tampoco va
    # al repo, que es público: vive en este fichero y se conserva al regenerarlo
    if destino.exists():
        lineas += [
            linea
            for linea in destino.read_text(encoding="utf-8").splitlines()
            if linea.startswith("ESTRES_VIGILAR=")
        ]
    # Solo legible por el propietario desde que se crea (en Linux/macOS; en Windows mandan las
    # ACL de la carpeta del usuario)
    fd = os.open(destino, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write("\n".join(lineas) + "\n")
    os.chmod(destino, 0o600)  # también si el fichero ya existía con permisos más abiertos
    print(f"Credenciales en {destino.name}")


if __name__ == "__main__":
    main()
