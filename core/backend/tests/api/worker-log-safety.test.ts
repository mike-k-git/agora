import assert from "node:assert/strict";
import { test } from "node:test";

import { createErasureDeliveryService } from "../../src/modules/auth/erasure-delivery";
import type { AccountErasureDeliveryRepository } from "../../src/modules/auth/erasure-delivery-repository";
import { createOpenDeliveryService } from "../../src/modules/motions/open-delivery";
import type { MotionOpenDeliveryRepository } from "../../src/modules/motions/delivery-repository";

const sentinel = "synthetic-private-worker-value";
const unexpected = async (): Promise<never> => { throw new Error("Unexpected delivery after failed claim"); };

for (const kind of ["OPEN", "erasure"] as const) {
  for (const scenario of ["name", "getters", "known-code", "unknown-code", "non-error"] as const) {
    test(`${kind} timer failure logs only safe metadata: ${scenario}`, async () => {
      let getterCalls = 0, claims = 0;
      const failure: unknown = scenario === "non-error" ? { password: sentinel, cause: { token: sentinel } } : new Error(sentinel, { cause: { password: sentinel } });
      if (failure instanceof Error) {
        if (scenario === "getters") {
          for (const key of ["name", "code"]) Object.defineProperty(failure, key, { get() { getterCalls++; return sentinel; } });
        } else {
          Object.defineProperty(failure, "name", { value: scenario === "known-code" ? "PrismaClientKnownRequestError" : sentinel });
          Object.defineProperty(failure, "code", { value: scenario === "known-code" ? "P1001" : sentinel });
        }
      }
      const records: Array<{ level: string; data: object; message: string }> = [];
      const logged = Promise.withResolvers<void>();
      const logger = {
        info(data: object, message: string) { records.push({ level: "info", data, message }); },
        error(data: object, message: string) { records.push({ level: "error", data, message }); logged.resolve(); },
      };
      const claimPending = async (): Promise<never> => { claims++; throw failure; };
      const openRepository: MotionOpenDeliveryRepository = { claimPending, getSnapshot: unexpected, beginDispatch: unexpected, applyResult: unexpected };
      const erasureRepository: AccountErasureDeliveryRepository = {
        claimPending, beginDispatch: unexpected, heartbeat: unexpected, markDelivered: unexpected,
        markDuplicate: unexpected, markBlocked: unexpected, reschedule: unexpected,
        getStatusCounts: unexpected, requeueTerminal: unexpected,
      };
      const service = kind === "OPEN"
        ? createOpenDeliveryService({ repository: openRepository, client: { requestTimeoutMs: 40_000, open: unexpected }, logger, enabled: true })
        : createErasureDeliveryService({ repository: erasureRepository, client: { requestTimeoutMs: 10_000, deliver: unexpected }, logger,
          enabled: true, intervalSeconds: 30, batchSize: 1, leaseSeconds: 120, maxBackoffSeconds: 60 });
      const timeout = setTimeout(() => logged.reject(new Error("Expected timer failure log")), 2_000);
      try {
        service.start(); service.start();
        await logged.promise;
        assert.equal(claims, 1);
        assert.equal(records.length, 1);
        assert.equal(records[0]!.level, "error");
        assert.equal(records[0]!.message, kind === "OPEN" ? "Motion OPEN delivery pass failed" : "Account erasure delivery pass failed");
        assert.deepEqual(records[0]!.data, scenario === "known-code"
          ? { errorType: "PrismaClientKnownRequestError", errorCode: "P1001" }
          : { errorType: scenario === "non-error" ? "object" : "Error" });
        assert.equal(JSON.stringify(records).includes(sentinel), false);
        assert.equal(getterCalls, 0);
      } finally { clearTimeout(timeout); await service.stop(); }
    });
  }
}
