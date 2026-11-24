#!/usr/bin/env bash
# Waits until Docker reports the container as healthy, for at most
# <seconds> s (#245). Docker runs the healthcheck of the container. This
# script only reads the result, through ready.sh, every 2 s. Only the
# state healthy and the deadline end the wait. The script does not stop
# at unhealthy, because Docker changes that state to healthy after the
# next good probe. `docker compose up --wait` stops there, so a slow
# container does not get the full deadline. A missing container and a
# container without a healthcheck fail at the deadline.
# Usage: healthy.sh <container> <seconds>
set -euo pipefail

usage() {
  echo "usage: $0 <container> <seconds>" >&2
  exit 2
}

[ $# -eq 2 ] || usage

container="$1"
seconds="$2"

# shellcheck disable=SC2016
"$(cd "$(dirname "$0")" && pwd)/ready.sh" "$container" "$seconds" \
  sh -c '[ "$(docker inspect -f "{{.State.Health.Status}}" "$1")" = "healthy" ]' word "$container"
