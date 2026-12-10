// Terminal rendering. Every report ends with the CoinGecko attribution the
// hackathon rules require on screens/output showing the data.

export const ATTRIBUTION = "Data by CoinGecko API";

const ICONS = { PASS: "✓", CAUTION: "!", FAIL: "✗", SKIP: "–" };

export function fmtUsd(n) {
  if (n == null || !Number.isFinite(n)) return "n/a";
  if (n !== 0 && Math.abs(n) < 0.01) return "$" + n.toPrecision(3);
  return "$" + n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

export function renderTrace(trace) {
  if (!trace.length) return "";
  const lines = trace.map(
    (t) => `  [trace] GET ${t.path} -> ${t.status} (${t.ms}ms, ${t.source})`
  );
  return lines.join("\n");
}

export function renderTokenReport(report) {
  const { token, snapshot, verdict, checks, reasoning } = report;
  const out = [];
  out.push(`SafuGate verdict: ${verdict} — ${token.name} (${token.symbol})`);
  out.push(`  mint: ${token.address}`);
  out.push(
    `  price ${fmtUsd(snapshot.priceUsd)} · 24h volume ${fmtUsd(snapshot.volume24hUsd)} · ` +
      `total reserve ${fmtUsd(snapshot.totalReserveUsd)} · FDV ${fmtUsd(snapshot.fdvUsd)}`
  );
  if (snapshot.deepestPoolName) {
    out.push(
      `  deepest pool: ${snapshot.deepestPoolName} on ${snapshot.deepestPoolDex || "unknown dex"} ` +
        `(${fmtUsd(snapshot.deepestPoolReserveUsd)} reserve)`
    );
  }
  out.push("");
  for (const c of checks) {
    out.push(`  ${ICONS[c.status]} ${c.status.padEnd(7)} ${c.label}: ${c.evidence}`);
  }
  if (reasoning) {
    out.push("");
    out.push(`  Agent: ${reasoning}`);
  }
  out.push("");
  out.push(ATTRIBUTION);
  return out.join("\n");
}

export function renderWalletReport(report) {
  const out = [];
  out.push(`SafuGate wallet audit: ${report.address}`);
  out.push(
    `  SOL balance ${report.solBalance.toFixed(4)} · ${report.holdings.length} token holdings · ` +
      `priced value ${fmtUsd(report.pricedValueUsd)}`
  );
  out.push("");
  for (const h of report.holdings) {
    const value = h.valueUsd == null ? "unpriced" : fmtUsd(h.valueUsd);
    const label = h.name ? `${h.name} (${h.symbol})` : h.mint;
    out.push(
      `  ${ICONS[h.verdict] || "–"} ${(h.verdict || "SKIP").padEnd(7)} ${label} — ` +
        `${h.uiAmount.toLocaleString("en-US")} tokens · ${value}` +
        (h.note ? ` · ${h.note}` : "")
    );
    if (h.failingChecks?.length) {
      out.push(`        failing: ${h.failingChecks.join("; ")}`);
    }
  }
  out.push("");
  const s = report.summary;
  out.push(
    `  Portfolio risk: ${s.pass} PASS · ${s.caution} CAUTION · ${s.fail} FAIL · ${s.skipped} not audited` +
      (s.valueAtRiskPct != null
        ? ` — ${s.valueAtRiskPct.toFixed(1)}% of priced value sits in CAUTION/FAIL tokens`
        : "")
  );
  out.push("");
  out.push(ATTRIBUTION);
  return out.join("\n");
}

export function renderWatchAlert(alert) {
  return (
    `  ⚠ ALERT ${alert.mint} — ${alert.kind}: ${alert.detail} ` +
    `(was ${alert.before}, now ${alert.now})`
  );
}
