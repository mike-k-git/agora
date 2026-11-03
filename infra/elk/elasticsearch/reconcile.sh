#!/bin/sh
# Brings the log indices that already exist under the retention rule of
# the index template (infra/elk/README.md, "Retention and archive"). The
# template reaches only indices created after it, so an index made by an
# earlier version of the stack would count its age from its creation, and
# an old one would stay, and go into the startup snapshot, for 7 more days.
# For each index named exactly agora-logs-YYYY.MM.DD:
#   - its name date is more than 7 days ago -> the index is deleted (the
#     lifecycle policy polls every 10 minutes, too late for the snapshot);
#   - its name date is today or earlier -> it counts its age from that day
#     (index.lifecycle.origination_date);
#   - its name date is in the future -> left as it is, as are all other
#     names; both are logged.
# Runs again on its own result.
#
# Usage: reconcile.sh <Elasticsearch URL> <curl config file with the login>
set -eu

[ $# -eq 2 ] || { echo "usage: reconcile.sh <Elasticsearch URL> <curl config file>" >&2; exit 1; }
base=$1
auth=$2

es() { curl -sf --connect-timeout 5 --max-time 30 -K "$auth" "$@"; }
# code <curl arguments>: the HTTP code of one request, 000 if none came
code() {
  c=$(curl -s -o /dev/null -w '%{http_code}' --connect-timeout 5 --max-time 30 -K "$auth" "$@") || c=000
  echo "$c"
}

now_ms=$(( $(date +%s) * 1000 ))
[ "$now_ms" -gt 1000000000000 ] || { echo "error: reconcile: the clock gave no date" >&2; exit 1; }
day_ms=86400000
bound_ms=$((7 * day_ms))

list=$(mktemp)
trap 'rm -f "$list"' EXIT
es "$base/_cat/indices/agora-logs-*?h=index&expand_wildcards=all" > "$list" \
  || { echo "error: reconcile: Elasticsearch did not list the log indices" >&2; exit 1; }

# midnight_ms <YYYY.MM.DD>: midnight UTC of that day in milliseconds, empty
# if it is not a calendar day
midnight_ms() {
  echo "$1" | awk -F. '{
    y = $1 + 0; m = $2 + 0; d = $3 + 0
    if (m < 1 || m > 12 || d < 1) exit
    split("31 28 31 30 31 30 31 31 30 31 30 31", dim, " ")
    leap = (y % 4 == 0 && (y % 100 != 0 || y % 400 == 0))
    if (d > dim[m] + (m == 2 && leap)) exit
    if (m <= 2) y--
    era = int(y / 400); yoe = y - era * 400
    doy = int((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1
    doe = yoe * 365 + int(yoe / 4) - int(yoe / 100) + doy
    printf "%.0f\n", (era * 146097 + doe - 719468) * 86400000
  }'
}

kept=0 dated=0 deleted=0
while read -r name || [ -n "$name" ]; do
  [ -n "$name" ] || continue
  case $name in
    agora-logs-[0-9][0-9][0-9][0-9].[0-9][0-9].[0-9][0-9]) ;;
    *) echo "reconcile: $name is not named agora-logs-YYYY.MM.DD, left as it is"; kept=$((kept + 1)); continue ;;
  esac
  origin=$(midnight_ms "${name#agora-logs-}")
  if [ -z "$origin" ]; then
    echo "reconcile: $name holds no calendar day, left as it is"; kept=$((kept + 1)); continue
  fi
  if [ "$origin" -gt "$now_ms" ]; then
    echo "reconcile: $name is dated in the future, left as it is"; kept=$((kept + 1))
  elif [ $((now_ms - origin)) -gt "$bound_ms" ]; then
    # 404: the lifecycle policy deleted it since the list was read
    got=$(code -X DELETE "$base/$name")
    case $got in 200|404) ;; *) echo "error: reconcile: Elasticsearch did not delete $name (HTTP $got)" >&2; exit 1 ;; esac
    echo "reconcile: deleted $name (its day is more than 7 days ago)"; deleted=$((deleted + 1))
  else
    got=$(printf '{"index.lifecycle.origination_date":%s}' "$origin" \
      | code -X PUT "$base/$name/_settings" -H 'Content-Type: application/json' -d @-)
    case $got in 200|404) ;; *) echo "error: reconcile: Elasticsearch rejected the lifecycle date of $name (HTTP $got)" >&2; exit 1 ;; esac
    dated=$((dated + 1))
  fi
done < "$list"
echo "reconcile: $deleted deleted, $dated dated from their names, $kept left as they are"
