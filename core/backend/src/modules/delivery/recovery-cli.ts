import { parseArgs } from "node:util";
import { InvalidRecoveryInputError, RecoveryRefusedError, createRecoveryService, parseRecoveryActor, parseRecoveryListQuery, parseRecoveryRequest, parseRecoveryTarget, type RecoveryActor, type RecoveryRepository } from "./recovery";
import { parseMotionCancellation, parseMotionInspection, type MotionCancellationRepository } from "../motions/operator-cancellation";

export const RECOVERY_USAGE = `Usage:
  recovery list [--kind open|erasure] [--status blocked|delivered|duplicate] [--limit 1..100] [--after-kind open|erasure --after-id UUID]
  recovery inspect --kind open|erasure --id UUID
  recovery requeue --kind open|erasure --id UUID --request-id UUID --expected-status blocked --expected-attempt-count N --reason-code configuration_repaired|provider_recovered
  recovery replay-erasure --kind erasure --id UUID --request-id UUID --expected-status delivered|duplicate --expected-attempt-count N --reason-code provider_restore|legacy_erasure_repair
  recovery inspect-motion --id UUID
  recovery cancel-motion --id UUID --request-id UUID --expected-fence SHA256 --reason-code voting_never_opened
Deployment-operator tool. It schedules existing work; it does not dispatch or enable workers.
List defaults: blocked jobs of both kinds, limit 50. Delivered/duplicate require --kind erasure.
Continue with result.nextCursor and unchanged filters; inspect a selected job before mutation.
`;

const allowedOptions: Record<string, readonly string[]> = {
  list: ["kind", "status", "limit", "after-kind", "after-id"],
  inspect: ["kind", "id"],
  requeue: ["kind", "id", "request-id", "expected-status", "expected-attempt-count", "reason-code"],
  "replay-erasure": ["kind", "id", "request-id", "expected-status", "expected-attempt-count", "reason-code"],
  "inspect-motion": ["id"],
  "cancel-motion": ["id", "request-id", "expected-fence", "reason-code"],
};

function integerOption(value: string | undefined): number | undefined {
  return value === undefined ? undefined : /^(0|[1-9][0-9]*)$/u.test(value) ? Number(value) : NaN;
}

interface Dependencies {
  connect(): { repository: RecoveryRepository; motionCancellation?: MotionCancellationRepository; disconnect(): Promise<void> };
  executionContext(): RecoveryActor;
  stdout(text: string): void;
  stderr(text: string): void;
}

export async function runRecoveryCli(args: string[], dependencies: Dependencies): Promise<number> {
  let disconnect: (() => Promise<void>) | undefined;
  let exitCode = 0;
  let response: unknown;
  let help = false;
  try {
    const { values, positionals, tokens } = parseArgs({ args, strict: true, tokens: true, allowPositionals: true, options: {
      help: { type: "boolean" }, kind: { type: "string" }, id: { type: "string" },
      "request-id": { type: "string" }, "expected-status": { type: "string" },
      "expected-attempt-count": { type: "string" }, "reason-code": { type: "string" },
      status: { type: "string" }, limit: { type: "string" },
      "after-kind": { type: "string" }, "after-id": { type: "string" },
      "expected-fence": { type: "string" },
    } });
    const names = tokens.filter((token) => token.kind === "option").map((token) => token.name);
    if (new Set(names).size !== names.length) throw new InvalidRecoveryInputError();
    if (values.help && args.length === 1) {
      help = true;
    } else {
      const [action] = positionals;
      if (positionals.length !== 1 || values.help || !Object.hasOwn(allowedOptions, action ?? "")) throw new InvalidRecoveryInputError();
      if (Object.keys(values).some((key) => !allowedOptions[action!]!.includes(key))) throw new InvalidRecoveryInputError();
      if (action === "inspect-motion" || action === "cancel-motion") {
        const id = parseMotionInspection(values.id);
        const request = action === "cancel-motion" ? parseMotionCancellation({
          motionId: id, requestId: values["request-id"], expectedFence: values["expected-fence"], reasonCode: values["reason-code"],
        }) : undefined;
        const actor = request ? parseRecoveryActor(dependencies.executionContext()) : undefined;
        const connection = dependencies.connect();
        disconnect = () => connection.disconnect();
        if (!connection.motionCancellation) throw new Error("Motion recovery unavailable");
        response = { ok: true, result: request && actor
          ? await connection.motionCancellation.cancel(request, actor)
          : await connection.motionCancellation.inspect(id) };
      } else {
        const listing = action === "list" ? parseRecoveryListQuery({
          kind: values.kind, status: values.status, limit: integerOption(values.limit),
          after: values["after-kind"] === undefined && values["after-id"] === undefined ? undefined
            : { kind: values["after-kind"], jobId: values["after-id"] },
        }) : undefined;
        const target = action === "list" ? undefined : parseRecoveryTarget({ kind: values.kind, jobId: values.id });
        const mutation = action === "requeue" || action === "replay-erasure";
        const request = !mutation ? undefined : parseRecoveryRequest({ ...target, action, requestId: values["request-id"], expectedStatus: values["expected-status"],
          expectedAttemptCount: integerOption(values["expected-attempt-count"]),
          reasonCode: values["reason-code"],
        });
        // Validate via the service before opening a connection; invalid inputs
        // cannot cause a query or echo a supplied secret in an error message.
        const actor = !mutation ? undefined : parseRecoveryActor(dependencies.executionContext());
        const connection = dependencies.connect();
        disconnect = () => connection.disconnect();
        const service = createRecoveryService(connection.repository);
        response = { ok: true, result: action === "list" ? await service.list(listing)
          : action === "inspect" ? await service.inspect(target) : await service.recover(request, actor) };
      }
    }
  } catch (error) {
    const invalid = error instanceof InvalidRecoveryInputError || (typeof error === "object" && error !== null && "code" in error && String(error.code).startsWith("ERR_PARSE_ARGS"));
    exitCode = invalid ? 2 : 1;
    response = { ok: false, error: invalid ? "invalid_arguments" : error instanceof RecoveryRefusedError ? error.code : "recovery_failed" };
  } finally {
    try { await disconnect?.(); } catch { exitCode = 1; response = { ok: false, error: "recovery_failed" }; }
  }
  if (help) dependencies.stdout(RECOVERY_USAGE);
  else (exitCode === 0 ? dependencies.stdout : dependencies.stderr)(`${JSON.stringify(response)}\n`);
  return exitCode;
}
