#!/usr/bin/env node
// SafuGate CLI — autonomous Solana token safety agent (CoinGecko onchain data).
//
//   safugate check  <mint>            safety-gate verdict for one token
//   safugate wallet <address>         audit every holding in a wallet
//   safugate watch  <mint> [mint...]  poll for rug signals
//   safugate demo                     full pipeline on bundled fixtures
//
// Flags: --fixtures (offline fixture data), --json, --interval <sec>,
//        --rounds <n> (watch), --max-audit <n> (wallet)

import { readFileSync, existsSync } from "node:fs";
import { checkToken, auditWallet, watchTokens, detectRugSignals } from "./agent.js";
import {
  renderTokenReport,
  renderWalletReport,
  renderTrace,
  renderWatchAlert,
  fmtUsd,
  ATTRIBUTION,
} from "./render.js";
import { isSolanaAddress } from "./solana.js";
import { MissingKeyError, ApiError } from "./coingecko.js";

// Minimal .env loader (no dependencies). Real environment wins.
if (existsSync(".env")) {
  for (const line of readFileSync(".env", "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

const DEMO_HEALTHY_MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"; // BONK
const DEMO_RUG_MINT = "Ruggy11111111111111111111111111111111111111"; // fictional
const DEMO_WALLET = "DemoWa11et1111111111111111111111111111111111"; // fictional

function parseArgs(argv) {
  const args = { _: [], fixtures: false, json: false, interval: 60, rounds: Infinity, maxAudit: 10 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--fixtures") args.fixtures = true;
    else if (a === "--json") args.json = true;
    else if (a === "--interval") args.interval = Math.max(15, Number(argv[++i]) || 60);
    else if (a === "--rounds") args.rounds = Number(argv[++i]) || Infinity;
    else if (a === "--max-audit") args.maxAudit = Number(argv[++i]) || 10;
    else args._.push(a);
  }
  return args;
}

function usage() {
  console.log(`SafuGate — Solana token safety agent

Usage:
  safugate check  <mint>            safety-gate verdict for one token
  safugate wallet <address>         audit every holding in a wallet
  safugate watch  <mint> [mint...]  poll for rug signals (Ctrl-C to stop)
  safugate demo                     full pipeline on bundled fixtures, no key needed

Flags: --fixtures  --json  --interval <sec>  --rounds <n>  --max-audit <n>
Setup: cp .env.example .env and add your CoinGecko API key.

${ATTRIBUTION}`);
}

async function runDemo() {
  console.log("SafuGate demo — bundled fixture data, no API key needed.\n");

  for (const mint of [DEMO_HEALTHY_MINT, DEMO_RUG_MINT]) {
    const trace = [];
    const report = await checkToken(mint, { fixtures: true, trace });
    console.log(renderTrace(trace));
    console.log(renderTokenReport(report));
    console.log("\n" + "-".repeat(72) + "\n");
  }

  const walletTrace = [];
  const wallet = await auditWallet(DEMO_WALLET, { fixtures: true, trace: walletTrace });
  console.log(renderTrace(walletTrace));
  console.log(renderWalletReport(wallet));
  console.log("\n" + "-".repeat(72) + "\n");

  // Watch replay: the rug fixture's reserve drains across four ticks,
  // run through the same alert logic the live watcher uses.
  console.log("Watch replay (fixture sequence, liquidity drain):");
  const ticks = [
    { totalReserveUsd: 4200, priceUsd: 0.00042, volume1hUsd: 38000 },
    { totalReserveUsd: 4050, priceUsd: 0.00040, volume1hUsd: 31000 },
    { totalReserveUsd: 2600, priceUsd: 0.00027, volume1hUsd: 9000 },
    { totalReserveUsd: 900, priceUsd: 0.00009, volume1hUsd: 1200 },
  ];
  let baseline = ticks[0];
  ticks.forEach((snap, i) => {
    console.log(
      `  tick ${i}: reserve ${fmtUsd(snap.totalReserveUsd)} · price ${fmtUsd(snap.priceUsd)} · 1h volume ${fmtUsd(snap.volume1hUsd)}`
    );
    if (i > 0) {
      for (const alert of detectRugSignals(baseline, snap)) {
        console.log(renderWatchAlert({ mint: DEMO_RUG_MINT, ...alert }));
      }
      baseline = snap;
    }
  });
  console.log(`\n${ATTRIBUTION}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const [command, ...rest] = args._;

  if (!command || command === "help" || command === "--help") return usage();
  if (command === "demo") return runDemo();

  if (command === "check") {
    const mint = rest[0];
    if (!isSolanaAddress(mint)) {
      console.error("Usage: safugate check <solana-mint-address>");
      process.exitCode = 2;
      return;
    }
    const trace = [];
    const report = await checkToken(mint, { fixtures: args.fixtures, trace });
    if (args.json) {
      console.log(JSON.stringify({ ...report, attribution: ATTRIBUTION }, null, 2));
    } else {
      console.log(renderTrace(trace));
      console.log(renderTokenReport(report));
    }
    process.exitCode = report.verdict === "FAIL" ? 1 : 0;
    return;
  }

  if (command === "wallet") {
    const address = rest[0];
    if (!isSolanaAddress(address)) {
      console.error("Usage: safugate wallet <solana-address>");
      process.exitCode = 2;
      return;
    }
    const trace = [];
    const report = await auditWallet(address, {
      fixtures: args.fixtures,
      trace,
      maxAudit: args.maxAudit,
    });
    if (args.json) {
      console.log(JSON.stringify({ ...report, attribution: ATTRIBUTION }, null, 2));
    } else {
      console.log(renderTrace(trace));
      console.log(renderWalletReport(report));
    }
    return;
  }

  if (command === "watch") {
    const mints = rest.filter(isSolanaAddress);
    if (!mints.length) {
      console.error("Usage: safugate watch <mint> [mint...] [--interval <sec>]");
      process.exitCode = 2;
      return;
    }
    console.log(
      `Watching ${mints.length} mint(s) every ${args.interval}s for rug signals. Ctrl-C to stop.`
    );
    await watchTokens(mints, {
      fixtures: args.fixtures,
      intervalSec: args.interval,
      rounds: args.rounds,
      onEvent: (e) => {
        const s = e.snapshot;
        console.log(
          `[${new Date().toISOString()}] ${e.token.symbol} reserve ${fmtUsd(s.totalReserveUsd)} · ` +
            `price ${fmtUsd(s.priceUsd)}${e.type === "baseline" ? " (baseline)" : ""}`
        );
        for (const alert of e.alerts || []) {
          console.log(renderWatchAlert({ mint: e.mint, ...alert }));
        }
      },
    });
    console.log(ATTRIBUTION);
    return;
  }

  console.error(`Unknown command: ${command}`);
  usage();
  process.exitCode = 2;
}

main().catch((err) => {
  if (err instanceof MissingKeyError || err instanceof ApiError) {
    console.error(`SafuGate: ${err.message}`);
  } else {
    console.error(`SafuGate: unexpected error — ${err.message}`);
  }
  process.exitCode = 1;
});
