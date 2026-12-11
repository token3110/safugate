// CoinGecko onchain API client.
//
// Live mode: pro-api.coingecko.com (Analyst/Lite/Pro plans, header
// x-cg-pro-api-key) or api.coingecko.com (free Demo key, header
// x-cg-demo-api-key), selected by CG_API_MODE. The key comes from
// COINGECKO_API_KEY and is never logged.
//
// Fixture mode: reads bundled CoinGecko-shaped JSON from fixtures/ so the
// full pipeline runs with no key (demo + tests).
//
// Every call is recorded in `trace` so the agent can show its work.

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = join(HERE, "..", "fixtures");

export class ApiError extends Error {
  constructor(message, { status = null, path = null } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.path = path;
  }
}

export class MissingKeyError extends Error {
  constructor() {
    super(
      "COINGECKO_API_KEY is not set. Copy .env.example to .env and add your " +
        "CoinGecko API key, or run `npm run demo` to see SafuGate work on " +
        "bundled fixture data with no key."
    );
    this.name = "MissingKeyError";
  }
}

export class CoinGeckoClient {
  constructor({ fixtures = false, trace = [] } = {}) {
    this.fixtures = fixtures;
    this.trace = trace;
    this.mode = (process.env.CG_API_MODE || "pro").toLowerCase();
    this.apiKey = process.env.COINGECKO_API_KEY || "";
    this.base =
      this.mode === "demo"
        ? "https://api.coingecko.com/api/v3"
        : "https://pro-api.coingecko.com/api/v3";
    this.headerName =
      this.mode === "demo" ? "x-cg-demo-api-key" : "x-cg-pro-api-key";
    this.network = "solana";
  }

  requireKey() {
    if (!this.fixtures && !this.apiKey) throw new MissingKeyError();
  }

  // Fixture lookup: fixtures/index.json maps "METHOD path-pattern" to files.
  // Patterns use {mint} / {pool} placeholders matched against the last path
  // segment, so demo mints resolve to their canned responses.
  fixtureFor(path) {
    const indexPath = join(FIXTURES_DIR, "index.json");
    if (!existsSync(indexPath)) {
      throw new ApiError("fixtures/index.json is missing", { path });
    }
    const index = JSON.parse(readFileSync(indexPath, "utf8"));
    for (const [pattern, file] of Object.entries(index)) {
      const rx = new RegExp(
        "^" +
          pattern
            .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
            .replace(/\\\{mint\\\}/g, "([1-9A-HJ-NP-Za-km-z]{32,44})")
            .replace(/\\\{pool\\\}/g, "([1-9A-HJ-NP-Za-km-z]{32,44})")
            .replace(/\\\{mints\\\}/g, "([1-9A-HJ-NP-Za-km-z,]{32,})") +
          "$"
      );
      const m = path.match(rx);
      if (m) {
        const entry = typeof file === "string" ? { default: file } : file;
        const chosen = entry[m[1]] || entry.default;
        if (!chosen) continue;
        return JSON.parse(readFileSync(join(FIXTURES_DIR, chosen), "utf8"));
      }
    }
    throw new ApiError(`no fixture recorded for ${path}`, { path });
  }

  async get(path, { optional = false } = {}) {
    const started = Date.now();
    if (this.fixtures) {
      try {
        const data = this.fixtureFor(path);
        this.trace.push({ path, status: 200, ms: Date.now() - started, source: "fixture" });
        return data;
      } catch (err) {
        this.trace.push({ path, status: 404, ms: Date.now() - started, source: "fixture" });
        if (optional) return null;
        throw err;
      }
    }

    this.requireKey();
    let res;
    try {
      res = await fetch(this.base + path, {
        headers: { accept: "application/json", [this.headerName]: this.apiKey },
      });
    } catch (err) {
      this.trace.push({ path, status: 0, ms: Date.now() - started, source: "live" });
      if (optional) return null;
      throw new ApiError(`network error calling CoinGecko: ${err.message}`, { path });
    }
    this.trace.push({ path, status: res.status, ms: Date.now() - started, source: "live" });

    if (res.status === 404) {
      if (optional) return null;
      throw new ApiError(
        "CoinGecko has no onchain data for that address (unknown mint, or no DEX pools yet).",
        { status: 404, path }
      );
    }
    if (res.status === 401 || res.status === 403) {
      if (optional) return null;
      throw new ApiError(
        `CoinGecko rejected the API key (HTTP ${res.status}). Check COINGECKO_API_KEY ` +
          `and CG_API_MODE (pro keys use pro-api, demo keys use the demo host).`,
        { status: res.status, path }
      );
    }
    if (res.status === 429) {
      if (optional) return null;
      throw new ApiError(
        "CoinGecko rate limit hit (HTTP 429). Wait a minute and retry, or raise watch --interval.",
        { status: 429, path }
      );
    }
    if (!res.ok) {
      if (optional) return null;
      throw new ApiError(`CoinGecko API error HTTP ${res.status} on ${path}`, {
        status: res.status,
        path,
      });
    }
    return res.json();
  }

  // --- Onchain endpoints (network id "solana") ---

  token(mint) {
    return this.get(`/onchain/networks/${this.network}/tokens/${mint}`);
  }

  tokenPools(mint) {
    return this.get(`/onchain/networks/${this.network}/tokens/${mint}/pools`);
  }

  // Token metadata incl. GT score / security flags where the plan exposes
  // it. Feature-detected: returns null when unavailable.
  tokenInfo(mint) {
    return this.get(`/onchain/networks/${this.network}/tokens/${mint}/info`, {
      optional: true,
    });
  }

  // Recent trades for a pool — used for trader-concentration signals where
  // available. Feature-detected.
  poolTrades(poolAddress) {
    return this.get(
      `/onchain/networks/${this.network}/pools/${poolAddress}/trades`,
      { optional: true }
    );
  }

  // Batch USD prices for up to 30 mints in one call.
  tokenPrices(mints) {
    const list = mints.slice(0, 30).join(",");
    return this.get(
      `/onchain/simple/networks/${this.network}/token_price/${list}`,
      { optional: true }
    );
  }
}
