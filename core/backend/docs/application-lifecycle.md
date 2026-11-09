# Core application lifecycle

This Core-owned slice prepares the application for the activation queue on #132.
It does not register governance, ballot, result/receipt or notification candidates,
select a deployment profile, or depend on pending #345/#347 changes.

## Ownership and ordering

`index.ts` gives one `createApplicationLifecycle` instance the HTTP listener,
refresh cleanup, optional erasure delivery and shared database pool. Background
owners start only after listen succeeds. A stop arriving during listen prevents
later worker starts and closes the eventual listener. A partially failed startup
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

## Gates retained

There is no application-wide force timer or new environment setting. An owner
that never completes can keep shutdown pending. Choosing an external kill/grace
policy and demonstrating durable recovery from it remains a joint deployment
review, not a guarantee derived from a component timeout. The current cleanup
and erasure stop wait defaults are unchanged.

The existing inactive governance owner remains unchanged and absent from runtime
imports. Its `stop()` / `drain()` boundary can be owned by this lifecycle when a
separate reviewed activation slice supplies its trusted profile and cadence.
Do not enable it or register public voting/result routes as a consequence of
landing this lifecycle work. Notifications still follow #345's contract review;
fixture-only #347 does not gate or activate application behavior.

Before enabling governance, agree the Core/VMS/infrastructure profile, supported
capacity, timeout/lease relationships and actual process/container grace; compose
exactly one owner and scheduler; test admitted transactions, restart/recovery and
the genuine minimum-duration local voting journey. Browser and Fuji acceptance
remain separate evidence.

## Verification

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
