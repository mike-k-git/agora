# syntax=docker/dockerfile:1

ARG NGINX_VERSION="1.31.3"
ARG NGINX_SHA256="a7657c50811c2d92d9895395e8b873ef60398142c4db21eb647811c38f6dd525"
ARG MODSEC_NGINX_VERSION="1.0.4"
ARG MODSEC_NGINX_SHA256="6bdc7570911be884c1e43aaf85046137f9fde0cfa0dd4a55b853c81c45a13313"

FROM nginx:${NGINX_VERSION} AS build

RUN apt-get update -q -y && apt-get install -q -y --no-install-recommends \
  build-essential \
  libpcre2-dev \
  zlib1g-dev \
  libmodsecurity-dev \
  && rm -rf /var/lib/apt/lists/*

ARG NGINX_VERSION
ARG NGINX_SHA256
ARG MODSEC_NGINX_VERSION
ARG MODSEC_NGINX_SHA256

ADD --checksum=sha256:${NGINX_SHA256} https://nginx.org/download/nginx-${NGINX_VERSION}.tar.gz /src/
RUN tar -xzf /src/nginx-${NGINX_VERSION}.tar.gz -C /src

ADD --checksum=sha256:${MODSEC_NGINX_SHA256} https://github.com/owasp-modsecurity/ModSecurity-nginx/releases/download/v${MODSEC_NGINX_VERSION}/ModSecurity-nginx-v${MODSEC_NGINX_VERSION}.tar.gz /src/
RUN tar -xzf /src/ModSecurity-nginx-v${MODSEC_NGINX_VERSION}.tar.gz -C /src

WORKDIR /src/nginx-${NGINX_VERSION}

RUN ./configure --with-compat --add-dynamic-module=../ModSecurity-nginx-v${MODSEC_NGINX_VERSION} \
  && make -j"$(nproc)" modules

FROM nginx:${NGINX_VERSION} AS runtime

ARG NGINX_VERSION

RUN apt-get update -q -y && apt-get install -q -y --no-install-recommends \
  libmodsecurity3t64 \
  && rm -rf /var/lib/apt/lists/*

COPY --from=build /src/nginx-${NGINX_VERSION}/objs/ngx_http_modsecurity_module.so /usr/lib/nginx/modules/ngx_http_modsecurity_module.so
