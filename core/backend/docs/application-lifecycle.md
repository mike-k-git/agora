# Core application lifecycle

[Core startup](../src/index.ts) owns the HTTP listener, the database pool and
background services through one application lifecycle. Normal startup
registers account export and publication notifications. When voting is
enabled, it also registers ballot and result/receipt routes.

## Ownership and ordering

`index.ts` gives one `createApplicationLifecycle` instance the HTTP listener,
refresh cleanup, optional erasure delivery, optional voting routine and shared
database pool. Background owners start only after listen succeeds. A stop
arriving during listen prevents later worker starts and closes the listener
once it starts. A partially failed startup
uses the same shutdown path. Construction failures before lifecycle ownership
close an already-built app, then disconnect the unused pool.

Shutdown is idempotent, including repeated process signals. It synchronously
signals every owner before waiting for any owner. HTTP close runs concurrently
with background drains. Each owner supplies both its existing bounded `stop()`
wait and `drain()` retaining actual in-flight work. Refresh cleanup admits no new
page after stop. The pool disconnects once, only after all drains and HTTP close
complete successfully. A failed drain/HTTP close reports incomplete and retains
the pool. A failed erasure pass counts as settled once it has actually finished;
its caller/timer still observes or logs the failure and durable retry state is
unchanged. A stop timeout alone does not prove that work stopped.

Core explicitly disables forced connection closure. Its HTTP drain tracks
admitted requests and awaited route handlers, including handlers whose peers
have disconnected. Responses completed during close send `Connection: close`.
Authentication errors settle through the error hook; a disconnected handler
releases its request only after its awaited work completes. Admission closes
before the drain snapshot, and the drain also waits for handler work added by
already admitted authentication continuations. Request handlers must await their
service/database work. Detached work requires a separately owned background
service; sending a response or dropping a socket does not make it safe to close
the pool.

## Deployment configuration

Core's stop waits bound the caller's wait for an owner. A drain still waits
for actual work. The [production Compose configuration](../../../docker-compose.prod.yml)
allows Core 60 seconds to shut down before Docker forces a stop.

The supplied stacks enable [voting](voting-application-activation.md).
Erasure delivery uses its own `ERASURE_DELIVERY_ENABLED` flag, which defaults
to false. Core still commits and queues erasure when delivery is disabled.
The [deployed erasure acceptance run](https://github.com/mike-k-git/agora/issues/419)
remains pending.

## Lifecycle change verification

The API regressions exercise synchronous all-owner signalling, late completion
past a stop bound, pending-listen stop, partially failed startup, independent
shutdown failures, repeated shutdown and safe diagnostics. They include real
refresh/erasure services, real loopback HTTP with a held handler and aborted
handler/authentication work, and the actual Core entrypoint in child processes
for SIGTERM, same-port restart and occupied-port failure. Child processes use a
synthetic unreachable database and disabled workers: these process checks prove
listener/lifecycle behavior, not live database or provider recovery.

Local validation on main `796f3de` plus this slice: all 743 Core API tests,
source/test typechecking, migration parity and the build pass. Six focused
PostgreSQL 18.6 governance tests pass under a non-superuser CREATEDB role. The
new application test uses a separate real Prisma pool: shutdown reaches its
stop wait bound, an admitted OPEN preparation commits, the actual pool then
disconnects, and the fixture inspector confirms one durable OPEN command and no
provider delivery. Its final teardown revision was rerun separately. Five
restored negative controls detect skipped application drains, skipped HTTP
work, cleanup/erasure drains reduced to stop waits, and premature real pool
closure. The full DB suite, live VMS/chain, browser and deployed grace/recovery
acceptance were not run.
