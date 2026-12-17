import httpx
import pytest
from sqlalchemy import select, update

from app.config import obtener_configuracion
from app.db import FabricaSesion
from app.modelos import Dispositivo, ahora
from app.servicios import avisos, canal_avisos
from app.servicios.canal_avisos import CanalAmplify, FalloCanal
from tests.conftest import CONTRASENA, crear_incidente

TOKEN = "telefono-uno:" + "a" * 40
TOKEN_2 = "telefono-dos:" + "b" * 40


class CanalFalso:
    def __init__(self):
        self.enviados: list[dict] = []
        self.borrados: list[str] = []
        self.registros = 0
        self.caducados: list[str] = []
        self.fallo = False

    async def registrar(self, token: str) -> str:
        if self.fallo:
            raise FalloCanal("sin AWS")
        self.registros += 1
        return f"arn:aws:sns:eu-west-1:1:endpoint/GCM/umbral/{token[:12]}"

    async def enviar(self, arns, titulo, texto, datos):
        if self.fallo:
            raise FalloCanal("sin AWS")
        self.enviados.append({"arns": arns, "titulo": titulo, "texto": texto, "datos": datos})
        return self.caducados

    async def borrar(self, arns):
        if self.fallo:
            raise FalloCanal("sin AWS")
        self.borrados += arns


@pytest.fixture
def canal(monkeypatch):
    falso = CanalFalso()
    monkeypatch.setattr(avisos, "obtener_canal", lambda: falso)
    avisos._criticos.clear()
    return falso


async def registrar(cliente, cab, token=TOKEN):
    r = await cliente.post("/dispositivos", json={"token": token}, headers=cab)
    assert r.status_code == 200, r.text
    return r.json()["activo"]


async def guardados() -> list[Dispositivo]:
    """Los que reciben avisos."""
    return [d for d in await filas() if d.usuario_id is not None]


async def filas() -> list[Dispositivo]:
    async with FabricaSesion() as sesion:
        return list(await sesion.scalars(select(Dispositivo).order_by(Dispositivo.id)))


async def test_sin_configurar_no_se_guarda_nada(cliente, actores):
    assert await registrar(cliente, actores.cab["analista"]) is False
    assert await guardados() == []


async def test_registrar_exige_sesion_y_un_token_valido(cliente, actores, canal):
    assert (await cliente.post("/dispositivos", json={"token": TOKEN})).status_code == 401
    for malo in ("corto", "a" * 30 + "<script>", "a" * 5000):
        r = await cliente.post(
            "/dispositivos", json={"token": malo}, headers=actores.cab["usuario"]
        )
        assert r.status_code == 422


async def test_volver_a_registrar_no_repite_la_llamada_ni_guarda_el_token(cliente, actores, canal):
    assert await registrar(cliente, actores.cab["analista"]) is True
    assert await registrar(cliente, actores.cab["analista"]) is True
    assert canal.registros == 1
    (d,) = await guardados()
    assert TOKEN not in (d.hash_token, d.arn)


async def test_un_telefono_que_cambia_de_cuenta_deja_de_avisar_a_la_anterior(
    cliente, actores, canal
):
    await registrar(cliente, actores.cab["analista"])
    await registrar(cliente, actores.cab["usuario"])
    (d,) = await guardados()
    assert d.usuario_id == actores.ids["usuario"]


async def test_tope_de_dispositivos_por_cuenta(cliente, actores, canal):
    for i in range(avisos.MAXIMO_POR_USUARIO + 2):
        await registrar(cliente, actores.cab["analista"], f"telefono-{i:03d}:" + "c" * 40)
    assert len(await guardados()) == avisos.MAXIMO_POR_USUARIO


async def test_nadie_da_de_baja_el_dispositivo_de_otro(cliente, actores, canal):
    await registrar(cliente, actores.cab["analista"])
    r = await cliente.post(
        "/dispositivos/baja", json={"token": TOKEN}, headers=actores.cab["usuario"]
    )
    assert r.status_code == 204
    assert len(await guardados()) == 1
    assert canal.borrados == []

    await cliente.post("/dispositivos/baja", json={"token": TOKEN}, headers=actores.cab["analista"])
    assert await filas() == []
    assert len(canal.borrados) == 1


async def test_asignar_avisa_solo_al_analista_y_sin_datos_de_la_incidencia(cliente, actores, canal):
    await registrar(cliente, actores.cab["analista"])
    await registrar(cliente, actores.cab["analista2"], TOKEN_2)
    inc = await crear_incidente(cliente, actores.cab["usuario"], titulo="Fuga de nóminas")
    r = await cliente.patch(
        f"/incidentes/{inc['id']}/asignar",
        json={"analista_id": actores.ids["analista"]},
        headers=actores.cab["admin"],
    )
    assert r.status_code == 200
    (envio,) = canal.enviados
    assert len(envio["arns"]) == 1 and TOKEN[:12] in envio["arns"][0]
    assert envio["datos"] == {"tipo": "incidencia", "id": str(inc["id"])}
    assert "nóminas" not in str(envio) and "test.com" not in str(envio)


async def test_cambio_de_estado_avisa_a_quien_la_reporto(cliente, actores, canal):
    await registrar(cliente, actores.cab["usuario"])
    inc = await crear_incidente(cliente, actores.cab["usuario"])
    ruta = f"/incidentes/{inc['id']}"
    await cliente.patch(
        f"{ruta}/asignar",
        json={"analista_id": actores.ids["analista"]},
        headers=actores.cab["admin"],
    )
    assert canal.enviados == []
    r = await cliente.patch(
        f"{ruta}/estado", json={"estado": "en_analisis"}, headers=actores.cab["analista"]
    )
    assert r.status_code == 200
    assert len(canal.enviados) == 1


async def test_no_se_avisa_al_autor_del_cambio(canal):
    await avisos.cambio_de_estado(1, reportante_id=7, autor_id=7)
    assert canal.enviados == []


async def test_si_aws_falla_la_peticion_sale_bien(cliente, actores, canal):
    await registrar(cliente, actores.cab["analista"])
    canal.fallo = True
    inc = await crear_incidente(cliente, actores.cab["usuario"])
    r = await cliente.patch(
        f"/incidentes/{inc['id']}/asignar",
        json={"analista_id": actores.ids["analista"]},
        headers=actores.cab["admin"],
    )
    assert r.status_code == 200
    assert await registrar(cliente, actores.cab["analista"], TOKEN_2) is False


async def test_cambiar_la_contrasena_retira_los_dispositivos(cliente, actores, canal):
    await registrar(cliente, actores.cab["analista"])
    r = await cliente.patch(
        "/usuarios/yo/contrasena",
        json={"contrasena_actual": CONTRASENA, "contrasena_nueva": "otra-contrasena-larga-1"},
        headers=actores.cab["analista"],
    )
    assert r.status_code == 204
    assert await guardados() == []


async def test_los_dispositivos_sueltos_se_borran_de_aws_y_si_falla_se_reintenta(
    cliente, actores, canal
):
    await registrar(cliente, actores.cab["analista"])
    async with FabricaSesion() as sesion:
        await sesion.execute(update(Dispositivo).values(usuario_id=None))
        await sesion.commit()
    canal.fallo = True
    await avisos.retirar_sueltos()
    assert len(await filas()) == 1
    canal.fallo = False
    await avisos.retirar_sueltos()
    assert await filas() == []
    assert len(canal.borrados) == 1


async def test_no_se_avisa_a_telefonos_sin_uso_ni_a_cuentas_o_empresas_de_baja(
    cliente, actores, canal
):
    await registrar(cliente, actores.cab["usuario"])
    reportante = actores.ids["usuario"]
    await avisos.cambio_de_estado(1, reportante, 0)
    assert len(canal.enviados) == 1

    r = await cliente.patch(
        f"/empresas/{actores.empresa.id}", json={"activa": False}, headers=actores.cab["admin"]
    )
    assert r.status_code == 200
    await avisos.cambio_de_estado(1, reportante, 0)
    assert len(canal.enviados) == 1

    await registrar(cliente, actores.cab["analista"], TOKEN_2)
    async with FabricaSesion() as sesion:
        await sesion.execute(update(Dispositivo).values(usado_en=ahora().replace(year=2020)))
        await sesion.commit()
    await avisos.incidencia_asignada(1, actores.ids["analista"])
    assert len(canal.enviados) == 1


async def test_al_registrar_se_purgan_los_telefonos_sin_uso(cliente, actores, canal):
    await registrar(cliente, actores.cab["usuario"])
    async with FabricaSesion() as sesion:
        await sesion.execute(update(Dispositivo).values(usado_en=ahora().replace(year=2020)))
        await sesion.commit()
    await registrar(cliente, actores.cab["analista"], TOKEN_2)
    (queda,) = await guardados()
    assert queda.usuario_id == actores.ids["analista"]


async def test_los_dispositivos_caducados_se_borran(cliente, actores, canal):
    await registrar(cliente, actores.cab["analista"])
    canal.caducados = [(await guardados())[0].arn]
    await avisos.incidencia_asignada(1, actores.ids["analista"])
    assert await guardados() == []


async def test_eventos_criticos_agrupados_por_empresa_y_sin_los_de_demo(
    cliente, actores, canal, monkeypatch
):
    monkeypatch.setattr(obtener_configuracion(), "ingesta_token", "t" * 32)
    reloj = [1000.0]
    monkeypatch.setattr(avisos.time, "monotonic", lambda: reloj[0])
    await registrar(cliente, actores.cab["admin"])
    await registrar(cliente, actores.cab["analista"], TOKEN_2)

    async def ingestar(cuantos: int, **cambios):
        evento = {
            "origen_ip": "203.0.113.7",
            "tipo": "inyeccion",
            "severidad": "critica",
            "metodo": "GET",
            "ruta": "/",
            "empresa": "empresa-pruebas",
            **cambios,
        }
        r = await cliente.post(
            "/eventos", json={"eventos": [evento] * cuantos}, headers={"X-Ingesta-Token": "t" * 32}
        )
        assert r.status_code == 202, r.text

    await ingestar(3, servicio="generador-demo")
    await ingestar(3, severidad="alta")
    assert canal.enviados == []

    await ingestar(2)
    await ingestar(4)
    assert len(canal.enviados) == 1
    assert len(canal.enviados[0]["arns"]) == 1  # solo el admin
    assert "203.0.113.7" not in str(canal.enviados)

    reloj[0] += avisos.VENTANA_CRITICOS
    await ingestar(1)
    assert "5" in canal.enviados[1]["texto"]  # los 4 de antes y el nuevo


async def test_si_falla_el_aviso_de_criticos_el_siguiente_evento_lo_reintenta(
    cliente, actores, canal
):
    await registrar(cliente, actores.cab["admin"])
    canal.fallo = True
    await avisos.eventos_criticos({actores.empresa.id: 20})
    canal.fallo = False
    await avisos.eventos_criticos({actores.empresa.id: 1})
    (envio,) = canal.enviados
    assert "21" in envio["texto"]


@pytest.fixture
def amplify(monkeypatch):
    """CanalAmplify de verdad contra un AWS simulado en el transporte HTTP."""
    recibidas: list[httpx.Request] = []
    respuesta = [httpx.Response(200, json={"arn": "arn:aws:sns:x"})]

    def atender(peticion: httpx.Request) -> httpx.Response:
        recibidas.append(peticion)
        return respuesta[0]

    original = httpx.AsyncClient
    monkeypatch.setattr(
        canal_avisos.httpx,
        "AsyncClient",
        lambda **k: original(transport=httpx.MockTransport(atender), **k),
    )
    canal = CanalAmplify("umbral-avisos", "eu-west-1", "AKIDEJEMPLO", "secreto-de-ejemplo")
    return canal, recibidas, respuesta


async def test_la_invocacion_va_firmada_y_sin_el_secreto(amplify):
    canal, recibidas, _ = amplify
    assert await canal.registrar(TOKEN) == "arn:aws:sns:x"
    (p,) = recibidas
    assert p.url.host == "lambda.eu-west-1.amazonaws.com"
    assert p.headers["Authorization"].startswith("AWS4-HMAC-SHA256 Credential=AKIDEJEMPLO/")
    assert "secreto-de-ejemplo" not in str(p.headers) + p.content.decode()


@pytest.mark.parametrize(
    "fallo",
    [
        httpx.Response(403, json={}),
        httpx.Response(200, json={}, headers={"X-Amz-Function-Error": "Unhandled"}),
        httpx.Response(200, text="no es json"),
        httpx.Response(200, json={"arn": None}),
    ],
)
async def test_las_respuestas_malas_de_aws_son_fallos_controlados(amplify, fallo):
    canal, _, respuesta = amplify
    respuesta[0] = fallo
    with pytest.raises(FalloCanal):
        await canal.registrar(TOKEN)


def test_el_canal_solo_existe_con_toda_la_configuracion(monkeypatch):
    c = obtener_configuracion()
    assert canal_avisos.obtener_canal() is None
    monkeypatch.setattr(c, "avisos_funcion", "umbral-avisos")
    monkeypatch.setattr(c, "avisos_clave_id", "AKIDEJEMPLO")
    assert canal_avisos.obtener_canal() is None
    monkeypatch.setattr(c, "avisos_clave_secreta", "x")
    assert canal_avisos.obtener_canal() is not None
