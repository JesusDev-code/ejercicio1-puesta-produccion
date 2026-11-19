"""Una sesión por cuenta, compartida por todos los usuarios simulados de ese rol.

El login admite 5 intentos por minuto y por IP: si cada usuario simulado hiciera login, la
prueba mediría el limitador y no la API. Así que se entra una vez por cuenta y el token se
reutiliza. El refresco va bajo un cerrojo porque los refresh tokens rotan y su reutilización
revoca toda la familia: dos usuarios refrescando a la vez tumbarían la sesión.
"""

import time

import gevent.lock
import requests

TIMEOUT = 10


class ErrorDeSesion(Exception):
    pass


class SesionCompartida:
    def __init__(self, api: str, email: str, contrasena: str):
        self.api = api
        self.email = email
        self._contrasena = contrasena
        self._cerrojo = gevent.lock.Semaphore()
        self._acceso: str | None = None
        self._refresco: str | None = None
        self._renovar_en = 0.0

    def _guardar(self, datos: dict) -> None:
        if "token_acceso" not in datos:
            # La cuenta tiene MFA: una cuenta de carga no debería tenerlo
            raise ErrorDeSesion(f"{self.email}: el login pide MFA; usa una cuenta sin MFA")
        self._acceso = datos["token_acceso"]
        self._refresco = datos["token_refresco"]
        # Se renueva al 80 % de la vida del token, con margen para las peticiones en vuelo
        self._renovar_en = time.monotonic() + datos["expira_en_segundos"] * 0.8

    def _entrar(self) -> None:
        r = requests.post(
            f"{self.api}/auth/login",
            json={"email": self.email, "contrasena": self._contrasena},
            timeout=TIMEOUT,
        )
        if r.status_code != 200:
            raise ErrorDeSesion(f"{self.email}: login devolvió {r.status_code}")
        self._guardar(r.json())

    def _refrescar(self) -> None:
        r = requests.post(
            f"{self.api}/auth/refrescar",
            json={"token_refresco": self._refresco},
            timeout=TIMEOUT,
        )
        if r.status_code == 200:
            self._guardar(r.json())
        else:
            self._entrar()

    def cabeceras(self) -> dict[str, str]:
        with self._cerrojo:
            if self._acceso is None:
                self._entrar()
            elif time.monotonic() >= self._renovar_en:
                self._refrescar()
            return {"Authorization": f"Bearer {self._acceso}"}
