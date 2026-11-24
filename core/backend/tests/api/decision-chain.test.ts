import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { setImmediate as turn, setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";

import { fixture, type RpcRequest, testBlock, testContract, testWriter } from "../helpers/decision-verifier-fixture";

const unavailable = { kind: "unavailable", errorCode: "decision_rpc_unavailable" };

test("decision RPC bounds a transport ignoring abort and cancels late headers without issuing another RPC", async () => {
  const release = Promise.withResolvers<Response>(); let sends = 0, cancelled = 0;
  const f = fixture({ requestTimeoutMs: 20, fetch: () => { sends++; return release.promise; } });
  assert.deepEqual(await f.verifier.verify(f.context, f.tally), unavailable); assert.equal(sends, 1);
  release.resolve(new Response(new ReadableStream({ cancel() { cancelled++; } })));
  await turn(); assert.equal(cancelled, 1); assert.equal(sends, 1);
});

test("decision RPC bounds stalled body reads and cancels them without waiting on the stream", async () => {
  let cancelled = 0;
  const f = fixture({ requestTimeoutMs: 20, fetch: async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(Buffer.from('{"jsonrpc":"2.0",')); }, cancel() { cancelled++; },
  })) });
  assert.deepEqual(await f.verifier.verify(f.context, f.tally), unavailable); await turn(); assert.equal(cancelled, 1);
});

test("decision RPC rejects oversized, malformed JSON/UTF-8, missing-result, wrong-id and error responses", async () => {
  const responses = [
    () => new Response("x".repeat(4097)),
    () => new Response("not-json"),
    () => new Response(new Uint8Array([0xff, 0xfe])),
    () => Response.json({ jsonrpc: "2.0", id: 1 }),
    () => Response.json({ jsonrpc: "2.0", id: 2, result: "0x7a69" }),
    () => Response.json({ jsonrpc: "2.0", id: 1, error: { code: -1, message: "private token" } }),
    () => Response.json({ jsonrpc: "2.0", id: 1, result: "0x7a69", error: { code: -1 } }),
  ];
  for (const response of responses) {
    const f = fixture({ fetch: async () => response() }); assert.deepEqual(await f.verifier.verify(f.context, f.tally), unavailable);
  }
});

test("decision RPC handles failure status before an unreadable body and never retries", async () => {
  for (const status of [301, 401, 403, 429, 500, 503]) {
    let cancelled = 0, calls = 0;
    const f = fixture({ fetch: async () => { calls++; return new Response(new ReadableStream({ cancel() { cancelled++; } }), { status }); } });
    assert.deepEqual(await f.verifier.verify(f.context, f.tally), unavailable); await turn(); assert.equal(calls, 1); assert.equal(cancelled, 1);
  }
});

test("decision RPC uses one whole-proof deadline rather than a fresh timeout for every method", async () => {
  let sends = 0; const reference = fixture();
  const f = fixture({ requestTimeoutMs: 40, fetch: async (url, init) => {
    sends++; await delay(15);
    return reference.send(url, init);
  } });
  assert.deepEqual(await f.verifier.verify(f.context, f.tally), unavailable); assert.ok(sends <= 3);
});

test("decision RPC refuses malformed words, nonexistent contract responses and null block evidence instead of inventing zero", async () => {
  for (const fault of ["null-block", "empty-contract", "padded-writer"] as const) {
    const f = fixture();
    f.changeRpc((r, value) => {
      if (fault === "null-block" && r.method === "eth_getBlockByNumber") return null;
      if (r.method === "eth_call") return fault === "empty-contract" ? "0x" : "0x" + "01".repeat(32);
      return value;
    });
    assert.deepEqual(await f.verifier.verify(f.context, f.tally), { kind: "operator", errorCode: "invalid_decision_chain_evidence" });
  }
});

async function server(run: (url: string, calls: string[]) => Promise<void>, respond: (request: IncomingMessage, reply: ServerResponse) => Promise<void>) {
  const calls: string[] = [], errors: unknown[] = [];
  const app = createServer((req, res) => { calls.push(req.url ?? ""); void respond(req, res).catch((error) => { errors.push(error); res.writeHead(500); res.end(); }); });
  await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
  try {
    const address = app.address(); assert.ok(address && typeof address !== "string");
    await run(`http://127.0.0.1:${address.port}/rpc`, calls); assert.deepEqual(errors, []);
  } finally { app.closeAllConnections(); await new Promise<void>((resolve) => app.close(() => resolve())); }
}

test("decision verifier performs real bounded loopback JSON-RPC with trusted path and no provider bearer credentials", async () => {
  const f = fixture();
  await server(async (url, calls) => {
    const { createDecisionVerifier } = await import("../../src/modules/motions/decision-verifier");
    const verifier = createDecisionVerifier({ ...f.options, trusted: { rpcUrl: url, chainId: 31337, contractAddress: testContract, writerAddress: testWriter }, fetch });
    assert.equal((await verifier.verify(f.context, f.tally)).kind, "verified");
    assert.deepEqual(calls, Array(6).fill("/rpc"));
  }, async (req, res) => {
    assert.equal(req.method, "POST"); assert.equal(req.headers.authorization, undefined); assert.equal(req.headers.cookie, undefined);
    const parts: Buffer[] = []; for await (const part of req) parts.push(Buffer.from(part));
    const response = await f.send("http://unused.invalid", { body: Buffer.concat(parts).toString() });
    res.writeHead(200, { "content-type": "application/json" }); res.end(await response.text());
  });
});

test("decision RPC real HTTP refuses redirects without following a response-selected authority", async () => {
  await server(async (url, calls) => {
    const f = fixture({ trusted: { rpcUrl: url, chainId: 31337, contractAddress: testContract, writerAddress: testWriter }, fetch });
    assert.deepEqual(await f.verifier.verify(f.context, f.tally), unavailable); assert.deepEqual(calls, ["/rpc"]);
  }, async (_req, res) => { res.writeHead(302, { location: "/untrusted" }); res.end(); });
});

test("decision RPC real HTTP has bounded header/body waits", async () => {
  for (const sendHeaders of [false, true]) await server(async (url, calls) => {
    // Let loopback dispatch and headers reach the client under runner load.
    // The injected transport tests above cover the short deadline cases.
    const f = fixture({ trusted: { rpcUrl: url, chainId: 31337, contractAddress: testContract, writerAddress: testWriter }, fetch });
    assert.deepEqual(await f.verifier.verify(f.context, f.tally), unavailable); assert.equal(calls.length, 1);
  }, async (_req, res) => { if (sendHeaders) { res.writeHead(200); res.flushHeaders(); res.write('{"jsonrpc":'); } });
});
