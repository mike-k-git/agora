#!/usr/bin/env bash
# Tests the WAF on nginx alone, without the stack. The script builds the
# nginx image and runs nginx -t on one conf. It then starts one container
# without an upstream, on a free loopback port. The standalone mode of
# waf-smoke.sh runs against that container. A passing run removes the
# container. A run that fails after the start keeps the container and
# names it on stderr. The kept container holds the audit records.
# Usage: waf-standalone.sh <dev|prod>
set -euo pipefail

usage() {
  echo "usage: $0 <dev|prod>" >&2
  exit 2
}

on_exit() {
  status="$?"
  if [ "$status" = 0 ]; then
    docker rm -f "$name" >/dev/null
  else
    if docker inspect "$name" >/dev/null 2>&1; then
      if [ "$checks_started" = 0 ]; then docker logs "$name" --tail 20 >&2; fi
      echo "Kept container: $name" >&2
    fi
  fi
}

set_mounts() {
  conf="$1"
  name="$image-$conf"
  if [ "$conf" = dev ]; then
    mounts+=( -v "$root/infra/nginx/nginx.conf:/etc/nginx/nginx.conf:ro" )
  else
    mounts+=( -v "$root/infra/nginx/nginx.prod.conf:/etc/nginx/nginx.conf:ro"
               -v "$root/infra/nginx/prod-redirect.conf.template:/etc/nginx/templates/prod-redirect.conf.template:ro"
               -e NGINX_HTTPS_SUFFIX=
      )
  fi
}

[ $# -eq 1 ] || usage

root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"
image="agora-waf-standalone"
name=""
conf=""
checks_started=0
mounts=()

case "$1" in
dev) set_mounts dev ;;
prod) set_mounts prod ;;
*) usage ;;
esac

mounts+=( -v "$root/infra/certs:/etc/nginx/certs:ro")
sh infra/certs/check-certs.sh
docker rm -f "$name" >/dev/null 2>&1
docker build -q --target runtime -t "$image" infra/nginx >/dev/null
docker run --rm "${mounts[@]}" "$image" nginx -t >/dev/null

trap on_exit EXIT

docker run -d --name "$name" -p 127.0.0.1::443 "${mounts[@]}" "$image" >/dev/null
port=$(docker port "$name" 443/tcp | sed -n '1s/.*://p')
[ -n "$port" ] || { echo "Port is empty" >&2; exit 1; }
infra/smoke/ready.sh "waf standalone $conf" 30 \
  curl --connect-timeout 5 --max-time 30 --cacert infra/certs/cert.pem -s -o /dev/null \
  "https://localhost:${port}"/
checks_started=1
infra/nginx/waf-smoke.sh standalone "https://localhost:${port}" "$(date +%s)" "$name"
