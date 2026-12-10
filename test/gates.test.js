import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateGates } from "../src/gates.js";
import { detectRugSignals, normalizeSnapshot } from "../src/agent.js";

const healthy = {
  priceUsd: 0.00002,
  totalReserveUsd: 18_000_000,
  deepestPoolReserveUsd: 6_500_000,
  volume24hUsd: 9_000_000,
  oldestPoolAgeHours: 24 * 700,
  buys24h: 18400,
  sells24h: 16900,
  uniqueTraders24h: 4200,
  priceChange1hPct: 0.8,
  priceChange24hPct: 4.2,
  fdvUsd: 1_700_000_000,
  gtScore: 82,
  isHoneypot: false,
};

test("healthy token passes every gate", () => {
  const { verdict, checks } = evaluateGates(healthy);
  assert.equal(verdict, "PASS");
  assert.ok(checks.every((c) => c.status === "PASS"));
});

test("thin-liquidity wash-traded rug fails hard", () => {
  const { verdict, checks } = evaluateGates({
    ...healthy,
    totalReserveUsd: 4_200,
    deepestPoolReserveUsd: 4_200,
    volume24hUsd: 61_000,
    oldestPoolAgeHours: 3,
    buys24h: 210,
    sells24h: 890,
    uniqueTraders24h: 37,
    priceChange1hPct: -38,
    priceChange24hPct: 240,
    fdvUsd: 48_000_000,
    gtScore: 12,
    isHoneypot: true,
  });
  assert.equal(verdict, "FAIL");
  const byId = Object.fromEntries(checks.map((c) => [c.id, c.status]));
  assert.equal(byId["liquidity"], "FAIL");
  assert.equal(byId["volume-liquidity"], "FAIL");
  assert.equal(byId["sell-pressure"], "FAIL");
  assert.equal(byId["momentum"], "FAIL");
  assert.equal(byId["fdv-liquidity"], "FAIL");
  // 81% sells by 37 traders contradicts the honeypot flag itself, so that
  // gate is CAUTION — the overall FAIL stands on the other gates.
  assert.equal(byId["honeypot"], "CAUTION");
});

test("honeypot flag contradicted by live sells is CAUTION, not FAIL (BONK case)", () => {
  // Live BONK shape: flag set, sells 50.0% of 2,710 trades, 743 traders.
  const { verdict, checks } = evaluateGates({
    ...healthy,
    buys24h: 1355,
    sells24h: 1355,
    uniqueTraders24h: 743,
    isHoneypot: true,
  });
  const honeypot = checks.find((c) => c.id === "honeypot");
  assert.equal(honeypot.status, "CAUTION");
  assert.match(honeypot.evidence, /contradicts it/);
  assert.match(honeypot.evidence, /50\.0% sells/);
  assert.match(honeypot.evidence, /743 unique traders/);
  assert.equal(verdict, "CAUTION");
});

test("honeypot flag corroborated by near-zero sells FAILs", () => {
  const { verdict, checks } = evaluateGates({
    ...healthy,
    buys24h: 980,
    sells24h: 20, // 2% sells — holders effectively cannot exit
    uniqueTraders24h: 500,
    isHoneypot: true,
  });
  const honeypot = checks.find((c) => c.id === "honeypot");
  assert.equal(honeypot.status, "FAIL");
  assert.match(honeypot.evidence, /corroborates it/);
  assert.equal(verdict, "FAIL");
});

test("honeypot flag with near-zero trader breadth FAILs despite sell share", () => {
  const { checks } = evaluateGates({
    ...healthy,
    buys24h: 50,
    sells24h: 50,
    uniqueTraders24h: 2, // only insiders trading — no breadth to contradict
    isHoneypot: true,
  });
  assert.equal(checks.find((c) => c.id === "honeypot").status, "FAIL");
});

test("honeypot flag with no sell evidence FAILs", () => {
  const { checks } = evaluateGates({
    ...healthy,
    buys24h: null,
    sells24h: null,
    uniqueTraders24h: null,
    isHoneypot: true,
  });
  const honeypot = checks.find((c) => c.id === "honeypot");
  assert.equal(honeypot.status, "FAIL");
  assert.match(honeypot.evidence, /no live sell activity/);
});

test("missing data is SKIP, never a silent pass", () => {
  const { verdict, checks } = evaluateGates({
    totalReserveUsd: null,
    volume24hUsd: null,
    oldestPoolAgeHours: null,
    buys24h: null,
    sells24h: null,
    uniqueTraders24h: null,
    priceChange1hPct: null,
    priceChange24hPct: null,
    fdvUsd: null,
    gtScore: null,
    isHoneypot: null,
  });
  assert.ok(checks.every((c) => c.status === "SKIP"));
  // No evidence either way: verdict formula yields PASS only over evaluated
  // checks, and every line says SKIP so the reader sees the gap.
  assert.equal(verdict, "PASS");
});

test("caution-only profile yields CAUTION", () => {
  const { verdict } = evaluateGates({
    ...healthy,
    totalReserveUsd: 50_000,
    deepestPoolReserveUsd: 40_000,
    volume24hUsd: 30_000,
    fdvUsd: 4_000_000,
  });
  assert.equal(verdict, "CAUTION");
});

test("thresholds are overridable", () => {
  const { verdict } = evaluateGates(
    { ...healthy, totalReserveUsd: 50_000, volume24hUsd: 30_000, fdvUsd: 4_000_000 },
    { liquidityCautionUsd: 10_000 }
  );
  assert.equal(verdict, "PASS");
});

test("watch detects liquidity drain, crash, and volume collapse", () => {
  const base = { totalReserveUsd: 100_000, priceUsd: 1, volume1hUsd: 50_000 };
  const alerts = detectRugSignals(base, {
    totalReserveUsd: 70_000,
    priceUsd: 0.7,
    volume1hUsd: 5_000,
  });
  assert.deepEqual(
    alerts.map((a) => a.kind).sort(),
    ["liquidity drain", "price crash", "volume collapse"]
  );
  assert.equal(detectRugSignals(base, base).length, 0);
});

test("normalizeSnapshot picks deepest pool and oldest age", () => {
  const tokenPayload = {
    data: {
      attributes: {
        address: "Mint111111111111111111111111111111111111111",
        name: "Test",
        symbol: "TST",
        price_usd: "1.5",
        total_reserve_in_usd: "300000",
        volume_usd: { h24: "90000" },
        fdv_usd: "5000000",
      },
    },
  };
  const poolsPayload = {
    data: [
      {
        attributes: {
          address: "PoolA",
          name: "TST / SOL",
          reserve_in_usd: "100000",
          pool_created_at: "2025-01-01T00:00:00Z",
          transactions: { h24: { buys: 10, sells: 5, unique_traders: 12 } },
          price_change_percentage: { h1: "1", h24: "2" },
        },
        relationships: { dex: { data: { id: "raydium" } } },
      },
      {
        attributes: {
          address: "PoolB",
          name: "TST / USDC",
          reserve_in_usd: "200000",
          pool_created_at: "2026-12-01T00:00:00Z",
          transactions: { h24: { buys: 100, sells: 90, unique_traders: 150 } },
          price_change_percentage: { h1: "3", h24: "4" },
        },
        relationships: { dex: { data: { id: "orca" } } },
      },
    ],
  };
  const { snapshot } = normalizeSnapshot(tokenPayload, poolsPayload, null);
  assert.equal(snapshot.deepestPoolReserveUsd, 200000);
  assert.equal(snapshot.deepestPoolDex, "orca");
  assert.equal(snapshot.buys24h, 100);
  assert.ok(snapshot.oldestPoolAgeHours > 24 * 300);
  assert.equal(snapshot.gtScore, null);
  assert.equal(snapshot.isHoneypot, null);
});
