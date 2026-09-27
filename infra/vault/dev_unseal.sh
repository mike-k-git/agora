#!/bin/sh

set -eu

key=$(cat "$1")

i=0
until
  vault status >/dev/null 2>&1
  [ $? -ne 1 ]
do
  i=$((i + 1))
  [ "$i" -ge 30 ] && echo "Vault listener did not become available" >&2 && exit 1
  sleep 1
done

vault operator unseal "$key" >/dev/null
