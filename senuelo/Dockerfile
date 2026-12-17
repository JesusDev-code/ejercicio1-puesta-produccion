# syntax=docker/dockerfile:1

# Solo librería estándar de Python: no se instala ni una dependencia. La imagen es diminuta
# y la superficie de ataque, mínima.
FROM python:3.15-slim-bookworm

# Parches del sistema publicados después de la imagen base. pip no hace falta para ejecutar la
# aplicación y arrastra sus propias dependencias: fuera.
# El índice solo sirve para la caché: cuando Debian publica parches cambia, y Docker rehace la capa
ADD http://deb.debian.org/debian-security/dists/bookworm-security/InRelease /tmp/indice
RUN rm /tmp/indice \
    && apt-get update \
    && apt-get upgrade -y --no-install-recommends \
    && rm -rf /var/lib/apt/lists/* \
    && python -m pip uninstall -y --root-user-action=ignore pip

RUN groupadd --system --gid 10001 app \
    && useradd --system --uid 10001 --gid app --no-create-home --shell /usr/sbin/nologin app

WORKDIR /app
COPY --chown=root:root *.py ./

ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1

USER app
EXPOSE 8000

# El señuelo no escribe nada ni necesita privilegios: va con el sistema de ficheros en solo lectura
CMD ["python", "arranque.py"]
