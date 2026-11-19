from fastapi import Request
from limits import parse
from slowapi import Limiter
from slowapi.util import get_remote_address

from app.config import obtener_configuracion
from app.errores import DemasiadasPeticiones

# Almacenamiento en memoria: válido con un único proceso de uvicorn.
# Con varios workers o réplicas habría que pasar a Redis (storage_uri).
limitador = Limiter(
    key_func=get_remote_address,
    enabled=obtener_configuracion().limitador_activo,
)

_LIMITE_GLOBAL = parse(obtener_configuracion().limite_global)


async def limite_global(request: Request) -> None:
    """Dependencia de toda la app: techo por IP para las rutas sin límite propio (anti-DoS).

    No se usa el SlowAPIASGIMiddleware de slowapi porque busca el endpoint solo en las rutas de
    primer nivel, y FastAPI anida las de cada router: no encontraría ninguno y lo dejaría todo
    sin límite. Una dependencia corre con la ruta ya resuelta, así que siempre sabe cuál es.

    Las rutas con @limitador.limit conservan solo su límite y @limitador.exempt las deja fuera.
    """
    if not limitador.enabled:
        return
    endpoint = request.scope.get("endpoint")
    if endpoint is None:
        return
    nombre = f"{endpoint.__module__}.{endpoint.__name__}"
    # Atributos internos de slowapi (versión fijada en uv.lock); los tests cubren el contrato
    if nombre in limitador._route_limits or nombre in limitador._exempt_routes:
        return
    if not limitador.limiter.hit(_LIMITE_GLOBAL, "global", get_remote_address(request)):
        raise DemasiadasPeticiones("Demasiadas peticiones: espera un minuto")
