# Logs: the standard and the ELK pipeline

Every container's output is collected by Filebeat, parsed by Logstash (`logstash.conf`) and stored in Elasticsearch, where Kibana (https://localhost:5601, login below) searches it. This page defines what a log line must look like so that all services can be searched the same way.

## What is collected

Filebeat reads the output of every container on the host, so `filebeat.yml` limits it to the containers of this Compose project: those that carry the label `com.docker.compose.project` with exactly the project name (`agora` by default). Compose sets that label on every container that it starts. A container that someone starts by hand without that label, or another project on the same machine, is not collected, even when its name starts with `agora-`.

Two containers of the project are left out on purpose: Logstash and Filebeat. A line about an event that failed would be shipped and could fail again, in a loop. They report their state through their healthcheck instead: `docker ps` shows them as `healthy` or `unhealthy`.

Blank lines are dropped.

## Access

Every ELK component needs a login, and only the ELK services can reach each other.

| Who | Login | May |
| --- | --- | --- |
| You, in Kibana (https://localhost:5601) | `agora_admin`, password `KIBANA_ADMIN_PASSWORD` | Use Kibana and read the logs. Not write or delete them. |
| Logstash | `agora_logstash`, password `LOGSTASH_ES_PASSWORD` | Create the log indices and write to them (`elasticsearch/roles/agora_logs_writer.json`). Not read or delete them. |
| Kibana itself | `kibana_system`, password `KIBANA_SYSTEM_PASSWORD` | What Elasticsearch's built-in user allows. |
| `elasticsearch-setup` | `elastic`, password `ELASTIC_PASSWORD` | Everything. Used by `elasticsearch/setup.sh` only, at each start, to apply the users, roles and policies. |

- **Where the passwords come from.** From Vault, like every other secret (README.md, "Secrets delivered by Vault"): each service gets only its own. Dev: `make init` generates all four into `.env.dev`. Prod: `make prod` generates the first three inside Vault and asks once for `KIBANA_ADMIN_PASSWORD` (README.md, Vault, Prod). A lost Kibana password: `make vault-rotate-prod NAME=KIBANA_ADMIN_PASSWORD`, then log in with the new one.
- **The elastic password does not change.** Elasticsearch takes it at the first start of its volume and keeps it, so Vault keeps its value too. If Vault and the Elasticsearch volume ever disagree (a new Vault with an old `es-data` volume, for example), `elasticsearch-setup` stops with "did not accept the elastic login": remove the Elasticsearch volume (`docker volume rm agora_es-data`, prod `agora_es-prod-data`), which deletes the stored logs, and start again.
- **The network.** Elasticsearch, Logstash, Kibana, Filebeat and the setup are on the network `agora-elk-network` only. The app containers (Core, VMS, the frontend, nginx) are not on it and cannot reach them.
- **HTTPS.** Kibana serves HTTPS with the certificate of `infra/certs` (`make certs`), made for `localhost`. Inside the elk network the services talk plain HTTP: the network is closed to the app containers, and someone with root on the host could read the certificates and the Vault files anyway.
- **Ports.** Dev publishes Kibana on `127.0.0.1:5601` and Elasticsearch on `127.0.0.1:9200`; prod publishes Kibana only, on `127.0.0.1:5601`. Nothing is reachable from another machine.

`make test-elk-access` checks this on the running dev stack (`tests/access.sh`): no request without a login, the app containers cannot reach the ELK services, Kibana answers HTTPS and no plain HTTP, and the `agora_admin` login reads the logs and cannot delete them.

## Retention and archive

Elasticsearch and its archive keep no log line longer than 14 days, the limit of the privacy policy (`core/frontend/content/legal/privacy-policy.md`). Docker's own log files, which Filebeat reads, are not limited yet: they keep every line until the container is removed.

- **In Elasticsearch: 7 days.** The lifecycle policy `agora-logs` (`elasticsearch/policies/ilm-agora-logs.json`) deletes an index 7 days after the day in its name: Logstash writes the lines of each day (UTC) to `agora-logs-YYYY.MM.dd`, and the index template (`elasticsearch/templates/agora-logs.json`) makes Elasticsearch count the age from that date, not from when the index was created. A name without a date is refused.
- **Late lines.** Filebeat can ship a line days after it was written, for example after the stack was down. Logstash drops a line more than 7 days old before any index or snapshot holds it, and gives a line dated more than an hour ahead (a wrong clock) the time it arrived, with the tag `_future_timestamp`.
- **In the archive: until day 14.** The snapshot policy `agora-logs-daily` (`elasticsearch/policies/slm-agora-logs.json`) takes a snapshot of every log index each day at 01:30, and at each start of the stack (a machine that is off at night would otherwise take none). A snapshot is deleted 6 days after it was taken, checked every hour, so its oldest line is at most 13 days and one hour old.
- **Where the archive is.** In the volume `es-snapshots` (prod `es-prod-snapshots`), on this machine. `make clean-volumes` deletes it with the rest.
- It holds synthetic data only: `DATA_RETENTION.md` forbids Elasticsearch snapshots wherever real personal data is processed.

`elasticsearch/setup.sh` applies both policies at each start, and gives the lifecycle policy to the indices that existed before it. Elasticsearch reads the date in a name only when it creates the index, so `elasticsearch/reconcile.sh` then goes over the indices named exactly `agora-logs-YYYY.MM.DD`, before the first snapshot of that start: it deletes one whose day is more than 7 days ago (the lifecycle policy checks only every 10 minutes, too late for the snapshot), and makes the others count their age from their name. An index dated in the future, or with another name, is left as it is and logged. This is what brings an index made by an earlier version under the 7 days.

To list the snapshots and restore one index, with the elastic login. Dev reads it from `.env.dev`:

```bash
sh infra/elk/curl-dev.sh -s 'http://localhost:9200/_snapshot/agora-logs-archive/_all?filter_path=snapshots.snapshot,snapshots.state,snapshots.indices'
sh infra/elk/curl-dev.sh -s --max-time 600 -X POST -H 'Content-Type: application/json' -d '{"indices":"<index>","include_global_state":false}' 'http://localhost:9200/_snapshot/agora-logs-archive/<snapshot>/_restore?wait_for_completion=true'
```

Prod publishes no Elasticsearch port: run the same request in a one-off `elasticsearch-setup` container, whose Vault agent keeps the password while the stack runs (from the repository folder, on the machine that runs prod):

```bash
docker compose -f docker-compose.base.yml -f docker-compose.prod.yml --env-file .env.prod run --rm --no-deps -T elasticsearch-setup sh -c 'printf "user = \"elastic:%s\"\n" "$ELASTIC_PASSWORD" | curl -s --connect-timeout 5 --max-time 30 -K - "http://elasticsearch:9200/_snapshot/agora-logs-archive/_all?filter_path=snapshots.snapshot,snapshots.state,snapshots.indices"'
```

An index that still exists must be deleted first. A restored index keeps its name and its lifecycle policy: if the day in its name is more than 7 days ago, Elasticsearch deletes it again within about 10 minutes. That is the 14-day rule at work; read it in that time.

## Tests

`make test-logs` checks the pipeline with real services. It needs Docker and `jq`, and takes about three minutes. `make test` and `make test-ci` run it too.

1. **The filter.** Each line of `infra/elk/tests/cases.jsonl` goes through the filter of `logstash.conf` in a real Logstash. It must come out with the level that the case names, with a message, without `event.original` (the raw copy of the line that the input adds, which would store every value twice), and with the tag, the message, the rule ids or the path of the case when it names one. A case marked `dropped` must not come out at all. No line may come out dated more than 7 days ago or more than an hour ahead.
2. **The storage and the search.** The result goes into a real Elasticsearch with the index template of the repo and security on, as in the stack. A user with the role of Logstash stores the documents: Elasticsearch must store every one, because a rejected document is a lost log line. That user must then be refused reading, deleting and writing outside `agora-logs-*`; a user with the roles of the Kibana admin must be refused writing and deleting; a request without a login, or with a wrong password, must be refused. An index created today for a line of 6 days ago must count its age from that day. An index made without the date rule, as the earlier version made it, goes through `elasticsearch/reconcile.sh` in the `curl` image of the stack: one dated 30 days ago must be deleted, one dated 3 days ago must count its age from that day, and one dated in the future, one with no calendar day (`2026.02.30`) and two with other names must be left as they are. It runs twice, as at two starts of the stack. The query of the "Error Logs" saved search, run by the Kibana admin's role, must then return the `ERROR` and `FATAL` cases, and nothing else. The query of "WAF blocks" must return the cases with the tag `waf_denied`, and nothing else.
3. **The selection.** A real Filebeat runs with the `filebeat.yml` of the repo next to five containers that each print one line. Two must be collected: one that Compose starts in the project, and one started by hand with the label of the project. Three must not: one of the project that is named like Logstash, one that Compose starts in a project whose name starts with the same text, and one started by hand with a similar name and no label. Compose starts its containers itself (`collect.compose.yml`), because Filebeat reads the label of a container that Compose made differently from a label that stands alone, and a container made by hand does not show that. `sh infra/elk/tests/collect.sh` runs this part alone, in about 30 seconds.

`make test-logs` runs on stand-ins and needs no stack. On a running stack, step 7 of `make test-smoke` (`infra/elk/tests/shipped.sh`) checks that the logs really arrive: every running container of the project that has printed a line since it started must have a document in Elasticsearch that is not older than its start, and at least one document must be from the last five minutes (`SMOKE_LOG_WINDOW`), so that old documents do not hide a Filebeat that has stopped collecting. Logstash and Filebeat are left out, as above. The step says whether lines arrive, not whether they are parsed well.

The test takes the Logstash, Elasticsearch and Filebeat images from `docker-compose.base.yml`, so it runs the versions that the stack runs. `sh infra/elk/tests/run.sh --filter-only` runs the first part alone, in about 40 seconds.

When you change `logstash.conf`, add a case for the new behaviour. A case is one JSON object on one line:

| Key | Content |
| --- | --- |
| `name` | What the case shows. It must be unique. |
| `container` | The name of the container that writes the line, for example `agora-vms-1`. |
| `message` | The line, as the container prints it. Use made-up values only: no real address, name or token. |
| `level` | The `log.level` that the line must get. |
| `log_message` | Optional: the `log.message` that it must get. |
| `tag` | Optional: a tag that it must get, for example `_vms_parse_failed`. |
| `not_tag` | Optional: a tag that it must not get. |
| `dropped` | Optional: `true` when the filter must drop the line. |
| `age_hours` | Optional: the line is dated that many hours before the test runs (negative: ahead), as Filebeat dates it. Without it, the line takes the time Logstash reads it. |

The charts of the dashboard are not tested. They use the same levels as the search.

## Changing the filter

Logstash checks `logstash.conf` every three seconds and reloads it when it has changed, without a restart. If the new filter has an error, Logstash keeps running the last good one and writes the error to its own log (`docker logs agora-logstash-1`).

This works for an edit that changes the file in place, as most editors do. A tool that replaces the file with a new one, such as `git pull`, `git checkout` or `sed -i`, is not seen: the container keeps the old file, because only that one file is mounted into it. After such a change, restart Logstash: `docker restart agora-logstash-1`.

## The contract is the stored fields

The standard is what lands in Elasticsearch, not what each service prints. Each service keeps its own logger and format, and Logstash maps it to these common fields:

| Field | Meaning |
| --- | --- |
| `log.level` | Severity, from the vocabulary below. |
| `log.message` | The human-readable message. |
| `container.name` | Which service wrote the line. Filebeat adds it. |

Searches and dashboards use only the common fields. Fields that are specific to one service are kept under that service's own key, never a shared one: two services that write the same key with different types (a number and a string, for example) make Elasticsearch reject the second document.

For the keys of the standard, Logstash catches a wrong type itself (see `_malformed` under Format). For any other key, the index template sets `ignore_malformed`. When a field arrives with the wrong type, such as a name where a number is expected, Elasticsearch then stores the document without that one field instead of rejecting the whole line. It cannot do that when an object arrives where a single value is expected: that document is rejected, and Logstash reports it in its own log.

Two shapes of a line are known to be rejected in that way, so the line is lost and not tagged:

- A Core line whose `logger` or `err` has another type than usual, such as `err` as text or `logger` as an object. The `_malformed` check covers only `level` and `msg` for Core.
- A line from Core, VMS or the frontend that is valid JSON but not an object, such as a quoted text or a list on a line of its own.

No service writes such lines today.

## Levels

`log.level` holds one of the names below. Logstash translates each service's own names into them.

| `log.level` | Core (pino) | VMS (Python) | Postgres | Meaning |
| --- | --- | --- | --- | --- |
| `DEBUG` | below 30 | DEBUG | DEBUG1–5, detail lines | Developer detail. Off by default. |
| `INFO` | 30–39 | INFO | LOG, NOTICE, INFO | Normal operation. |
| `WARN` | 40–49 | WARNING | WARNING | Unexpected, but handled. |
| `ERROR` | 50–59 | ERROR | ERROR, FATAL | An operation failed. |
| `FATAL` | 60 and above | CRITICAL | PANIC | Needs a human. The service cannot do its job. |
| `UNKNOWN` | | | | The line could not be parsed, so its level is not known. |

Which event gets which level is the decision of the service's owner. pino levels are numbers, and a number between two names takes the name below it: a custom level 35 is `INFO`. A level that is not in the table, such as a misspelt one, is stored as the service wrote it, in upper case. It matches no search and no panel, so the line also gets the tag `_malformed` (see Format).

Two Postgres names need a note. Postgres calls an error `FATAL` when it ends one session, such as a failed login, so it is stored as `ERROR`; only `PANIC` stops the server. After an error, Postgres writes follow-up lines that start with `STATEMENT:`, `DETAIL:`, `HINT:` or `CONTEXT:`. They are stored as `DEBUG`: they are detail for the line before them. So are the further lines of a multi-line SQL statement, which Postgres starts with a tab.

anvil, the chain of the dev stack, runs with `--quiet` and prints only its errors, with no level. It has no parser: its lines are stored as `UNKNOWN` with the tag `_no_parser`, so a search for `log.level: UNKNOWN` finds them.

nginx access lines, the audit records of the WAF and the request lines of Next.js carry no level, so Logstash derives one from the response status: 5xx is `ERROR`, 4xx is `WARN`, anything else is `INFO`. Lines of the nginx error log keep their own level: `notice` and `info` are `INFO`, `warn` is `WARN`, `error` and `crit` are `ERROR`, `alert` and `emerg` are `FATAL`.

## Format

**Services we write** (Core backend, VMS, and later the frontend) write one JSON object per line, with these keys:

| Key | Content |
| --- | --- |
| `level` | The level, as the service's logger names it. Logstash translates it. |
| `msg` | The message. |
| `logger` | The name of the logger or module. |
| `err` | Only for an exception: the error with its traceback. |

A service may add more keys. One event is one line: a traceback goes inside `err`, not on lines of its own.

`level`, `msg` and `logger` are text, and so is `err` for VMS and the frontend. Core is the exception that pino brings: its `level` is a number and its `err` is an object. A JSON line that gives one of these keys another type gets the tag `_malformed`. So does any line, from any service, whose level is not one of the names in the table above. The line is stored, with its level when Logstash could still read one, so a search for `tags: _malformed` lists the lines that break the format, and `container.name` shows which service to fix.

**Third-party services** (nginx, Postgres, Vault, Elasticsearch, Kibana) keep their native format, and Logstash parses it.

**The audit record of the WAF.** ModSecurity writes one JSON line for each request that matched a rule, or that got a 5xx or a 4xx other than 404. Logstash stores these fields of it:

| Field | Content |
| --- | --- |
| `nginx.rule_ids` | The ids of the rules that matched, as text, sorted. |
| `nginx.status_code` | The status of the response, as a number. |
| `nginx.method` | The method of the request. |
| `nginx.path` | The path of the request, without the query. |

`log.message` holds `WAF`, the status, the method, the path and the rule ids, such as `WAF 403 GET / 942450,949110`. A record of a request that the WAF rejected gets the tag `waf_denied`. The WAF rejected a request when the status is 400 or 403 and one of its rule ids belongs to a rule that rejects (`@deny` in `logstash.conf`). A 403 without rule ids on `/welcome` or `/join` also gets the tag, because rule 1007 drops the rule ids there. A 401 or a 403 of the app does not get it. The "WAF blocks" search lists these records.

The frontend is both: the app's own lines are ours to write as JSON, but Next.js prints its request lines and its start-up text itself. Logstash reads those as text.

A line that cannot be parsed is not dropped. It is stored with its raw text in `log.message`, the level `UNKNOWN` and a `_…_failed` tag, so that a search for `log.level: UNKNOWN` finds every such line. A container that has no parser in `logstash.conf` gets the same level and the tag `_no_parser`: every stored line has a level and a message.

Logstash picks the parser by the name of the container, and `logstash.conf` holds the names that the default project gives: `agora-vms-1`, `agora-nginx-1` and so on. With another project name (`COMPOSE_PROJECT_NAME`), or a second instance of a service, the lines are still stored, but as `UNKNOWN` with the tag `_no_parser`, so an error in them does not show in "Error Logs".

## What a line may contain

The rule is in [`DATA_RETENTION.md`](../../DATA_RETENTION.md), section "Logs and Elasticsearch". It binds every service that writes a log line, and the service that writes the line is responsible for it. In short:

- No passwords, credentials, tokens, token hashes, signing keys or connection strings.
- No personal data: no email addresses, no account names, no subject UUIDs.
- The identifier of a motion, of an event or of a request is fine, as long as the line does not tie it to the identity of an account.

The same policy allows these indices for synthetic development data only. Log ingestion is not approved for an environment with real personal data.

## Not in the standard yet

- One request id shared by nginx, Core and VMS, to follow a request across services.
- Identifiers as separate keys instead of text inside the message.
