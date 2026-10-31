# Logs: the standard and the ELK pipeline

Every container's output is collected by Filebeat, parsed by Logstash (`logstash.conf`) and stored in Elasticsearch, where Kibana (http://localhost:5601) searches it. This page defines what a log line must look like so that all services can be searched the same way.

## What is collected

Filebeat reads the output of every container on the host, so `filebeat.yml` limits it to the containers of this Compose project: those that carry the label `com.docker.compose.project` with exactly the project name (`agora` by default). Compose sets that label on every container that it starts. A container that someone starts by hand without that label, or another project on the same machine, is not collected, even when its name starts with `agora-`.

Two containers of the project are left out on purpose: Logstash and Filebeat. A line about an event that failed would be shipped and could fail again, in a loop. They report their state through their healthcheck instead: `docker ps` shows them as `healthy` or `unhealthy`.

Blank lines are dropped.

## Tests

`make test-logs` checks the pipeline with real services. It needs Docker and `jq`, and takes about three minutes. `make test` and `make test-ci` run it too.

1. **The filter.** Each line of `infra/elk/tests/cases.jsonl` goes through the filter of `logstash.conf` in a real Logstash. It must come out with the level that the case names, with a message, without `event.original` (the raw copy of the line that the input adds, which would store every value twice), and with the tag or the message of the case when it names one. A case marked `dropped` must not come out at all.
2. **The storage and the search.** The result goes into a real Elasticsearch with the index template of the repo. Elasticsearch must store every document, because a rejected document is a lost log line. The query of the "Error Logs" saved search must then return the `ERROR` and `FATAL` cases, and nothing else.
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

nginx access lines and the request lines of Next.js carry no level, so Logstash derives one from the response status: 5xx is `ERROR`, 4xx is `WARN`, anything else is `INFO`. Lines of the nginx error log keep their own level: `notice` and `info` are `INFO`, `warn` is `WARN`, `error` and `crit` are `ERROR`, `alert` and `emerg` are `FATAL`.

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
