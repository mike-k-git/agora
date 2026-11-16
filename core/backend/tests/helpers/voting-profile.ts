import { generateKeyPairSync } from "node:crypto";

/** Constructor relationships only. Never an accepted demo/deployment profile. */
export function votingProfile() {
  return {
    cadenceMs: 60_000, stopTimeoutMs: 10,
    timeouts: { openMs: 1000, sealMs: 1000, tallyMs: 1000, ballotMs: 1000, receiptMs: 1000 },
    chain: { chainId: 31337, contractAddress: "0x" + "12".repeat(20),
      writerAddress: "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf" },
    proof: { timeoutMs: 1000, maxResponseBytes: 4096 },
    capacity: { prepareOpenBatch: 1, openBatch: 1, closePage: 1, sealPage: 1, resultsPage: 1, maxFrozenUnits: 100 },
    delivery: { openLeaseSeconds: 120, openMaxBackoffSeconds: 1,
      sealLeaseSeconds: 120, sealMinimumRemainingSeconds: 70, sealRetryGapSeconds: 1 },
  };
}
export function votingKeys() {
  const service = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const user = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const encode = (pair: typeof service) => Buffer.from(pair.privateKey.export({ type: "pkcs8", format: "pem" })).toString("base64");
  return { service, user, serviceKeyBase64: encode(service), userKeyBase64: encode(user) };
}
