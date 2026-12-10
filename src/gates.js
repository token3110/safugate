// Safety gates: pure, deterministic, threshold-explicit.
//
// Input is a normalized snapshot of CoinGecko onchain data (see agent.js
// for normalization). Every check reports the exact numbers it used and the
// threshold it compared against, so a verdict can always be traced back to
// an API response. A check whose input data is unavailable is SKIP — it
// never silently passes.

export const DEFAULT_THRESHOLDS = {
  // Total DEX reserve across pools, USD.
  liquidityFailUsd: 10_000,
  liquidityCautionUsd: 100_000,
  // 24h volume / total reserve. Too high = churn/wash-trading signature;
  // too low = dead market you cannot exit.
  volLiqFailHigh: 5,
  volLiqCautionHigh: 2,
  volLiqFailLow: 0.01,
  volLiqCautionLow: 0.05,
  // Oldest pool age, hours. Brand-new pools are where rugs live.
  poolAgeFailHours: 1,
  poolAgeCautionHours: 24,
  // Sell share of 24h trades in the deepest pool.
  sellShareCaution: 0.65,
  sellShareFail: 0.8,
  // Unique 24h traders in the deepest pool.
  uniqueTradersCaution: 20,
  // Momentum sanity, percent.
  crash1hFailPct: -30,
  crash24hFailPct: -50,
  parabolic24hCautionPct: 100,
  // FDV / total reserve: paper valuation vs exit liquidity.
  fdvLiqCaution: 100,
  fdvLiqFail: 1000,
  // CoinGecko GT score (0-100) when the plan exposes token info.
  gtScoreCaution: 30,
  // Honeypot flag corroboration: the third-party flag alone is not proof —
  // live BONK data carries it while sells are ~50% of 2,710 trades. The flag
  // only hard-FAILs when live trading agrees (almost nobody can/does sell);
  // healthy sell share + trader breadth contradict it down to CAUTION.
  honeypotCorroborationSellShare: 0.05, // sells under 5% of trades agrees
  honeypotMinTrades: 20, // below this, sell share is not meaningful evidence
  // Trader breadth at/above the trader-breadth comfort line counts as healthy
  // contradiction evidence (reuses uniqueTradersCaution).
};

const usd = (n) =>
  n == null || !Number.isFinite(n)
    ? "n/a"
    : "$" + n.toLocaleString("en-US", { maximumFractionDigits: n < 1 ? 4 : 0 });
const pct = (n) => (n == null || !Number.isFinite(n) ? "n/a" : `${n.toFixed(1)}%`);
const ratio = (n) => (n == null || !Number.isFinite(n) ? "n/a" : n.toFixed(2));

function check(id, label, status, evidence) {
  return { id, label, status, evidence };
}

// snapshot: {
//   totalReserveUsd, deepestPoolReserveUsd, volume24hUsd,
//   oldestPoolAgeHours, deepestPoolAgeHours,
//   buys24h, sells24h, uniqueTraders24h,
//   priceChange1hPct, priceChange24hPct,
//   fdvUsd, gtScore, isHoneypot (true/false/null)
// }
export function evaluateGates(snapshot, thresholds = DEFAULT_THRESHOLDS) {
  const t = { ...DEFAULT_THRESHOLDS, ...thresholds };
  const s = snapshot;
  const checks = [];

  // 1. Liquidity depth ------------------------------------------------------
  if (s.totalReserveUsd == null) {
    checks.push(check("liquidity", "Liquidity depth", "SKIP", "no reserve data returned"));
  } else if (s.totalReserveUsd < t.liquidityFailUsd) {
    checks.push(check("liquidity", "Liquidity depth", "FAIL",
      `total DEX reserve ${usd(s.totalReserveUsd)} < ${usd(t.liquidityFailUsd)} floor — exit liquidity is too thin to trust`));
  } else if (s.totalReserveUsd < t.liquidityCautionUsd) {
    checks.push(check("liquidity", "Liquidity depth", "CAUTION",
      `total DEX reserve ${usd(s.totalReserveUsd)} is under the ${usd(t.liquidityCautionUsd)} comfort line (deepest pool ${usd(s.deepestPoolReserveUsd)})`));
  } else {
    checks.push(check("liquidity", "Liquidity depth", "PASS",
      `total DEX reserve ${usd(s.totalReserveUsd)}, deepest pool ${usd(s.deepestPoolReserveUsd)}`));
  }

  // 2. Volume / liquidity ratio --------------------------------------------
  if (s.volume24hUsd == null || !s.totalReserveUsd) {
    checks.push(check("volume-liquidity", "Volume vs liquidity", "SKIP", "24h volume or reserve unavailable"));
  } else {
    const r = s.volume24hUsd / s.totalReserveUsd;
    if (r > t.volLiqFailHigh) {
      checks.push(check("volume-liquidity", "Volume vs liquidity", "FAIL",
        `24h volume ${usd(s.volume24hUsd)} is ${ratio(r)}x the reserve — churn signature consistent with wash trading`));
    } else if (r > t.volLiqCautionHigh) {
      checks.push(check("volume-liquidity", "Volume vs liquidity", "CAUTION",
        `24h volume ${usd(s.volume24hUsd)} is ${ratio(r)}x the reserve — unusually hot versus depth`));
    } else if (r < t.volLiqFailLow) {
      checks.push(check("volume-liquidity", "Volume vs liquidity", "FAIL",
        `24h volume ${usd(s.volume24hUsd)} is only ${ratio(r)}x the reserve — effectively no market`));
    } else if (r < t.volLiqCautionLow) {
      checks.push(check("volume-liquidity", "Volume vs liquidity", "CAUTION",
        `24h volume ${usd(s.volume24hUsd)} is ${ratio(r)}x the reserve — quiet market, exits may slip`));
    } else {
      checks.push(check("volume-liquidity", "Volume vs liquidity", "PASS",
        `24h volume ${usd(s.volume24hUsd)} = ${ratio(r)}x reserve`));
    }
  }

  // 3. Pool age --------------------------------------------------------------
  if (s.oldestPoolAgeHours == null) {
    checks.push(check("pool-age", "Pool age", "SKIP", "no pool creation timestamps returned"));
  } else if (s.oldestPoolAgeHours < t.poolAgeFailHours) {
    checks.push(check("pool-age", "Pool age", "FAIL",
      `oldest pool is ${s.oldestPoolAgeHours.toFixed(1)}h old (< ${t.poolAgeFailHours}h) — brand-new pools are where rugs happen`));
  } else if (s.oldestPoolAgeHours < t.poolAgeCautionHours) {
    checks.push(check("pool-age", "Pool age", "CAUTION",
      `oldest pool is ${s.oldestPoolAgeHours.toFixed(1)}h old (< ${t.poolAgeCautionHours}h track record)`));
  } else {
    checks.push(check("pool-age", "Pool age", "PASS",
      `oldest pool age ${(s.oldestPoolAgeHours / 24).toFixed(1)} days`));
  }

  // 4. Trader concentration / sell pressure ---------------------------------
  const trades = (s.buys24h ?? 0) + (s.sells24h ?? 0);
  if (s.buys24h == null || s.sells24h == null || trades === 0) {
    checks.push(check("sell-pressure", "Sell pressure (deepest pool, 24h)", "SKIP",
      "trade counts unavailable for the deepest pool"));
  } else {
    const share = s.sells24h / trades;
    if (share > t.sellShareFail) {
      checks.push(check("sell-pressure", "Sell pressure (deepest pool, 24h)", "FAIL",
        `${s.sells24h} sells vs ${s.buys24h} buys — ${pct(share * 100)} of trades are exits`));
    } else if (share > t.sellShareCaution) {
      checks.push(check("sell-pressure", "Sell pressure (deepest pool, 24h)", "CAUTION",
        `${s.sells24h} sells vs ${s.buys24h} buys — ${pct(share * 100)} of trades are exits`));
    } else {
      checks.push(check("sell-pressure", "Sell pressure (deepest pool, 24h)", "PASS",
        `${s.buys24h} buys vs ${s.sells24h} sells (${pct(share * 100)} sells)`));
    }
  }

  if (s.uniqueTraders24h == null) {
    checks.push(check("trader-breadth", "Trader breadth (deepest pool, 24h)", "SKIP",
      "unique-trader count unavailable"));
  } else if (s.uniqueTraders24h < t.uniqueTradersCaution) {
    checks.push(check("trader-breadth", "Trader breadth (deepest pool, 24h)", "CAUTION",
      `only ${s.uniqueTraders24h} unique traders in 24h — a handful of wallets can move this market`));
  } else {
    checks.push(check("trader-breadth", "Trader breadth (deepest pool, 24h)", "PASS",
      `${s.uniqueTraders24h} unique traders in 24h`));
  }

  // 5. Momentum sanity --------------------------------------------------------
  if (s.priceChange1hPct == null && s.priceChange24hPct == null) {
    checks.push(check("momentum", "Momentum sanity", "SKIP", "no price-change data returned"));
  } else if (
    (s.priceChange1hPct != null && s.priceChange1hPct <= t.crash1hFailPct) ||
    (s.priceChange24hPct != null && s.priceChange24hPct <= t.crash24hFailPct)
  ) {
    checks.push(check("momentum", "Momentum sanity", "FAIL",
      `price ${pct(s.priceChange1hPct)} in 1h, ${pct(s.priceChange24hPct)} in 24h — in freefall`));
  } else if (s.priceChange24hPct != null && s.priceChange24hPct >= t.parabolic24hCautionPct) {
    checks.push(check("momentum", "Momentum sanity", "CAUTION",
      `price +${pct(s.priceChange24hPct)} in 24h — parabolic move, late-entry risk`));
  } else {
    checks.push(check("momentum", "Momentum sanity", "PASS",
      `price ${pct(s.priceChange1hPct)} in 1h, ${pct(s.priceChange24hPct)} in 24h`));
  }

  // 6. FDV vs exit liquidity --------------------------------------------------
  if (s.fdvUsd == null || !s.totalReserveUsd) {
    checks.push(check("fdv-liquidity", "Valuation vs exit liquidity", "SKIP", "FDV or reserve unavailable"));
  } else {
    const r = s.fdvUsd / s.totalReserveUsd;
    if (r > t.fdvLiqFail) {
      checks.push(check("fdv-liquidity", "Valuation vs exit liquidity", "FAIL",
        `FDV ${usd(s.fdvUsd)} is ${ratio(r)}x the reserve — paper valuation with no exit behind it`));
    } else if (r > t.fdvLiqCaution) {
      checks.push(check("fdv-liquidity", "Valuation vs exit liquidity", "CAUTION",
        `FDV ${usd(s.fdvUsd)} is ${ratio(r)}x the reserve`));
    } else {
      checks.push(check("fdv-liquidity", "Valuation vs exit liquidity", "PASS",
        `FDV ${usd(s.fdvUsd)} = ${ratio(r)}x reserve`));
    }
  }

  // 7. CoinGecko security signals (when the plan exposes token info) ---------
  // Evidence-weighted: a honeypot means holders cannot sell, so live sell
  // activity is the ground truth. Flag + corroborating trading (sells under
  // the corroboration share, or near-zero trader breadth, or no sell evidence
  // at all) -> FAIL. Flag contradicted by healthy sells and breadth ->
  // CAUTION, because a single third-party boolean must not hard-FAIL a token
  // that demonstrably trades both ways (observed live on BONK).
  if (s.isHoneypot === true) {
    const sellShare = trades > 0 ? (s.sells24h ?? 0) / trades : null;
    const healthySells =
      s.buys24h != null &&
      s.sells24h != null &&
      sellShare != null &&
      trades >= t.honeypotMinTrades &&
      sellShare >= t.honeypotCorroborationSellShare;
    const healthyBreadth =
      s.uniqueTraders24h != null && s.uniqueTraders24h >= t.uniqueTradersCaution;
    if (healthySells && healthyBreadth) {
      checks.push(check("honeypot", "Honeypot flag", "CAUTION",
        `CoinGecko token info flags this token as a honeypot, but live trading contradicts it: ` +
        `${s.sells24h} sells of ${trades} trades (${pct(sellShare * 100)} sells) by ` +
        `${s.uniqueTraders24h} unique traders in 24h — holders demonstrably can sell; ` +
        `treat the flag as a likely false positive, not proof`));
    } else if (sellShare == null || s.buys24h == null || s.sells24h == null) {
      checks.push(check("honeypot", "Honeypot flag", "FAIL",
        "CoinGecko token info flags this token as a honeypot and no live sell activity is available to contradict it"));
    } else {
      const breadth = s.uniqueTraders24h == null
        ? "unique-trader count unavailable"
        : `${s.uniqueTraders24h} unique traders`;
      checks.push(check("honeypot", "Honeypot flag", "FAIL",
        `CoinGecko token info flags this token as a honeypot and live trading corroborates it: ` +
        `${s.sells24h} sells of ${trades} trades (${pct(sellShare * 100)} sells), ${breadth} in 24h`));
    }
  } else if (s.isHoneypot === false) {
    checks.push(check("honeypot", "Honeypot flag", "PASS",
      "CoinGecko token info reports no honeypot flag"));
  } else {
    checks.push(check("honeypot", "Honeypot flag", "SKIP",
      "token-info endpoint not available on this plan/key"));
  }

  if (s.gtScore == null) {
    checks.push(check("gt-score", "CoinGecko GT score", "SKIP",
      "GT score not returned for this token"));
  } else if (s.gtScore < t.gtScoreCaution) {
    checks.push(check("gt-score", "CoinGecko GT score", "CAUTION",
      `GT score ${s.gtScore}/100 is under the ${t.gtScoreCaution} comfort line`));
  } else {
    checks.push(check("gt-score", "CoinGecko GT score", "PASS",
      `GT score ${s.gtScore}/100`));
  }

  const verdict = checks.some((c) => c.status === "FAIL")
    ? "FAIL"
    : checks.some((c) => c.status === "CAUTION")
      ? "CAUTION"
      : "PASS";
  return { verdict, checks };
}
