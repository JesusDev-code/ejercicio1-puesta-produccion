# syntax=docker/dockerfile:1

# ---- Etapa 1: build de Angular ----
FROM node:26-alpine AS builder

WORKDIR /app

# Solo los manifiestos: la capa de dependencias se cachea mientras no cambie el lock
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund

COPY angular.json tsconfig.json tsconfig.app.json ./
COPY public ./public
COPY src ./src
RUN npx ng build

# ---- Etapa 2: solo estáticos y nginx sin privilegios (uid 101, puerto 8080) ----
FROM nginxinc/nginx-unprivileged:1.31.7-alpine

# Parches del sistema publicados después de la imagen base; luego se vuelve al usuario sin privilegios
USER root
# El índice solo sirve para la caché: cuando Alpine publica parches cambia, y Docker rehace la capa.
# Si la imagen base cambia de Alpine, el build falla hasta que se actualice aquí la versión
ADD https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/APKINDEX.tar.gz /tmp/indice
RUN rm /tmp/indice \
    && grep -q '^3\.24\.' /etc/alpine-release \
    && apk upgrade --no-cache
USER 101

COPY --chown=root:root nginx/default.conf /etc/nginx/conf.d/default.conf
COPY --chown=root:root nginx/cabeceras-seguridad.conf /etc/nginx/cabeceras-seguridad.conf
# Ficheros de root y de solo lectura para el proceso nginx
COPY --from=builder --chown=root:root /app/dist/web/browser /usr/share/nginx/html

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["wget", "-q", "--spider", "http://127.0.0.1:8080/"]
