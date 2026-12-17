"""Por dónde salen los avisos al móvil. El resto de la API solo conoce la interfaz `Canal`:
cambiar de plataforma es escribir otra clase."""

import json
from typing import Protocol

import httpx
from botocore.auth import SigV4Auth
from botocore.awsrequest import AWSRequest
from botocore.credentials import Credentials

from app.config import obtener_configuracion

_TIEMPO_ESPERA = httpx.Timeout(15.0)


class FalloCanal(Exception):
    """El aviso no ha salido. Se registra y se sigue: nunca afecta a la petición del usuario."""


class Canal(Protocol):
    async def registrar(self, token: str) -> str: ...

    async def enviar(self, arns: list[str], titulo: str, texto: str, datos: dict) -> list[str]:
        """Devuelve los dispositivos que ya no existen."""
        ...

    async def borrar(self, arns: list[str]) -> None: ...


class CanalAmplify:
    """Invoca la función de AWS Amplify (movil-backend/) con una petición firmada (SigV4)."""

    def __init__(self, funcion: str, region: str, clave_id: str, clave_secreta: str):
        self._url = (
            f"https://lambda.{region}.amazonaws.com/2015-03-31/functions/{funcion}/invocations"
        )
        self._firma = SigV4Auth(Credentials(clave_id, clave_secreta), "lambda", region)

    async def _invocar(self, carga: dict) -> dict:
        peticion = AWSRequest(
            "POST",
            self._url,
            data=json.dumps(carga).encode(),
            headers={"Content-Type": "application/json"},
        )
        self._firma.add_auth(peticion)
        try:
            async with httpx.AsyncClient(timeout=_TIEMPO_ESPERA) as http:
                r = await http.post(
                    self._url, content=peticion.data, headers=dict(peticion.headers.items())
                )
            r.raise_for_status()
            # La función puede fallar con un 200: Lambda lo indica en esta cabecera
            if "X-Amz-Function-Error" in r.headers:
                raise FalloCanal("La función de avisos ha fallado")
            return r.json()
        except (httpx.HTTPError, ValueError) as error:
            raise FalloCanal(f"No se ha podido invocar la función: {error!r}") from error

    async def registrar(self, token: str) -> str:
        respuesta = await self._invocar({"accion": "registrar", "token": token})
        arn = respuesta.get("arn")
        if not isinstance(arn, str) or not arn.startswith("arn:"):
            raise FalloCanal("La función de avisos no ha devuelto un ARN")
        return arn

    async def enviar(self, arns: list[str], titulo: str, texto: str, datos: dict) -> list[str]:
        respuesta = await self._invocar(
            {"accion": "enviar", "arns": arns, "titulo": titulo, "texto": texto, "datos": datos}
        )
        return [a for a in respuesta.get("caducados", []) if a in arns]

    async def borrar(self, arns: list[str]) -> None:
        await self._invocar({"accion": "borrar", "arns": arns})


def obtener_canal() -> Canal | None:
    """None = avisos desactivados en este entorno."""
    c = obtener_configuracion()
    if not (c.avisos_funcion and c.avisos_clave_id and c.avisos_clave_secreta):
        return None
    return CanalAmplify(
        c.avisos_funcion, c.avisos_region, c.avisos_clave_id, c.avisos_clave_secreta
    )
