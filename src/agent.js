// SafuGate agent: fetch -> normalize -> gate -> explain.
// The reasoning trace records every API call so a judge (or user) can see
// exactly which CoinGecko responses a verdict rests on.

import { CoinGeckoClient } from "./coingecko.js";
import { SolanaClient } from "./solana.js";
import { evaluateGates } from "./gates.js";
import { narrate } from "./narrate.js";

const num = (v) => {
  if (v == null) return null;
  const n = typeof v === "number" ? v : parseFloat(v);
  return Number.isFinite(n) ? n : null;
};

export function normalizeSnapshot(tokenPayload, poolsPayload, infoPayload) {
  const t = tokenPayload?.data?.attributes || {};
  const pools = (poolsPayload?.data || []).map((p) => ({
    address: p.attributes?.address,
    name: p.attributes?.name,
    dex: p.relationships?.dex?.data?.id || null,
    reserveUsd: num(p.attributes?.reserve_in_usd),
    createdAt: p.attributes?.pool_created_at || null,
    volume24hUsd: num(p.attributes?.volume_usd?.h24),
    volume1hUsd: num(p.attributes?.volume_usd?.h1),
    priceChange1hPct: num(p.attributes?.price_change_percentage?.h1),
    priceChange24hPct: num(p.attributes?.price_change_percentage?.h24),
    buys24h: p.attributes?.transactions?.h24?.buys ?? null,
    sells24h: p.attributes?.transactions?.h24?.sells ?? null,
    uniqueTraders24h: p.attributes?.transactions?.h24?.unique_traders ?? null,
  }));
  const withReserve = pools.filter((p) => p.reserveUsd != null);
  const deepest = withReserve.length
    ? withReserve.reduce((a, b) => (b.reserveUsd > a.reserveUsd ? b : a))
    : null;
  const ages = pools
    .map((p) => (p.createdAt ? (Date.now() - Date.parse(p.createdAt)) / 3.6e6 : null))
    .filter((a) => a != null && Number.isFinite(a));

  const info = infoPayload?.data?.attributes || null;
  // GT score / honeypot live in token-info attributes when the plan
  // exposes them; field names have shifted across API versions, so probe
  // the known spellings and treat absence as unavailable, never as safe.
  const gtScore = num(info?.gt_score ?? info?.gtScore ?? info?.score);
  const honeypotRaw =
    info?.is_honeypot ?? info?.honeypot ?? info?.security?.is_honeypot ?? null;

  return {
    token: {
      address: t.address,
      name: t.name || "Unknown token",
      symbol: t.symbol || "?",
      decimals: t.decimals ?? null,
      coingeckoCoinId: t.coingecko_coin_id || null,
    },
    snapshot: {
      priceUsd: num(t.price_usd),
      totalReserveUsd: num(t.total_reserve_in_usd),
      volume24hUsd: num(t.volume_usd?.h24) ?? deepest?.volume24hUsd ?? null,
      fdvUsd: num(t.fdv_usd),
      marketCapUsd: num(t.market_cap_usd),
      deepestPoolName: deepest?.name || null,
      deepestPoolDex: deepest?.dex || null,
      deepestPoolAddress: deepest?.address || null,
      deepestPoolReserveUsd: deepest?.reserveUsd ?? null,
      oldestPoolAgeHours: ages.length ? Math.max(...ages) : null,
      deepestPoolAgeHours:
        deepest?.createdAt != null
          ? (Date.now() - Date.parse(deepest.createdAt)) / 3.6e6
          : null,
      buys24h: deepest?.buys24h ?? null,
      sells24h: deepest?.sells24h ?? null,
      uniqueTraders24h: deepest?.uniqueTraders24h ?? null,
      priceChange1hPct: deepest?.priceChange1hPct ?? null,
      priceChange24hPct: deepest?.priceChange24hPct ?? null,
      gtScore,
      isHoneypot: honeypotRaw == null ? null : Boolean(honeypotRaw),
      poolCount: pools.length,
    },
  };
}

function reasoningLine(verdict, checks) {
  const fails = checks.filter((c) => c.status === "FAIL");
  const cautions = checks.filter((c) => c.status === "CAUTION");
  const skips = checks.filter((c) => c.status === "SKIP");
  if (verdict === "FAIL") {
    return `Gate FAILED on ${fails.map((c) => c.label.toLowerCase()).join(", ")}. ` +
      `Treat this mint as unsafe until those numbers change.`;
  }
  if (verdict === "CAUTION") {
    return `No hard failures, but ${cautions.length} caution(s): ` +
      `${cautions.map((c) => c.label.toLowerCase()).join(", ")}. Size accordingly and re-check before acting.`;
  }
  return `All evaluated gates passed${skips.length ? ` (${skips.length} check(s) unavailable on this data)` : ""}. ` +
    `That means "no red flags in CoinGecko onchain data", not "safe" — contract-level risks are out of scope.`;
}

export async function checkToken(mint, { fixtures = false, trace = [], thresholds } = {}) {
  const cg = new CoinGeckoClient({ fixtures, trace });
  const [tokenPayload, poolsPayload, infoPayload] = await Promise.all([
    cg.token(mint),
    cg.tokenPools(mint),
    cg.tokenInfo(mint),
  ]);
  const { token, snapshot } = normalizeSnapshot(tokenPayload, poolsPayload, infoPayload);
  const { verdict, checks } = evaluateGates(snapshot, thresholds);
  const report = {
    token,
    snapshot,
    verdict,
    checks,
    reasoning: reasoningLine(verdict, checks),
    trace,
  };
  report.narration = await narrate(report);
  if (report.narration) report.reasoning = report.narration;
  return report;
}

export async function auditWallet(address, { fixtures = false, trace = [], maxAudit = 10 } = {}) {
  const cg = new CoinGeckoClient({ fixtures, trace });
  const sol = new SolanaClient({ fixtures, trace });
  const [solBalance, holdingsRaw] = await Promise.all([
    sol.solBalance(address),
    sol.tokenHoldings(address),
  ]);

  // Price everything in batches of 30 via CoinGecko's simple price endpoint.
  const prices = {};
  for (let i = 0; i < holdingsRaw.length; i += 30) {
    const batch = holdingsRaw.slice(i, i + 30).map((h) => h.mint);
    const payload = await cg.tokenPrices(batch);
    const map = payload?.data?.attributes?.token_prices || {};
    Object.assign(prices, map);
  }

  const holdings = holdingsRaw
    .map((h) => {
      const price = num(prices[h.mint]);
      return { ...h, priceUsd: price, valueUsd: price == null ? null : price * h.uiAmount };
    })
    .sort((a, b) => (b.valueUsd ?? -1) - (a.valueUsd ?? -1));

  // Audit the largest positions; dust and unpriced tail are listed, not gated.
  let audited = 0;
  for (const h of holdings) {
    if (audited >= maxAudit || (h.valueUsd != null && h.valueUsd < 1)) {
      h.verdict = null;
      h.note = h.valueUsd != null && h.valueUsd < 1 ? "dust (<$1), not gated" : "beyond audit cap";
      continue;
    }
    try {
      const r = await checkToken(h.mint, { fixtures, trace });
      h.verdict = r.verdict;
      h.name = r.token.name;
      h.symbol = r.token.symbol;
      h.failingChecks = r.checks
        .filter((c) => c.status === "FAIL" || c.status === "CAUTION")
        .map((c) => `${c.label} (${c.status})`);
      audited++;
    } catch (err) {
      h.verdict = null;
      h.note = `not gated: ${err.message}`;
    }
  }

  const pricedValueUsd = holdings.reduce((sum, h) => sum + (h.valueUsd ?? 0), 0);
  const atRiskValue = holdings
    .filter((h) => h.verdict === "CAUTION" || h.verdict === "FAIL")
    .reduce((sum, h) => sum + (h.valueUsd ?? 0), 0);
  return {
    address,
    solBalance,
    holdings,
    pricedValueUsd,
    summary: {
      pass: holdings.filter((h) => h.verdict === "PASS").length,
      caution: holdings.filter((h) => h.verdict === "CAUTION").length,
      fail: holdings.filter((h) => h.verdict === "FAIL").length,
      skipped: holdings.filter((h) => h.verdict == null).length,
      valueAtRiskPct: pricedValueUsd > 0 ? (atRiskValue / pricedValueUsd) * 100 : null,
    },
    trace,
  };
}

// Watch: poll snapshots and alert on rug signals versus the window baseline.
// `readSnapshot` is injectable so demo mode can replay a fixture sequence
// through the exact same alert logic.
export function detectRugSignals(baseline, current, {
  liquidityDropPct = 20,
  priceDropPct = 25,
  volumeCollapsePct = 80,
} = {}) {
  const alerts = [];
  const drop = (a, b) => (a > 0 && b != null ? ((a - b) / a) * 100 : null);

  const liqDrop = drop(baseline.totalReserveUsd, current.totalReserveUsd);
  if (liqDrop != null && liqDrop >= liquidityDropPct) {
    alerts.push({
      kind: "liquidity drain",
      detail: `total reserve down ${liqDrop.toFixed(1)}% from watch baseline`,
      before: baseline.totalReserveUsd,
      now: current.totalReserveUsd,
    });
  }
  const priceDrop = drop(baseline.priceUsd, current.priceUsd);
  if (priceDrop != null && priceDrop >= priceDropPct) {
    alerts.push({
      kind: "price crash",
      detail: `price down ${priceDrop.toFixed(1)}% from watch baseline`,
      before: baseline.priceUsd,
      now: current.priceUsd,
    });
  }
  const volDrop = drop(baseline.volume1hUsd, current.volume1hUsd);
  if (volDrop != null && volDrop >= volumeCollapsePct && baseline.volume1hUsd > 1000) {
    alerts.push({
      kind: "volume collapse",
      detail: `1h volume down ${volDrop.toFixed(1)}% from watch baseline`,
      before: baseline.volume1hUsd,
      now: current.volume1hUsd,
    });
  }
  return alerts;
}

export async function watchTokens(mints, {
  fixtures = false,
  trace = [],
  intervalSec = 60,
  rounds = Infinity,
  onEvent = () => {},
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
} = {}) {
  const cg = new CoinGeckoClient({ fixtures, trace });
  const baselines = new Map();
  for (let round = 0; round < rounds; round++) {
    for (const mint of mints) {
      const [tokenPayload, poolsPayload] = await Promise.all([
        cg.token(mint),
        cg.tokenPools(mint),
      ]);
      const { token, snapshot } = normalizeSnapshot(tokenPayload, poolsPayload, null);
      snapshot.volume1hUsd =
        poolsPayload?.data?.[0]?.attributes?.volume_usd?.h1 != null
          ? num(poolsPayload.data[0].attributes.volume_usd.h1)
          : null;
      if (!baselines.has(mint)) {
        baselines.set(mint, snapshot);
        onEvent({ type: "baseline", mint, token, snapshot, round });
      } else {
        const alerts = detectRugSignals(baselines.get(mint), snapshot);
        onEvent({ type: "tick", mint, token, snapshot, round, alerts });
        // Re-baseline after an alert so the next drain is measured fresh.
        if (alerts.length) baselines.set(mint, snapshot);
      }
    }
    if (round < rounds - 1) await sleep(intervalSec * 1000);
  }
}
