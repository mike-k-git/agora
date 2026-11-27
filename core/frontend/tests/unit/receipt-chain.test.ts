/* eslint-disable @typescript-eslint/no-explicit-any -- the tests mutate JSON into shapes the schema rejects */

import test, { describe } from "node:test";
import { findDeployment, readChain, readAnchorTx } from "@/lib/receipt/chain";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkReceipt } from "@/lib/receipt/verify";
import type { Verdict } from "@/lib/receipt/verify";
import { utf8ToBytes, concatBytes, hexToBytes, bytesToHex } from "@noble/hashes/utils.js";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { receiptText } from "@/lib/receipt/buttons";

describe("findDeployment", () => {
  test("anvil row", () => {
    const d = findDeployment(31337, "0x5FbDB2315678afecb367f032d93F642f64180aa3");
    if (d === null) assert.fail("no anvil row");
    assert.equal(d.chainId, 31337);
    assert.equal(d.contract, "0x5fbdb2315678afecb367f032d93f642f64180aa3");
    assert.equal(d.rpcUrl, "http://localhost:8545");
    assert.equal(d.blockTag, "latest");
    assert.equal(d.txUrl, null);
  });

  test("Fuji row", () => {
    const d = findDeployment(43113, "0x44B93c194EEa884bf963f19298f5E7F939DCc1B9");
    if (d === null) assert.fail("no Fuji row");
    assert.equal(d.chainId, 43113);
    assert.equal(d.contract, "0x44b93c194eea884bf963f19298f5e7f939dcc1b9");
    assert.equal(d.rpcUrl, "https://api.avax-test.network/ext/bc/C/rpc");
    assert.equal(d.blockTag, "finalized");
    assert.equal(d.txUrl?.("0xab"), "https://testnet.snowtrace.io/tx/0xab");
  });

  test("the Fuji rehearsal contract is not trusted (#354)", () => {
    assert.equal(findDeployment(43113, "0x1E456a8B089Bd79966Ba03AFe3F8f50Eb9e1e056"), null);
  });

  test("checksum or lower", () => {
    const d = findDeployment(43113, "0x44b93c194eea884bf963f19298f5e7f939dcc1b9");
    if (d === null) assert.fail("no Fuji row with lower-case contract");
    assert.equal(d.chainId, 43113);
  });

  test("contract on another chain", () => {
    const d = findDeployment(43113, "0x5FbDB2315678afecb367f032d93F642f64180aa3");
    assert.equal(d, null);
  });

  test("unknown contract", () => {
    const d = findDeployment(31337, "0x" + "11".repeat(20));
    assert.equal(d, null);
  });

  test("prod build, chain 31337", () => {
    const prev = process.env.NODE_ENV;
    try {
      Object.assign(process.env, { NODE_ENV: "production" });
      assert.equal(findDeployment(31337, "0x5FbDB2315678afecb367f032d93F642f64180aa3"), null);
      const d = findDeployment(43113, "0x44B93c194EEa884bf963f19298f5E7F939DCc1B9");
      if (d === null) assert.fail("no Fuji row");
      assert.equal(d.chainId, 43113);
    } finally {
      if (prev === undefined) {
        Reflect.deleteProperty(process.env, "NODE_ENV");
      } else {
        Object.assign(process.env, { NODE_ENV: prev });
      }
    }
  });
});

const FIXTURE = readFileSync(new URL("fixtures/receipt-3-units.json", import.meta.url), "utf8");
const env = JSON.parse(FIXTURE);
const r = env.receipt;
const KEY0 = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266";
const ANVIL = findDeployment(31337, env.contract);
if (ANVIL === null) assert.fail("no anvil row");
const MOTION_WORD = r.motion_id.replaceAll("-", "") + "0".repeat(32);
const COMMITTED = "0xa2cb61cbfcc5d5860643ed1fa8df76323db81616d8bcf935d5f09f0183f93f9d";

const answers = (): Record<string, unknown> => ({
  eth_chainId: "0x7a69",
  eth_getBlockByNumber: { number: "0x5" },
  "0x453a2abc": "0x" + "0".repeat(24) + KEY0.slice(2),
  "0x4a50fef1": "0x" + r.signed_decision.primitive,
  eth_getTransactionReceipt: {
    status: "0x1",
    to: env.contract.toLowerCase(),
    blockNumber: "0x4",
    logs: [
      {
        address: env.contract.toLowerCase(),
        topics: [COMMITTED, "0x" + MOTION_WORD],
        data: "0x" + "0".repeat(63) + "1" + r.signed_decision.primitive + "0".repeat(64),
      },
    ],
  },
});

type Call = { url: string; method: string; params: any[] };

function fakeFetch(a: Record<string, unknown>, calls: Call[] = []): typeof fetch {
  return async (url, init) => {
    const { id, method, params } = JSON.parse(String(init?.body));
    calls.push({ url: String(url), method, params });
    const key = method === "eth_call" ? params[0].data.slice(0, 10) : method;
    let result = a[key];
    if (typeof result === "function") result = result(params);
    if (result instanceof Error) throw result;
    return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }));
  };
}

describe("readChain", () => {
  test("reads the fixture", async () => {
    assert.deepEqual(await readChain(ANVIL, MOTION_WORD, fakeFetch(answers())), {
      writer: KEY0,
      slot: r.signed_decision.primitive,
      blockNumber: BigInt(5),
    });
  });

  test("pins both calls to the block", async () => {
    const calls: Call[] = [];
    await readChain(ANVIL, MOTION_WORD, fakeFetch(answers(), calls));
    const ethCalls = calls.filter((c) => c.method === "eth_call");
    assert.equal(ethCalls.length, 2);
    for (const c of ethCalls) {
      assert.equal(c.params[1], "0x5");
      assert.equal(c.params[0].to, ANVIL.contract);
    }
  });

  test("zero slot", async () => {
    const a = { ...answers(), "0x4a50fef1": "0x" + "0".repeat(64) };
    const read = await readChain(ANVIL, MOTION_WORD, fakeFetch(a));
    if ("failure" in read) assert.fail("expected a read");
    assert.equal(read.slot, "0".repeat(64));
  });

  test("0x slot", async () => {
    const a = { ...answers(), "0x4a50fef1": "0x" };
    const read = await readChain(ANVIL, MOTION_WORD, fakeFetch(a));
    assert.deepEqual(read, { failure: "no_contract" });
  });

  test("other slot", async () => {
    const a = { ...answers(), "0x4a50fef1": "0x" + "ab".repeat(32) };
    const read = await readChain(ANVIL, MOTION_WORD, fakeFetch(a));
    if ("failure" in read) assert.fail("expected a read");
    assert.equal(read.slot, "ab".repeat(32));
  });

  test("wrong chain", async () => {
    const a = { ...answers(), eth_chainId: "0xa869" };
    const read = await readChain(ANVIL, MOTION_WORD, fakeFetch(a));
    assert.deepEqual(read, { failure: "wrong_chain" });
  });

  test("short writer word", async () => {
    const a = { ...answers(), "0x453a2abc": "0x" + KEY0.slice(2) };
    const read = await readChain(ANVIL, MOTION_WORD, fakeFetch(a));
    assert.deepEqual(read, { failure: "bad_answer" });
  });

  test("writer not a string", async () => {
    const a = { ...answers(), "0x453a2abc": 5 };
    const read = await readChain(ANVIL, MOTION_WORD, fakeFetch(a));
    assert.deepEqual(read, { failure: "bad_answer" });
  });

  test("short slot", async () => {
    const a = { ...answers(), "0x4a50fef1": "0x1234" };
    const read = await readChain(ANVIL, MOTION_WORD, fakeFetch(a));
    assert.deepEqual(read, { failure: "bad_answer" });
  });

  test("fetch throws", async () => {
    const a = { ...answers(), eth_chainId: new TypeError("Failed to fetch") };
    const read = await readChain(ANVIL, MOTION_WORD, fakeFetch(a));
    assert.deepEqual(read, { failure: "network" });
  });

  const f1: typeof fetch = async (): Promise<Response> => {
    return new Response(
      JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "x" } }),
    );
  };
  test("error answer", async () => {
    const read = await readChain(ANVIL, MOTION_WORD, f1);
    assert.deepEqual(read, { failure: "network" });
  });

  test("no block", async () => {
    const a = { ...answers(), eth_getBlockByNumber: null };
    const read = await readChain(ANVIL, MOTION_WORD, fakeFetch(a));
    assert.deepEqual(read, { failure: "bad_answer" });
  });

  const f2: typeof fetch = async (): Promise<Response> => {
    return new Response("", { status: 503 });
  };
  test("HTTP 503", async () => {
    const read = await readChain(ANVIL, MOTION_WORD, f2);
    assert.deepEqual(read, { failure: "network" });
  });
});

describe("readAnchorTx", () => {
  test("the fixture tx", async () => {
    assert.deepEqual(
      await readAnchorTx(ANVIL, env.anchored_tx, fakeFetch(answers())),
      answers()["eth_getTransactionReceipt"],
    );
  });

  test("sends 0x", async () => {
    const calls: Call[] = [];
    await readAnchorTx(ANVIL, env.anchored_tx, fakeFetch(answers(), calls));
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].params, ["0x" + env.anchored_tx]);
  });

  test("tx not found", async () => {
    const a = { ...answers(), eth_getTransactionReceipt: null };
    assert.equal(await readAnchorTx(ANVIL, env.anchored_tx, fakeFetch(a)), null);
  });

  test("fetch throws", async () => {
    const a = { ...answers(), eth_getTransactionReceipt: new TypeError("Failed to fetch") };
    assert.equal(await readAnchorTx(ANVIL, env.anchored_tx, fakeFetch(a)), null);
  });
});

const KEY1_SECRET = "59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const KEY1 = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8";

async function check(
  changeEnv: (e: any) => void = () => {},
  changeAnswers: (a: Record<string, any>) => void = () => {},
  calls: Call[] = [],
): Promise<Verdict> {
  const e = JSON.parse(FIXTURE);
  const a = answers();
  changeEnv(e);
  changeAnswers(a);
  return checkReceipt(JSON.stringify(e), fakeFetch(a, calls));
}

const flip = (s: string, i: number): string => {
  return s.slice(0, i) + (s[i] === "0" ? "1" : "0") + s.slice(i + 1);
};

describe("checkReceipt", () => {
  test("the fixture is counted", async () => {
    assert.deepEqual(await check(), {
      kind: "counted",
      summary: {
        motion_id: r.motion_id,
        unit_id: r.unit_id,
        choice: r.choice,
        weight: r.weight,
        tally_yes: r.tally_yes,
        tally_no: r.tally_no,
        outcome: r.outcome,
      },
      txUrl: null,
    });
  });

  test("malformed", async () => {
    assert.deepEqual(await checkReceipt("{", fakeFetch(answers())), {
      kind: "not_counted",
      failed: "file",
    });
  });

  test("version 2", async () => {
    assert.deepEqual(
      await check((e) => {
        e.receipt.signed_decision.preimage_version = 2;
      }),
      { kind: "unsupported_version" },
    );
  });

  test("ballot", async () => {
    const calls: Call[] = [];
    assert.deepEqual(
      await check(
        (e) => {
          e.receipt.salt = flip(e.receipt.salt, 0);
        },
        undefined,
        calls,
      ),
      { kind: "not_counted", failed: "ballot" },
    );
    assert.equal(calls.length, 0);
  });

  test("result offline", async () => {
    const calls: Call[] = [];
    assert.deepEqual(
      await check(
        (e) => {
          e.receipt.signed_decision.primitive = flip(e.receipt.signed_decision.primitive, 0);
        },
        undefined,
        calls,
      ),
      { kind: "not_counted", failed: "result" },
    );
    assert.equal(calls.length, 0);
  });

  test("contract outside the table", async () => {
    assert.deepEqual(
      await check((e) => {
        e.contract = "0x" + "11".repeat(20);
      }),
      { kind: "unknown_deployment" },
    );
  });

  test("prod build, chain 31337", async () => {
    const prev = process.env.NODE_ENV;
    try {
      Object.assign(process.env, { NODE_ENV: "production" });
      assert.deepEqual(await check(), { kind: "unknown_deployment" });
    } finally {
      if (prev === undefined) {
        Reflect.deleteProperty(process.env, "NODE_ENV");
      } else {
        Object.assign(process.env, { NODE_ENV: prev });
      }
    }
  });

  test("RPC on another chain", async () => {
    assert.deepEqual(
      await check(undefined, (a) => {
        a.eth_chainId = "0xa869";
      }),
      { kind: "unreachable" },
    );
  });

  test("0x result", async () => {
    assert.deepEqual(
      await check(undefined, (a) => {
        a["0x4a50fef1"] = "0x";
      }),
      { kind: "unreachable" },
    );
  });

  test("fetch throws", async () => {
    assert.deepEqual(
      await check(undefined, (a) => {
        a.eth_chainId = new TypeError("rpc");
      }),
      { kind: "unreachable" },
    );
  });

  test("writer is another address", async () => {
    assert.deepEqual(
      await check(undefined, (a) => {
        a["0x453a2abc"] = "0x" + "0".repeat(24) + KEY1.slice(2);
      }),
      { kind: "not_counted", failed: "result" },
    );
  });

  test("key 1 re-signs the digest, file writer = key 1", async () => {
    const hash = keccak_256(
      concatBytes(
        utf8ToBytes("\x19Ethereum Signed Message:\n32"),
        hexToBytes(r.signed_decision.primitive),
      ),
    );
    const sig = secp256k1.sign(hash, hexToBytes(KEY1_SECRET), {
      prehash: false,
      format: "recovered",
    });
    const signature = bytesToHex(sig.subarray(1)) + (27 + sig[0]).toString(16);
    assert.deepEqual(
      await check((e) => {
        e.receipt.signed_decision.signature = signature;
        e.writer = KEY1;
      }),
      { kind: "not_counted", failed: "result" },
    );
  });

  test("zero slot", async () => {
    assert.deepEqual(
      await check(undefined, (a) => {
        a["0x4a50fef1"] = "0x" + "0".repeat(64);
      }),
      { kind: "not_counted", failed: "chain" },
    );
  });

  test("other slot", async () => {
    assert.deepEqual(
      await check(undefined, (a) => {
        a["0x4a50fef1"] = "0x" + "ab".repeat(32);
      }),
      { kind: "not_counted", failed: "chain" },
    );
  });
});

const FUJI = "0x44b93c194eea884bf963f19298f5e7f939dcc1b9";
const LINK = "https://testnet.snowtrace.io/tx/0x" + env.anchored_tx;

function counted(txUrl: string | null): Verdict {
  return {
    kind: "counted",
    summary: {
      motion_id: r.motion_id,
      unit_id: r.unit_id,
      choice: r.choice,
      weight: r.weight,
      tally_yes: r.tally_yes,
      tally_no: r.tally_no,
      outcome: r.outcome,
    },
    txUrl: txUrl,
  };
}

async function checkFuji(
  changeTx: (tx: any) => void = () => {},
  changeAnswers: (a: Record<string, any>) => void = () => {},
): Promise<Verdict> {
  return await check(
    (e) => {
      e.chain_id = 43113;
      e.contract = FUJI;
    },
    (a) => {
      a.eth_chainId = "0xa869";
      const tx = a.eth_getTransactionReceipt;
      tx.to = FUJI;
      tx.logs[0].address = FUJI;
      changeTx(tx);
      changeAnswers(a);
    },
  );
}

describe("checkReceipt, the link", () => {
  test("linked", async () => {
    assert.deepEqual(await checkFuji(), counted(LINK));
  });

  test("a receipt of the Fuji rehearsal contract (#354)", async () => {
    const rehearsal = "0x1e456a8b089bd79966ba03afe3f8f50eb9e1e056";
    assert.deepEqual(
      await check(
        (e) => {
          e.chain_id = 43113;
          e.contract = rehearsal;
        },
        (a) => {
          a.eth_chainId = "0xa869";
          a.eth_getTransactionReceipt.to = rehearsal;
          a.eth_getTransactionReceipt.logs[0].address = rehearsal;
        },
      ),
      { kind: "unknown_deployment" },
    );
  });

  test("slot matches, tx null", async () => {
    assert.deepEqual(
      await checkFuji(undefined, (a) => (a.eth_getTransactionReceipt = null)),
      counted(null),
    );
  });

  test("tx failed", async () => {
    assert.deepEqual(
      await checkFuji((tx) => {
        tx.status = "0x0";
      }),
      counted(null),
    );
  });

  test("tx to another contract", async () => {
    assert.deepEqual(
      await checkFuji((tx) => {
        tx.to = "0x" + "22".repeat(20);
      }),
      counted(null),
    );
  });

  test("log of another motion", async () => {
    assert.deepEqual(
      await checkFuji((tx) => {
        tx.logs[0].topics[1] = flip(tx.logs[0].topics[1], 2);
      }),
      counted(null),
    );
  });

  test("log of another digest", async () => {
    assert.deepEqual(
      await checkFuji((tx) => {
        tx.logs[0].data = flip(tx.logs[0].data, 66);
      }),
      counted(null),
    );
  });

  test("tx above the pinned block", async () => {
    assert.deepEqual(
      await checkFuji((tx) => {
        tx.blockNumber = "0x6";
      }),
      counted(null),
    );
  });

  test("tx to null", async () => {
    assert.deepEqual(
      await checkFuji((tx) => {
        tx.to = null;
      }),
      counted(null),
    );
  });

  test("two logs of the contract", async () => {
    assert.deepEqual(
      await checkFuji((tx) => {
        tx.logs.push({ ...tx.logs[0] });
      }),
      counted(null),
    );
  });

  test("log of another event", async () => {
    assert.deepEqual(
      await checkFuji((tx) => {
        tx.logs[0].topics[0] = flip(COMMITTED, 2);
      }),
      counted(null),
    );
  });

  test("a log of another contract beside it", async () => {
    assert.deepEqual(
      await checkFuji((tx) => {
        tx.logs.push({ ...tx.logs[0], address: "0x" + "33".repeat(20) });
      }),
      counted(LINK),
    );
  });

  test("slot set only at latest", async () => {
    assert.deepEqual(
      await checkFuji(undefined, (a) => {
        a.eth_getBlockByNumber = (params: unknown[]) =>
          params[0] === "finalized" ? { number: "0x4" } : { number: "0x5" };
        a["0x4a50fef1"] = (params: unknown[]) =>
          params[1] === "0x4" ? "0x" + "0".repeat(64) : "0x" + r.signed_decision.primitive;
      }),
      { kind: "not_counted", failed: "chain" },
    );
  });
});

test("the download and the file give one verdict", async () => {
  const expected = await checkReceipt(FIXTURE, fakeFetch(answers()));
  assert.equal(expected.kind, "counted");
  const actual = await checkReceipt(receiptText(JSON.parse(FIXTURE)), fakeFetch(answers()));
  assert.deepEqual(actual, expected);
});
