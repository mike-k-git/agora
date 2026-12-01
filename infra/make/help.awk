# `make help`: lists the targets whose line carries a comment of the form
#   target: prerequisites ## Section | what it does
# grouped by section, sections in the order below; a section missing from
# the list still shows, after the others. Run as: awk -f help.awk Makefile
BEGIN {
  order = "Setup;Dev;Prod;Rebuild;Stop / Clean;Migrations;Logs;Shells;Status;Info;Anchors ABI;Tests;Hooks"
  printf "\n\033[1mAgora — Available targets\033[0m\n"
}
/^[a-zA-Z0-9_.-]+:.*## / {
  name = $0
  sub(/:.*/, "", name)
  text = $0
  sub(/^[^#]*## /, "", text)
  section = text
  sub(/ \| .*/, "", section)
  sub(/^[^|]*\| /, "", text)
  if (!(section in seen)) { seen[section] = 1; sections[++count] = section }
  list[section] = list[section] sprintf("  \033[32m%-18s\033[0m %s\n", name, text)
}
END {
  total = split(order, wanted, ";")
  for (i = 1; i <= total; i++)
    if (wanted[i] in list) { printf "\n\033[33m%s:\033[0m\n%s", wanted[i], list[wanted[i]]; shown[wanted[i]] = 1 }
  for (i = 1; i <= count; i++)
    if (!(sections[i] in shown)) printf "\n\033[33m%s:\033[0m\n%s", sections[i], list[sections[i]]
  printf "\n"
}
