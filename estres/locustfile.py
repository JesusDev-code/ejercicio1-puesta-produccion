"""Pruebas de carga y estrés de la API de Umbral con Locust.

Uso (siempre sin interfaz web, para que los topes del perfil no se puedan saltar):

    ESTRES_OBJETIVO=local ESTRES_PERFIL=carga uv run locust --headless --csv resultados/carga

Ver README.md para los perfiles, la preparación de cuentas y las salvaguardas.
"""

import logging
import os
import random

import gevent
from locust import HttpUser, LoadTestShape, between, constant, events, task
from locust.runners import STATE_STOPPED, STATE_STOPPING, LocalRunner

from objetivos import PRESUPUESTO_CI, objetivo_actual
from salvaguardas import Corte, Ventana, comprobar_vecino, vigilar_umbrales, vigilar_vecinos
from sesion import ErrorDeSesion, SesionCompartida

log = logging.getLogger("estres")

OBJETIVO = objetivo_actual()
PERFIL = os.environ.get("ESTRES_PERFIL", "carga")
if PERFIL not in OBJETIVO.perfiles:
    raise SystemExit(
        f"El perfil {PERFIL!r} no está permitido en {OBJETIVO.nombre}. "
        f"Permitidos: {', '.join(sorted(OBJETIVO.perfiles))}"
    )

# Token de ingesta: en local, el de desarrollo del docker-compose.override.yml (es público).
# En producción no se usa nunca: la ingesta masiva no está en ningún perfil de producción.
INGESTA_TOKEN = os.environ.get(
    "ESTRES_INGESTA_TOKEN", "ingesta-de-desarrollo-local-no-usar-en-produccion"
)


def _sesion(rol: str) -> SesionCompartida | None:
    email = os.environ.get(f"ESTRES_{rol}_EMAIL")
    contrasena = os.environ.get(f"ESTRES_{rol}_CONTRASENA")
    if not email or not contrasena:
        return None
    return SesionCompartida(OBJETIVO.api, email, contrasena)


SESIONES = {
    "usuario": _sesion("USUARIO"),
    "analista": _sesion("ANALISTA"),
    # El admin solo se usa en local: el tool nunca debe tener credenciales de admin de producción
    "admin": None if OBJETIVO.produccion else _sesion("ADMIN"),
}

VENTANA = Ventana()
CORTE = Corte()
# Respuestas de cada comprobación del perfil `limitador`
LIMITADOR = {c: {"ok": 0, "429": 0, "5xx": 0, "otros": 0} for c in ("login", "global")}


# --- Usuarios simulados ---


class Base(HttpUser):
    abstract = True
    host = OBJETIVO.api
    rol: str = ""

    def cabeceras(self) -> dict[str, str]:
        return SESIONES[self.rol].cabeceras()

    def get(self, ruta: str, nombre: str | None = None, **kw):
        return self.client.get(ruta, headers=self.cabeceras(), name=nombre or ruta, **kw)


class Cliente(Base):
    """Trabajador de la empresa de pruebas: consulta sus incidencias y, en local, reporta."""

    rol = "usuario"
    weight = 6
    wait_time = between(1, 4)

    def on_start(self) -> None:
        self.ids: list[int] = []

    def listar(self) -> None:
        r = self.get("/incidentes?limite=20", "/incidentes")
        if r.ok:
            self.ids = [i["id"] for i in r.json()["elementos"]]

    def ver(self) -> None:
        if self.ids:
            self.get(f"/incidentes/{random.choice(self.ids)}", "/incidentes/[id]")

    def yo(self) -> None:
        self.get("/usuarios/yo")

    def crear(self) -> None:
        self.client.post(
            "/incidentes",
            headers=self.cabeceras(),
            name="/incidentes [crear]",
            json={
                "titulo": "[carga] Correo sospechoso",
                "descripcion": "Incidencia generada por la prueba de carga.",
                "severidad": random.choice(["baja", "media", "alta"]),
                "categoria": random.choice(["phishing", "malware", "otro"]),
            },
        )

    # En producción solo lecturas: no se ensucia la base de datos real
    tasks = {listar: 5, ver: 3, yo: 2} | ({} if OBJETIVO.produccion else {crear: 1})


class Analista(Base):
    """Personal del MSSP: revisa la cola de incidencias con filtros."""

    rol = "analista"
    weight = 3
    wait_time = between(1, 3)

    @task(4)
    def cola(self) -> None:
        estado = random.choice(["abierto", "en_analisis"])
        self.get(f"/incidentes?estado={estado}&limite=50", "/incidentes?estado")

    @task(2)
    def criticas(self) -> None:
        self.get("/incidentes?severidad=critica", "/incidentes?severidad")

    @task(1)
    def yo(self) -> None:
        self.get("/usuarios/yo")


class Admin(Base):
    """Solo en local: el panel del centro de seguridad, las consultas más pesadas."""

    rol = "admin"
    weight = 1
    wait_time = between(2, 5)

    @task(3)
    def eventos(self) -> None:
        self.get("/eventos?limite=25", "/eventos")

    @task(2)
    def resumen(self) -> None:
        self.get("/eventos/resumen?horas=24", "/eventos/resumen")

    @task(1)
    def sensores(self) -> None:
        self.get("/eventos/sensores")


TIPOS = ["sondeo_rutas", "fichero_sensible", "fuerza_bruta", "inyeccion", "escaner"]
RUTAS = ["/wp-login.php", "/.env", "/admin", "/phpmyadmin/", "/.git/config", "/login"]


class Sensor(HttpUser):
    """Solo en local: el señuelo mandando lotes, como durante un escaneo masivo."""

    host = OBJETIVO.api
    weight = 1
    wait_time = between(0.5, 1)

    @task
    def lote(self) -> None:
        eventos = [
            {
                # 203.0.113.0/24: rango reservado para documentación (RFC 5737), nunca real
                "origen_ip": f"203.0.113.{random.randint(1, 254)}",
                "tipo": random.choice(TIPOS),
                "severidad": random.choice(["baja", "media", "alta"]),
                "metodo": "GET",
                "ruta": random.choice(RUTAS),
                "agente": "estres-umbral",
                "servicio": "carga",
            }
            for _ in range(20)
        ]
        self.client.post(
            "/eventos", json={"eventos": eventos}, headers={"X-Ingesta-Token": INGESTA_TOKEN}
        )


def _anotar(usuario: HttpUser, comprobacion: str, r, esperado: int) -> None:
    """Lo correcto es `esperado` hasta el límite y 429 después; un 5xx es un fallo."""
    cuenta = LIMITADOR[comprobacion]
    if r.status_code == 0 and usuario.environment.runner.state in (STATE_STOPPING, STATE_STOPPED):
        # Petición en vuelo cortada por el propio fin de la prueba: no dice nada de la API
        r.success()
        return
    if r.status_code == esperado:
        cuenta["ok"] += 1
        r.success()
    elif r.status_code == 429:
        cuenta["429"] += 1
        r.success()
    elif r.status_code >= 500:
        cuenta["5xx"] += 1
        r.failure(f"{r.status_code}: el limitador no debería romper la API")
    else:
        cuenta["otros"] += 1
        r.failure(f"respuesta inesperada {r.status_code}")


class LimitadorLogin(HttpUser):
    """Fuerza bruta: logins con un email inexistente (no bloquea ninguna cuenta real).
    El login tiene su propio límite de 5/min por IP."""

    host = OBJETIVO.api
    weight = 1
    wait_time = constant(0.5)

    @task
    def login(self) -> None:
        with self.client.post(
            "/auth/login",
            json={"email": "no-existe.carga@example.com", "contrasena": "incorrecta"},
            catch_response=True,
        ) as r:
            _anotar(self, "login", r, 401)


class LimitadorGlobal(HttpUser):
    """Inundación desde una IP contra una ruta sin límite propio: el límite global (1200/min por
    IP) tiene que cortarla. Ruta pública y sin BD, para no cargar más que lo imprescindible."""

    host = OBJETIVO.api
    weight = 3  # de cada 4 usuarios del perfil, 3 inundan y 1 prueba el login
    wait_time = constant(0.02)

    @task
    def inundar(self) -> None:
        with self.client.get(
            "/auth/oauth/proveedores", name="/auth/oauth/proveedores [global]", catch_response=True
        ) as r:
            _anotar(self, "global", r, 200)


# --- Perfiles: (segundos hasta, usuarios, ritmo, clases) ---


def _con_sesion(*clases):
    return [c for c in clases if SESIONES[c.rol] is not None]


NAVEGACION = _con_sesion(Cliente, Analista, Admin)

PERFILES = {
    # Uso normal: ¿va bien con la carga esperada?
    "carga": [(180, 20, 2, NAVEGACION)],
    # Integración continua: corto, en cada push y con presupuesto (PRESUPUESTO_CI)
    "ci": [(75, 40, 4, NAVEGACION)],
    # Rampa de 20 en 20 cada 30 s hasta que el corte automático marque el punto de ruptura
    "estres": [(30 * (i + 1), 20 * (i + 1), 10, NAVEGACION) for i in range(25)],
    # Base, ráfaga de ingesta y vuelta a la base: ¿se recupera?
    "pico": [(60, 5, 5, [Sensor]), (90, 100, 20, [Sensor]), (180, 5, 20, [Sensor])],
    # Hay que pasar de 1200 peticiones en una ventana de un minuto desde una IP: con la latencia
    # de producción un solo usuario no llega, por eso inundan tres. 90 s cubren una ventana entera
    "limitador": [(90, 4, 4, [LimitadorLogin, LimitadorGlobal])],
    # Producción: rampa lenta a 20 usuarios, solo lecturas, y unos minutos
    "confirmacion": [(60, 10, 1, NAVEGACION), (300, 20, 1, NAVEGACION)],
}


class Perfil(LoadTestShape):
    etapas = PERFILES[PERFIL]

    def tick(self):
        t = self.get_run_time()
        limites = OBJETIVO.limites
        if t >= limites.max_duracion:
            return None
        for hasta, usuarios, ritmo, clases in self.etapas:
            if t < hasta:
                # Los topes del objetivo se aplican siempre, diga lo que diga el perfil
                return (
                    min(usuarios, limites.max_usuarios),
                    min(ritmo, limites.max_ritmo),
                    clases,
                )
        return None


# --- Salvaguardas ---


def _vecinos() -> list[str]:
    urls = [u.strip() for u in os.environ.get("ESTRES_VIGILAR", "").split(",") if u.strip()]
    for url in urls:
        if not url.startswith("https://"):
            raise SystemExit(f"ESTRES_VIGILAR solo admite https://: {url}")
    return urls


@events.init.add_listener
def al_iniciar(environment, **_):
    if not isinstance(environment.runner, LocalRunner):
        # Con master y workers cada worker sumaría su carga y la ventana no vería las peticiones
        raise SystemExit("Solo modo local: sin --master ni --worker")
    if environment.host and environment.host.rstrip("/") != OBJETIVO.api:
        raise SystemExit(f"-H/--host no se usa: el objetivo es {OBJETIVO.api}")
    if OBJETIVO.produccion:
        opciones = environment.parsed_options
        if opciones is not None and not opciones.headless:
            raise SystemExit(
                "En producción solo --headless: la interfaz web permite editar la carga"
            )
        if not _vecinos():
            raise SystemExit(
                "En producción ESTRES_VIGILAR es obligatorio: las URLs de las demás "
                "aplicaciones del VPS, separadas por comas"
            )
    if PERFIL in ("carga", "estres", "confirmacion") and not NAVEGACION:
        raise SystemExit("Faltan cuentas: ejecuta preparar.py (ver README)")
    if PERFIL == "ci" and len(NAVEGACION) < 3:
        # Con una cuenta de menos la prueba pasaría sin medir las rutas de ese rol
        raise SystemExit("El perfil ci necesita las tres cuentas: ejecuta preparar.py")


@events.request.add_listener
def al_responder(response_time, exception, **_):
    VENTANA.anotar(response_time, exception is not None)


@events.test_start.add_listener
def al_empezar(environment, **_):
    log.info("Objetivo %s (%s) · perfil %s", OBJETIVO.nombre, OBJETIVO.api, PERFIL)
    vecinos = _vecinos()
    for url in vecinos:
        if motivo := comprobar_vecino(url):
            # Si un vecino ya va mal, no se empieza: la prueba no podría distinguir la causa
            CORTE.cortar(environment, f"antes de empezar: {motivo}")
            return
    for sesion in SESIONES.values():
        if sesion is None:
            continue
        try:
            sesion.cabeceras()
        except ErrorDeSesion as exc:
            CORTE.cortar(environment, str(exc))
            return
    gevent.spawn(vigilar_umbrales, environment, VENTANA, OBJETIVO.limites, CORTE)
    if vecinos:
        gevent.spawn(vigilar_vecinos, environment, vecinos, CORTE)


def _cumple_presupuesto(environment) -> bool:
    """Compara el resultado de la prueba con PRESUPUESTO_CI y registra cada incumplimiento."""
    total = environment.stats.total
    p95 = total.get_response_time_percentile(0.95) or 0
    log.info(
        "Presupuesto: %d peticiones (mín. %d) · p95 %d ms (máx. %d) · errores %.2f%% (máx. %.0f%%)",
        total.num_requests,
        PRESUPUESTO_CI.min_peticiones,
        p95,
        PRESUPUESTO_CI.max_p95_ms,
        total.fail_ratio * 100,
        PRESUPUESTO_CI.max_errores * 100,
    )
    fallos = []
    if total.num_requests < PRESUPUESTO_CI.min_peticiones:
        fallos.append("muy pocas peticiones")
    if p95 > PRESUPUESTO_CI.max_p95_ms:
        fallos.append("p95 por encima del máximo")
    if total.fail_ratio > PRESUPUESTO_CI.max_errores:
        fallos.append("demasiados errores")
    for ruta in environment.stats.entries.values():
        if ruta.median_response_time > PRESUPUESTO_CI.max_mediana_ruta_ms:
            fallos.append(f"{ruta.name}: mediana de {ruta.median_response_time} ms")
    if environment.runner.exceptions:
        # Un usuario simulado que falla deja de recorrer su ruta: no se habría medido todo
        fallos.append("excepciones en los usuarios simulados")
    for fallo in fallos:
        log.error("Presupuesto incumplido: %s", fallo)
    return not fallos


@events.quitting.add_listener
def al_terminar(environment, **_):
    if CORTE.motivo:
        log.warning("Prueba cortada con %s usuarios: %s", CORTE.usuarios, CORTE.motivo)
        # En el perfil de estrés el corte por umbral es el resultado buscado, no un fallo
        buscado = PERFIL == "estres" and not CORTE.motivo.startswith(("vecino", "antes"))
        environment.process_exit_code = 0 if buscado else 2
    elif PERFIL == "ci":
        # Siempre explícito: por defecto Locust sale con 1 ante un solo error suelto
        environment.process_exit_code = 0 if _cumple_presupuesto(environment) else 1
    if PERFIL == "limitador":
        for comprobacion, cuenta in LIMITADOR.items():
            log.info("Limitador %s: %s", comprobacion, cuenta)
            if cuenta["429"] == 0 or cuenta["5xx"] or cuenta["otros"]:
                log.error("El limitador %s no se comportó como debe", comprobacion)
                environment.process_exit_code = 1
