"""Informe del estado del proyecto a partir de los resultados de la CI.

No usa IA ni dependencias externas: lee los ficheros que dejan las herramientas (JUnit, JSON de
cobertura, pip-audit, npm audit, Trivy y Grype, SBOM de CycloneDX, CSV de Locust, PR de Dependabot y
git log) y rellena una plantilla de Markdown.
Las frases informales salen de reglas fijas: con los mismos datos, el informe es siempre igual.

Uso: python3 scripts/informe.py <carpeta-de-resultados> <salida.md>
Variables de entorno (las pone la CI): NEEDS, EVENTO, RAMA, COMMIT, URL_EJECUCION.
"""

from __future__ import annotations

import csv
import json
import os
import sys
import xml.etree.ElementTree as ET
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path

ESTADOS = {
    "success": "correcto",
    "failure": "**falla**",
    "cancelled": "cancelado",
    "skipped": "no ejecutado",
}

JOBS = [
    ("calidad-y-tests", "Backend: lint, SAST, dependencias y tests"),
    ("imagen", "Imagen de la API: sin root y sin CVE graves con parche"),
    ("frontend", "Frontend: dependencias, tests y build"),
    ("senuelo", "Imagen del señuelo: sin root y sin CVE graves con parche"),
    ("sbom", "Inventario de componentes (SBOM) y segunda opinión con Grype"),
    ("postman", "Colección de la API (Newman)"),
    ("rendimiento", "Rendimiento (Locust)"),
    ("e2e", "End-to-end (Playwright)"),
    ("deploy", "Despliegue en producción"),
]

# Avisan, pero el despliegue no depende de ellos.
SOLO_AVISAN = {"sbom"}

MAX_PR = 5

SUITES = [
    ("backend-junit.xml", "Backend", "pytest"),
    ("senuelo-junit.xml", "Señuelo", "pytest"),
    ("vitest.xml", "Frontend", "Vitest"),
    ("newman.xml", "API (comprobaciones)", "Newman"),
    ("e2e.xml", "End-to-end", "Playwright"),
]


def clave_version(version: str) -> tuple:
    """Ordena versiones como números: 4.10 va después de 4.3."""
    return tuple(int(parte) if parte.isdigit() else 0 for parte in version.split("."))


def leer_json(ruta: Path):
    try:
        return json.loads(ruta.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def contar_junit(ruta: Path) -> dict | None:
    """Cuenta los casos de un JUnit. Se cuenta caso a caso porque cada herramienta rellena los
    totales del <testsuite> a su manera."""
    try:
        # Los XML los generan nuestras herramientas en el propio runner, no llegan de fuera.
        raiz = ET.parse(ruta).getroot()  # noqa: S314
    except (OSError, ET.ParseError):
        return None
    total = fallan = omitidos = 0
    for caso in raiz.iter("testcase"):
        total += 1
        if caso.find("failure") is not None or caso.find("error") is not None:
            fallan += 1
        elif caso.find("skipped") is not None:
            omitidos += 1
    pasan = total - fallan - omitidos
    return {"total": total, "fallan": fallan, "omitidos": omitidos, "pasan": pasan}


def seccion_veredicto(needs: dict) -> list[str]:
    fallan = [par for par in JOBS if needs.get(par[0], {}).get("result") == "failure"]
    rotos = [nombre for clave, nombre in fallan if clave not in SOLO_AVISAN]
    avisos = [nombre for clave, nombre in fallan if clave in SOLO_AVISAN]
    if not needs:
        return ["Sin datos de los jobs: el informe se ha generado fuera de la CI."]
    if rotos:
        return [
            f"Algo se ha roto ({'; '.join(rotos)}). Hasta que se arregle, no se despliega nada.",
        ]
    if avisos:
        desplegado = needs.get("deploy", {}).get("result") == "success"
        estado = "Ya está en producción." if desplegado else "Esta ejecución no ha desplegado."
        return [f"Ha fallado un paso que no bloquea el despliegue ({'; '.join(avisos)}). {estado}"]
    if needs.get("deploy", {}).get("result") == "success":
        return ["Todo en verde y ya está en producción. Buen momento para un café."]
    return ["Todo en verde. Esta ejecución no despliega (solo lo hace un push a `main`)."]


def seccion_pipeline(needs: dict) -> list[str]:
    filas = ["| Paso | Estado |", "|---|---|"]
    for clave, nombre in JOBS:
        resultado = needs.get(clave, {}).get("result", "")
        filas.append(f"| {nombre} | {ESTADOS.get(resultado, 'sin datos')} |")
    return ["## Pipeline", "", *filas]


def seccion_tests(carpeta: Path) -> list[str]:
    filas = ["| Tipo | Herramienta | Pasan | Fallan | Omitidos |", "|---|---|---:|---:|---:|"]
    total = fallan = 0
    for fichero, tipo, herramienta in SUITES:
        datos = contar_junit(carpeta / fichero)
        if datos is None:
            filas.append(f"| {tipo} | {herramienta} | sin datos | | |")
            continue
        total += datos["total"]
        fallan += datos["fallan"]
        cifras = f"{datos['pasan']} | {datos['fallan']} | {datos['omitidos']}"
        filas.append(f"| {tipo} | {herramienta} | {cifras} |")

    lineas = ["## Tests", ""]
    if total and not fallan:
        lineas.append(f"{total} pruebas y ninguna falla.")
    elif fallan:
        lineas.append(f"{fallan} de {total} pruebas fallan. Toca mirar el log del job.")
    lineas += ["", *filas]

    cobertura = leer_json(carpeta / "backend-coverage.json")
    if cobertura:
        pct = cobertura.get("totals", {}).get("percent_covered", 0)
        lado = "encima" if pct >= 80 else "debajo"
        cifra = f"{pct:.1f}".replace(".", ",")
        lineas += ["", f"Cobertura del backend: **{cifra} %**, por {lado} del mínimo del 80 %."]
    return lineas


def seccion_rendimiento(carpeta: Path) -> list[str]:
    lineas = ["## Rendimiento", ""]
    try:
        with (carpeta / "locust_stats.csv").open(encoding="utf-8", newline="") as f:
            total = next(fila for fila in csv.DictReader(f) if fila["Name"] == "Aggregated")
        peticiones, errores = total["Request Count"], total["Failure Count"]
        ritmo, p95 = float(total["Requests/s"]), total["95%"]
    except (OSError, StopIteration, KeyError, ValueError):
        return [*lineas, "Sin datos de la prueba de carga."]
    cifra = f"{ritmo:.1f}".replace(".", ",")
    return [
        *lineas,
        "| Peticiones | Errores | Peticiones/s | p95 (ms) |",
        "|---:|---:|---:|---:|",
        f"| {peticiones} | {errores} | {cifra} | {p95} |",
    ]


def vulnerables_python(datos: dict) -> tuple[int, list[str]]:
    paquetes = [d for d in datos.get("dependencies", []) if "skip_reason" not in d]
    lineas = []
    for dep in paquetes:
        vulns = dep.get("vulns") or []
        if not vulns:
            continue
        versiones = {v for vuln in vulns for v in vuln.get("fix_versions", [])}
        arreglos = sorted(versiones, key=clave_version)
        arreglo = f"se arregla con {arreglos[-1]}" if arreglos else "sin versión corregida todavía"
        paquete = f"`{dep['name']} {dep['version']}`"
        lineas.append(f"- {paquete}: {len(vulns)} vulnerabilidades, {arreglo}")
    return len(paquetes), lineas


def vulnerables_npm(datos: dict) -> tuple[int, list[str]]:
    metadatos = datos.get("metadata", {})
    paquetes = metadatos.get("dependencies", {}).get("prod", 0)
    lineas = []
    for nombre, vuln in sorted(datos.get("vulnerabilities", {}).items()):
        arreglo = "con arreglo disponible" if vuln.get("fixAvailable") else "sin arreglo todavía"
        lineas.append(f"- `{nombre}`: gravedad {vuln.get('severity', '?')}, {arreglo}")
    return paquetes, lineas


def vulnerables_imagen(datos: dict) -> tuple[str, list[str]]:
    """Trivy solo lista lo vulnerable, así que no hay total de paquetes auditados."""
    paquetes: dict[tuple, set] = {}
    for resultado in datos.get("Results") or []:
        for vuln in resultado.get("Vulnerabilities") or []:
            clave = (vuln["PkgName"], vuln["InstalledVersion"])
            paquetes.setdefault(clave, set()).add(vuln["VulnerabilityID"])
    imagen = datos.get("ArtifactName", "imagen")
    return "—", [
        f"- `{nombre} {version}` en `{imagen}`: {len(ids)} vulnerabilidades graves con parche"
        for (nombre, version), ids in sorted(paquetes.items())
    ]


def vulnerables_grype(datos: dict) -> tuple[str, list[str]]:
    """Mismo criterio que con Trivy: altas y críticas que ya tienen parche."""
    paquetes: dict[tuple, set] = {}
    for hallazgo in datos.get("matches") or []:
        vuln, pieza = hallazgo["vulnerability"], hallazgo["artifact"]
        if vuln["severity"] in ("High", "Critical") and vuln["fix"]["state"] == "fixed":
            paquetes.setdefault((pieza["name"], pieza["version"]), set()).add(vuln["id"])
    return "—", [
        f"- `{nombre} {version}`: {len(ids)} vulnerabilidades graves con parche"
        for (nombre, version), ids in sorted(paquetes.items())
    ]


def seccion_sbom(carpeta: Path) -> list[str]:
    lineas = [
        "## Inventario de componentes (SBOM)",
        "",
        "Los ficheros completos, en formato CycloneDX, están en el artefacto `sbom`. Grype los",
        "revisa con una base de datos distinta de la de Trivy: avisa, pero no bloquea.",
        "",
        "| Ámbito | Componentes | Con fallos graves y parche, según Grype |",
        "|---|---:|---:|",
    ]
    detalle: list[str] = []
    ambitos = [
        ("codigo", "Código (Python y JavaScript)"),
        ("api", "Imagen de la API"),
        ("web", "Imagen del front"),
        ("senuelo", "Imagen del señuelo"),
        ("postgres", "Imagen de PostgreSQL"),
    ]
    for clave, nombre in ambitos:
        inventario = leer_json(carpeta / f"sbom-{clave}.cdx.json")
        hallazgos = leer_json(carpeta / f"grype-{clave}.json")
        total = "sin datos" if inventario is None else len(inventario.get("components") or [])
        graves = None if hallazgos is None else vulnerables_grype(hallazgos)[1]
        lineas.append(f"| {nombre} | {total} | {'sin datos' if graves is None else len(graves)} |")
        detalle += [f"{linea} ({nombre})" for linea in graves or []]
    return [*lineas, *(["", *detalle] if detalle else [])]


def seccion_dependencias(carpeta: Path) -> list[str]:
    filas = ["| Proyecto | Herramienta | Paquetes auditados | Vulnerables |", "|---|---|---:|---:|"]
    detalle: list[str] = []
    fuentes = [
        ("pip-audit.json", "Backend", "pip-audit", vulnerables_python),
        ("npm-audit.json", "Frontend (runtime)", "npm audit", vulnerables_npm),
        ("trivy-api.json", "Imagen de la API", "Trivy", vulnerables_imagen),
        ("trivy-web.json", "Imagen del front", "Trivy", vulnerables_imagen),
        ("trivy-senuelo.json", "Imagen del señuelo", "Trivy", vulnerables_imagen),
        ("trivy-postgres.json", "Imagen de PostgreSQL", "Trivy", vulnerables_imagen),
    ]
    for fichero, proyecto, herramienta, analizar in fuentes:
        datos = leer_json(carpeta / fichero)
        if datos is None:
            filas.append(f"| {proyecto} | {herramienta} | sin datos | |")
            continue
        auditados, lineas = analizar(datos)
        filas.append(f"| {proyecto} | {herramienta} | {auditados} | {len(lineas)} |")
        detalle += lineas

    resumen = (
        "Nada que arreglar: ninguna dependencia tiene vulnerabilidades conocidas."
        if not detalle
        else "Ojo, hay dependencias con vulnerabilidades conocidas:"
    )
    return ["## Dependencias", "", resumen, *([""] + detalle if detalle else []), "", *filas]


def fecha(pr: dict) -> datetime:
    return datetime.fromisoformat(pr["createdAt"].replace("Z", "+00:00"))


def seccion_actualizaciones(carpeta: Path) -> list[str]:
    prs = leer_json(carpeta / "dependabot.json")
    lineas = ["## Actualizaciones pendientes", ""]
    if prs is None:
        return [*lineas, "Sin datos de Dependabot."]
    if not prs:
        return [*lineas, "Dependabot no tiene nada pendiente. Todo al día."]

    ahora = datetime.now(UTC)
    lineas.append(f"Dependabot tiene {len(prs)} PR esperando revisión:")
    lineas.append("")
    # Los más antiguos primero: son los que más urge revisar.
    for pr in sorted(prs, key=lambda p: p["createdAt"])[:MAX_PR]:
        dias = (ahora - fecha(pr)).days
        espera = "de hoy" if dias == 0 else f"hace {dias} días"
        lineas.append(f"- [#{pr['number']}]({pr['url']}) {pr['title']} ({espera})")
    if len(prs) > MAX_PR:
        lineas.append(f"- y {len(prs) - MAX_PR} más")
    if any((ahora - fecha(p)).days > 14 for p in prs):
        lineas += ["", "Alguno lleva más de dos semanas esperando: conviene revisarlo."]
    return lineas


def seccion_cambios(carpeta: Path) -> list[str]:
    lineas = ["## Cambios de los últimos 7 días", ""]
    try:
        commits = [
            linea.split("\t", 1)
            for linea in (carpeta / "cambios.tsv").read_text(encoding="utf-8").splitlines()
            if "\t" in linea
        ]
    except OSError:
        return [*lineas, "Sin datos de git."]
    if not commits:
        return [*lineas, "Semana tranquila: no ha entrado ningún commit."]

    tipos = Counter(asunto.split(":", 1)[0].split("(", 1)[0] for _, asunto in commits)
    resumen = ", ".join(f"{n} {tipo}" for tipo, n in tipos.most_common())
    lineas += [f"{len(commits)} commits ({resumen}). Los últimos:", ""]
    lineas += [f"- `{sha}` {asunto}" for sha, asunto in commits[:8]]
    return lineas


def generar(carpeta: Path) -> str:
    needs = json.loads(os.environ.get("NEEDS") or "{}")
    commit = os.environ.get("COMMIT", "")[:7]
    fecha = datetime.now(UTC).strftime("%d/%m/%Y %H:%M UTC")
    origen = {
        "push": "push",
        "pull_request": "pull request",
        "schedule": "revisión semanal",
        "workflow_dispatch": "lanzado a mano",
    }.get(os.environ.get("EVENTO", ""), "local")

    cabecera = [
        "# Informe de Umbral",
        "",
        f"{fecha} · rama `{os.environ.get('RAMA', '?')}` · commit `{commit or '?'}` · {origen}",
        "",
    ]
    secciones = [
        seccion_veredicto(needs),
        seccion_pipeline(needs),
        seccion_tests(carpeta),
        seccion_rendimiento(carpeta),
        seccion_dependencias(carpeta),
        seccion_sbom(carpeta),
        seccion_actualizaciones(carpeta),
        seccion_cambios(carpeta),
    ]
    cuerpo = [linea for seccion in secciones for linea in [*seccion, ""]]
    url = os.environ.get("URL_EJECUCION")
    pie = [f"[Ver la ejecución completa]({url})"] if url else []
    return "\n".join(cabecera + cuerpo + pie).rstrip() + "\n"


def main() -> int:
    if len(sys.argv) != 3:
        print(__doc__)
        return 2
    salida = Path(sys.argv[2])
    salida.write_text(generar(Path(sys.argv[1])), encoding="utf-8")
    print(f"Informe escrito en {salida}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
