#!/bin/bash

# unit_id + salt
commitment() {
  {
    printf '%s' $1
    printf '%s' $2 | xxd -r -p
  } | sha256sum | cut -d' ' -f1
}

# \x00 + motion_id + commitment + choice + weight
rebuild_leaf() {
  {
    printf '%s' 00 | xxd -r -p
    printf '%s' $1
    printf '%s' $2 | xxd -r -p
    printf '%s' $3
    printf '%s' $4
  } | sha256sum | cut -d' ' -f1
}

# \x01 + left + right
node() {
  {
    printf '%s' 01 | xxd -r -p
    printf '%s' $1 | xxd -r -p
    printf '%s' $2 | xxd -r -p
  } | sha256sum | cut -d' ' -f1
}

motion_id="$(echo "$1" | jq -c -r '.motion_id')"
unit_id="$(echo "$1" | jq -c -r '.unit_id')"
choice="$(echo "$1" | jq -c -r '.choice')"
weight="$(echo "$1" | jq -c -r '.weight')"
salt="$(echo "$1" | jq -c -r '.salt')"

path=()
while IFS= read -r line; do
  path+=("$line")
done < <(echo "$1" | jq -c -r '.merkle_path[]')

leaf_count="$(echo "$1" | jq -c -r '.leaf_count')"
leaf_index="$(echo "$1" | jq -c -r '.leaf_index')"

c="$(commitment "$unit_id" "$salt")"

leaf="$(rebuild_leaf "$motion_id" "$c" "$choice" "$weight")"

root="$(echo "$1" | jq -c -r '.signed_root.root')"

i=0
while [[ $leaf_count -gt 1 ]]; do
  sibling="$((leaf_index ^ 1))"
  if [[ $sibling -eq $leaf_count ]]; then
    leaf_index="$((leaf_index / 2))"
    leaf_count="$(((leaf_count + 1) / 2))"
    continue
  elif [[ "$((leaf_index % 2))" -eq 0 ]]; then
    leaf="$(node "$leaf" "${path[$i]}")"
    i="$((i + 1))"
  else
    leaf="$(node "${path[$i]}" "$leaf")"
    i="$((i + 1))"
  fi
  leaf_index="$((leaf_index / 2))"
  leaf_count="$(((leaf_count + 1) / 2))"
done

if [[ $leaf == "$root" ]]; then
  echo "receipt is verified"
  exit 0
fi

>&2 echo "receipt is malformed"
exit 1
