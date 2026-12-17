"""Avisos al móvil: qué se avisa y a quién.

- A un analista, cuando se le asigna una incidencia.
- A quien reportó una incidencia, cuando cambia de estado.
- A los administradores, cuando un sensor registra un evento crítico.

El texto es genérico a propósito: pasa por AWS y por Google y se lee con el teléfono bloqueado.
Solo lleva el identificador; el detalle lo pide la app a la API, que vuelve a comprobar permisos.

Todo corre después de responder a la petición y con su propia sesión de BD. Si AWS no contesta,
queda en el registro y Umbral sigue funcionando.
"""

import logging
import time
from datetime import datetime, timedelta

from sqlalchemy import Select, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import obtener_configuracion
from app.db import FabricaSesion
from app.modelos import Dispositivo, Rol, Usuario, ahora
from app.repositorios import RepositorioDispositivos
from app.seguridad import hashear_token
from app.servicios.canal_avisos import FalloCanal, obtener_canal

log = logging.getLogger("app.avisos")

MAXIMO_POR_USUARIO = 5
# Un escaneo masivo genera cientos de eventos en segundos: un aviso por empresa cada diez minutos
VENTANA_CRITICOS = 600
SERVICIO_DEMO = "generador-demo"

# empresa -> (cuándo salió el último aviso, eventos críticos desde entonces). En memoria, como el
# limitador: la API corre con un solo worker
_criticos: dict[int | None, tuple[float, int]] = {}


def _limite_de_uso() -> datetime:
    """Quien no abre la app en lo que dura una sesión ya no está dentro: no se le avisa."""
    return ahora() - timedelta(days=obtener_configuracion().refresco_dias)


async def registrar(sesion: AsyncSession, usuario: Usuario, token: str) -> bool:
    """Asocia este teléfono a la cuenta. False = los avisos no están activos o han fallado.

    Si el teléfono era de otra cuenta, pasa a esta: quien tiene el token tiene el teléfono, y así
    el dueño anterior deja de recibir avisos en él."""
    canal = obtener_canal()
    if canal is None:
        return False
    repo = RepositorioDispositivos(sesion)
    resumen = hashear_token(token)
    dispositivo = await repo.por_hash(resumen)
    if dispositivo is None:
        try:
            arn = await canal.registrar(token)
        except FalloCanal as error:
            log.warning("No se ha registrado un dispositivo: %s", error)
            return False
        sesion.add(Dispositivo(usuario_id=usuario.id, hash_token=resumen, arn=arn))
    else:
        dispositivo.usuario_id = usuario.id
        dispositivo.usado_en = ahora()
    try:
        await sesion.flush()
    except IntegrityError:
        # Dos registros a la vez del mismo teléfono: ya lo ha guardado el otro
        await sesion.rollback()
        return True
    await repo.borrar_sin_uso(_limite_de_uso())
    for sobrante in (await repo.de_usuario(usuario.id))[MAXIMO_POR_USUARIO:]:
        await sesion.delete(sobrante)
    await sesion.commit()
    return True


async def dar_de_baja(sesion: AsyncSession, usuario: Usuario, token: str) -> str | None:
    """Solo borra dispositivos propios. Devuelve el ARN para retirarlo también de AWS."""
    dispositivo = await RepositorioDispositivos(sesion).por_hash(hashear_token(token))
    if dispositivo is None or dispositivo.usuario_id != usuario.id:
        return None
    arn = dispositivo.arn
    await sesion.delete(dispositivo)
    await sesion.commit()
    return arn


async def retirar(arn: str) -> None:
    canal = obtener_canal()
    if canal is None:
        return
    try:
        await canal.borrar([arn])
    except FalloCanal as error:
        log.warning("No se ha retirado un dispositivo de AWS: %s", error)


async def _enviar(usuarios: Select, titulo: str, texto: str, datos: dict[str, str]) -> None:
    canal = obtener_canal()
    if canal is None:
        return
    try:
        async with FabricaSesion() as sesion:
            arns = await RepositorioDispositivos(sesion).arns_vigentes(usuarios, _limite_de_uso())
        if not arns:
            return
        # La conexión a la BD no se retiene mientras responde AWS
        caducados = await canal.enviar(arns, titulo, texto, datos)
        if caducados:
            async with FabricaSesion() as sesion:
                await RepositorioDispositivos(sesion).borrar_por_arn(caducados)
                await sesion.commit()
    except Exception:
        log.exception("No se ha enviado un aviso")


async def incidencia_asignada(incidente_id: int, analista_id: int) -> None:
    await _enviar(
        select(Usuario.id).where(Usuario.id == analista_id, Usuario.rol == Rol.analista),
        "Nueva incidencia asignada",
        "Abre Umbral para verla.",
        {"tipo": "incidencia", "id": str(incidente_id)},
    )


async def cambio_de_estado(incidente_id: int, reportante_id: int, autor_id: int) -> None:
    if reportante_id == autor_id:
        return
    await _enviar(
        select(Usuario.id).where(Usuario.id == reportante_id),
        "Una incidencia tuya ha cambiado de estado",
        "Abre Umbral para verla.",
        {"tipo": "incidencia", "id": str(incidente_id)},
    )


async def eventos_criticos(por_empresa: dict[int | None, int]) -> None:
    """Agrupa: lo que llega dentro de la ventana se suma al siguiente aviso de esa empresa."""
    momento = time.monotonic()
    total = 0
    for empresa_id, cuantos in por_empresa.items():
        ultimo, acumulados = _criticos.get(empresa_id, (None, 0))
        acumulados += cuantos
        if ultimo is not None and momento - ultimo < VENTANA_CRITICOS:
            _criticos[empresa_id] = (ultimo, acumulados)
            continue
        _criticos[empresa_id] = (momento, 0)
        total += acumulados
    if total:
        await _enviar(
            select(Usuario.id).where(Usuario.rol == Rol.admin),
            "Eventos críticos",
            f"Los sensores han registrado {total}."
            if total > 1
            else "Un sensor ha registrado un evento crítico.",
            {"tipo": "eventos"},
        )
