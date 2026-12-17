from fastapi import APIRouter, BackgroundTasks, Request, status

from app.dependencias import Sesion, UsuarioOperativo
from app.esquemas import DispositivoEntrada
from app.limitador import limitador
from app.servicios import avisos

router = APIRouter(prefix="/dispositivos", tags=["dispositivos"])


# Cada alta nueva llama a AWS: límite propio, más bajo que el global
@router.post("")
@limitador.limit("20/minute")
async def registrar(
    request: Request,
    datos: DispositivoEntrada,
    usuario: UsuarioOperativo,
    sesion: Sesion,
    tareas: BackgroundTasks,
) -> dict[str, bool]:
    activo = await avisos.registrar(sesion, usuario, datos.token)
    tareas.add_task(avisos.retirar_sueltos)
    return {"activo": activo}


# POST y no DELETE: el identificador va en el cuerpo, nunca en la URL, para que no acabe en los
# registros de acceso
@router.post("/baja", status_code=status.HTTP_204_NO_CONTENT)
@limitador.limit("20/minute")
async def dar_de_baja(
    request: Request,
    datos: DispositivoEntrada,
    usuario: UsuarioOperativo,
    sesion: Sesion,
    tareas: BackgroundTasks,
) -> None:
    await avisos.dar_de_baja(sesion, usuario, datos.token)
    tareas.add_task(avisos.retirar_sueltos)
