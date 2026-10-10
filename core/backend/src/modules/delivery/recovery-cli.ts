import { parseArgs } from "node:util";
import { InvalidRecoveryInputError, RecoveryRefusedError, createRecoveryService, parseRecoveryActor, parseRecoveryRequest, parseRecoveryTarget, type RecoveryActor, type RecoveryRepository } from "./recovery";

export const RECOVERY_USAGE = `Usage:
  recovery inspect --kind open|erasure --id UUID
  recovery requeue --kind open|erasure --id UUID --request-id UUID --expected-status blocked --expected-attempt-count N --reason-code configuration_repaired|provider_recovered
  recovery replay-erasure --kind erasure --id UUID --request-id UUID --expected-status delivered|duplicate --expected-attempt-count N --reason-code provider_restore|legacy_erasure_repair
Deployment-operator tool. It schedules existing work; it does not dispatch or enable workers.
`;

interface Dependencies {
  connect(): { repository: RecoveryRepository; disconnect(): Promise<void> };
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
    } });
    const names = tokens.filter((token) => token.kind === "option").map((token) => token.name);
    if (new Set(names).size !== names.length) throw new InvalidRecoveryInputError();
    if (values.help && args.length === 1) {
      help = true;
    } else {
      const [action] = positionals;
      if (positionals.length !== 1 || values.help || !["inspect", "requeue", "replay-erasure"].includes(action ?? "")) throw new InvalidRecoveryInputError();
      if (action === "inspect" && Object.keys(values).some((key) => !["kind", "id"].includes(key))) throw new InvalidRecoveryInputError();
      const target = parseRecoveryTarget({ kind: values.kind, jobId: values.id });
      const request = action === "inspect" ? undefined : parseRecoveryRequest({ ...target, action, requestId: values["request-id"], expectedStatus: values["expected-status"],
        expectedAttemptCount: values["expected-attempt-count"] !== undefined && /^(0|[1-9][0-9]*)$/u.test(values["expected-attempt-count"])
          ? Number(values["expected-attempt-count"]) : NaN,
        reasonCode: values["reason-code"],
      });
      // Validate via the service before opening a connection; invalid inputs
      // cannot cause a query or echo a supplied secret in an error message.
      const actor = action === "inspect" ? undefined : parseRecoveryActor(dependencies.executionContext());
      const connection = dependencies.connect();
      disconnect = () => connection.disconnect();
      const service = createRecoveryService(connection.repository);
      response = { ok: true, result: action === "inspect" ? await service.inspect(target) : await service.recover(request, actor) };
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
