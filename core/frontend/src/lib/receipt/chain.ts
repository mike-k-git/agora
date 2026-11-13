import { z } from "zod";

export type Deployment = {
  chainId: number;
  contract: string;
  rpcUrl: string;
  blockTag: "finalized" | "latest";
  txUrl: ((hash: string) => string) | null;
};

const DEPLOYMENTS: readonly Deployment[] = [
  {
    chainId: 31337,
    contract: "0x5fbdb2315678afecb367f032d93f642f64180aa3",
    rpcUrl: "http://localhost:8545",
    blockTag: "latest",
    txUrl: null,
  },
  {
    chainId: 43113,
    contract: "0x44b93c194eea884bf963f19298f5e7f939dcc1b9",
    rpcUrl: "https://api.avax-test.network/ext/bc/C/rpc",
    blockTag: "finalized",
    txUrl: (hash) => "https://testnet.snowtrace.io/tx/" + hash,
  },
  {
    chainId: 43113,
    contract: "0x1e456a8b089bd79966ba03afe3f8f50eb9e1e056",
    rpcUrl: "https://api.avax-test.network/ext/bc/C/rpc",
    blockTag: "finalized",
    txUrl: (hash) => "https://testnet.snowtrace.io/tx/" + hash,
  },
];

export function findDeployment(chainId: number, contract: string): Deployment | null {
  for (const d of DEPLOYMENTS) {
    if (d.chainId === 31337 && process.env.NODE_ENV === "production") continue;
    if (d.chainId === chainId && d.contract === contract.toLowerCase()) return d;
  }
  return null;
}

export type ChainRead = { writer: string; slot: string; blockNumber: bigint };
export type RpcFailure = { failure: "network" | "wrong_chain" | "no_contract" | "bad_answer" };

const QUANTITY = /^0x[0-9a-f]+$/u;
const WRITER_WORD = /^0x0{24}[0-9a-f]{40}$/u;
const WORD = /^0x[0-9a-f]{64}$/u;
const BLOCK = z.object({ number: z.string().regex(QUANTITY) });

async function rpc(
  d: Deployment,
  method: string,
  params: unknown[],
  fetchFn: typeof fetch,
): Promise<unknown> {
  const res = await fetchFn(d.rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(10_000),
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
  });
  if (!res.ok) throw new Error("rpc");
  const body = z.object({ result: z.unknown() }).safeParse(await res.json());
  if (!body.success) throw new Error("rpc");
  return body.data.result;
}

const lower = (x: unknown): string => {
  if (typeof x === "string") return x.toLowerCase();
  return "";
};

export async function readChain(
  d: Deployment,
  motionWord: string,
  fetchFn: typeof fetch,
): Promise<ChainRead | RpcFailure> {
  try {
    if (Number(await rpc(d, "eth_chainId", [], fetchFn)) !== d.chainId)
      return { failure: "wrong_chain" };
    const block = await rpc(d, "eth_getBlockByNumber", [d.blockTag, false], fetchFn);
    const parsed = BLOCK.safeParse(block);
    if (!parsed.success) return { failure: "bad_answer" };
    const number = parsed.data.number;
    const writerWord = lower(
      await rpc(d, "eth_call", [{ to: d.contract, data: "0x453a2abc" }, number], fetchFn),
    );
    if (!WRITER_WORD.test(writerWord)) return { failure: "bad_answer" };
    const slot = lower(
      await rpc(
        d,
        "eth_call",
        [{ to: d.contract, data: "0x4a50fef1" + motionWord + "0".repeat(63) + "1" }, number],
        fetchFn,
      ),
    );
    if (slot === "0x") return { failure: "no_contract" };
    if (!WORD.test(slot)) return { failure: "bad_answer" };
    return {
      writer: "0x" + writerWord.slice(-40),
      slot: slot.slice(2),
      blockNumber: BigInt(number),
    };
  } catch {
    return { failure: "network" };
  }
}

const anchorTxSchema = z.object({
  status: z.string(),
  to: z.string().nullable(),
  blockNumber: z.string().regex(QUANTITY),
  logs: z.array(z.object({ address: z.string(), topics: z.array(z.string()), data: z.string() })),
});
export type AnchorTx = z.infer<typeof anchorTxSchema>;

export async function readAnchorTx(
  d: Deployment,
  txHash: string,
  fetchFn: typeof fetch,
): Promise<AnchorTx | null> {
  try {
    const parsed = anchorTxSchema.safeParse(
      await rpc(d, "eth_getTransactionReceipt", ["0x" + txHash], fetchFn),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
