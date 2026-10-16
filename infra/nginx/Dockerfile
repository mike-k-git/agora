# syntax=docker/dockerfile:1

# A version change needs a new checksum. Verify the release signature by hand
# with gpg before copying the hash. The nginx keys are at `nginx.org/en/pgp_keys.html`,
# the CRS key at `coreruleset.org`, and the ModSecurity key at `keys.openpgp.org`.
ARG NGINX_VERSION="1.31.3"
# The Debian release under the nginx image; without it the tag moves to the
# next Debian release, and with it the libmodsecurity that apt installs below.
ARG NGINX_DEBIAN="trixie"
ARG NGINX_SHA256="a7657c50811c2d92d9895395e8b873ef60398142c4db21eb647811c38f6dd525"
ARG MODSEC_NGINX_VERSION="1.0.4"
ARG MODSEC_NGINX_SHA256="6bdc7570911be884c1e43aaf85046137f9fde0cfa0dd4a55b853c81c45a13313"
ARG MODSEC_VERSION="3.0.14"
ARG MODSEC_SHA256="f7599057b35e67ab61764265daddf9ab03c35cee1e55527547afb073ce8f04e8"
ARG CRS_VERSION="4.29.0"
ARG CRS_SHA256="1aa1c5c8fc29e532d35293bcea36bf72de61db8f6ed4716a0f91ab14552b7fed"

FROM nginx:${NGINX_VERSION}-${NGINX_DEBIAN} AS build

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
ARG MODSEC_VERSION
ARG MODSEC_SHA256
ARG CRS_VERSION
ARG CRS_SHA256

ADD --checksum=sha256:${NGINX_SHA256} https://nginx.org/download/nginx-${NGINX_VERSION}.tar.gz /src/
RUN tar -xzf /src/nginx-${NGINX_VERSION}.tar.gz -C /src

ADD --checksum=sha256:${MODSEC_NGINX_SHA256} https://github.com/owasp-modsecurity/ModSecurity-nginx/releases/download/v${MODSEC_NGINX_VERSION}/ModSecurity-nginx-v${MODSEC_NGINX_VERSION}.tar.gz /src/
RUN tar -xzf /src/ModSecurity-nginx-v${MODSEC_NGINX_VERSION}.tar.gz -C /src

ADD --checksum=sha256:${MODSEC_SHA256} https://github.com/owasp-modsecurity/ModSecurity/releases/download/v${MODSEC_VERSION}/modsecurity-v${MODSEC_VERSION}.tar.gz /src/
RUN tar -xzf /src/modsecurity-v${MODSEC_VERSION}.tar.gz -C /src modsecurity-v${MODSEC_VERSION}/modsecurity.conf-recommended modsecurity-v${MODSEC_VERSION}/unicode.mapping

WORKDIR /src/nginx-${NGINX_VERSION}

RUN ./configure --with-compat --add-dynamic-module=../ModSecurity-nginx-v${MODSEC_NGINX_VERSION} \
  && make -j"$(nproc)" modules

RUN mkdir -p /etc/nginx/modsec
ADD --checksum=sha256:${CRS_SHA256} https://github.com/coreruleset/coreruleset/releases/download/v${CRS_VERSION}/coreruleset-${CRS_VERSION}-minimal.tar.gz /src/
RUN tar -xzf /src/coreruleset-${CRS_VERSION}-minimal.tar.gz -C /etc/nginx/modsec --strip-components=1
RUN mv /etc/nginx/modsec/crs-setup.conf.example /etc/nginx/modsec/crs-setup.conf

FROM nginx:${NGINX_VERSION}-${NGINX_DEBIAN} AS runtime

ARG NGINX_VERSION
ARG MODSEC_VERSION
ARG CRS_VERSION

RUN apt-get update -q -y && apt-get install -q -y --no-install-recommends \
  libmodsecurity3t64 \
  && rm -rf /var/lib/apt/lists/*

COPY --from=build /src/nginx-${NGINX_VERSION}/objs/ngx_http_modsecurity_module.so /usr/lib/nginx/modules/ngx_http_modsecurity_module.so
COPY --from=build /src/modsecurity-v${MODSEC_VERSION}/modsecurity.conf-recommended /etc/nginx/modsec/modsecurity.conf
COPY --from=build /src/modsecurity-v${MODSEC_VERSION}/unicode.mapping /etc/nginx/modsec/unicode.mapping
COPY --from=build /etc/nginx/modsec /etc/nginx/modsec
COPY modsec/main.conf /etc/nginx/modsec/main.conf
COPY modsec/REQUEST-900-EXCLUSION-RULES-BEFORE-CRS.conf /etc/nginx/modsec/rules/REQUEST-900-EXCLUSION-RULES-BEFORE-CRS.conf
