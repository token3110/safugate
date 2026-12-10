// Solana onchain reads via public JSON-RPC (no key needed).
// Used by the wallet audit to enumerate a wallet's SPL holdings; pricing
// and safety data still come from the CoinGecko API.

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = join(HERE, "..", "fixtures");

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

export class SolanaClient {
  constructor({ fixtures = false, trace = [] } = {}) {
    this.fixtures = fixtures;
    this.trace = trace;
    this.rpcUrl =
      process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
  }

  async rpc(method, params) {
    const started = Date.now();
    if (this.fixtures) {
      // getTokenAccountsByOwner is called once per token program; the
      // fixture holds the full set, so later calls return empty.
      this._fixtureCalls = this._fixtureCalls || {};
      this._fixtureCalls[method] = (this._fixtureCalls[method] || 0) + 1;
      if (method === "getTokenAccountsByOwner" && this._fixtureCalls[method] > 1) {
        this.trace.push({ path: `solana-rpc ${method}`, status: 200, ms: Date.now() - started, source: "fixture" });
        return { value: [] };
      }
      const file = join(FIXTURES_DIR, `rpc-${method}.json`);
      if (!existsSync(file)) throw new Error(`no fixture for RPC ${method}`);
      const data = JSON.parse(readFileSync(file, "utf8"));
      this.trace.push({ path: `solana-rpc ${method}`, status: 200, ms: Date.now() - started, source: "fixture" });
      return data.result;
    }
    const res = await fetch(this.rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    this.trace.push({ path: `solana-rpc ${method}`, status: res.status, ms: Date.now() - started, source: "live" });
    if (!res.ok) throw new Error(`Solana RPC HTTP ${res.status} on ${method}`);
    const data = await res.json();
    if (data.error) throw new Error(`Solana RPC error: ${data.error.message}`);
    return data.result;
  }

  async solBalance(address) {
    const r = await this.rpc("getBalance", [address]);
    return r.value / 1e9;
  }

  // All SPL token holdings (classic + Token-2022), zero balances dropped.
  async tokenHoldings(address) {
    const holdings = [];
    for (const programId of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
      const r = await this.rpc("getTokenAccountsByOwner", [
        address,
        { programId },
        { encoding: "jsonParsed" },
      ]);
      for (const acct of r.value || []) {
        const info = acct.account?.data?.parsed?.info;
        if (!info) continue;
        const uiAmount = info.tokenAmount?.uiAmount ?? 0;
        if (!uiAmount || uiAmount <= 0) continue;
        holdings.push({
          mint: info.mint,
          uiAmount,
          decimals: info.tokenAmount?.decimals ?? null,
          program: programId === TOKEN_PROGRAM ? "spl" : "token-2022",
        });
      }
    }
    return holdings;
  }
}

export function isSolanaAddress(s) {
  return typeof s === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);
}
