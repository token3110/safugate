# SafuGate — Solana Token Safety Agent

**Give SafuGate a Solana token mint, a wallet address, or a watchlist. It pulls live CoinGecko onchain data, runs an explicit safety-gate checklist, and returns a grounded `PASS / CAUTION / FAIL` verdict — every number traced to the API response it came from.**

Built during the hackathon window (1–15 December 2026) for the CoinGecko **"Long Tail: AI Agents with CoinGecko Data"** track on Superteam Earn.

## The problem

Solana launches thousands of tokens a day. The first question every holder, trader, and trading agent faces is not "will it moon?" but "is this thing safe to touch?" — is there real exit liquidity, is the volume organic or wash-traded, is the pool five minutes old, is everyone already selling? Answering that today means stitching together a DEX screener, a holder explorer, and vibes.

SafuGate is an autonomous agent that answers it in one call, deterministically, with receipts: it fetches the token's CoinGecko onchain data, shows its fetch trace, evaluates nine explicit gates, and explains the verdict in plain language. Other agents can consume the same verdict as JSON and gate their own trades on it.

## Quick start

Requires Node.js 20+. Zero runtime dependencies.

```bash
git clone <this-repo> && cd safugate

# No key? See the full pipeline on bundled fixture data:
npm run demo

# Live data: add your CoinGecko API key (never commit it)
cp .env.example .env   # then edit .env and set COINGECKO_API_KEY
node src/cli.js check <solana-mint-address>
```

`CG_API_MODE=pro` (default) targets `pro-api.coingecko.com` with the `x-cg-pro-api-key` header (Analyst/Lite/Pro plans). `CG_API_MODE=demo` targets the free Demo API host/header instead.

## Commands

```bash
# Safety verdict for one token
node src/cli.js check DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263

# Audit every holding in a wallet (Solana RPC enumerates holdings,
# CoinGecko prices and gates them; largest positions first)
node src/cli.js wallet <solana-address> [--max-audit 10]

# Watch mints for rug signals: liquidity drain, price crash, volume collapse
node src/cli.js watch <mint> [mint...] [--interval 60] [--rounds N]

# Machine-readable output for other agents
node src/cli.js check <mint> --json

# Tests
npm test
```

Exit code is `1` when a `check` verdict is `FAIL`, so scripts and agents can branch on it.

## Example output (demo fixtures)

```
SafuGate verdict: FAIL — MoonCat (MCAT)
  price $0.000420 · 24h volume $61,000 · total reserve $4,200 · FDV $48,000,000
  deepest pool: MCAT / SOL on raydium ($4,200 reserve)

  ✗ FAIL    Liquidity depth: total DEX reserve $4,200 < $10,000 floor — exit liquidity is too thin to trust
  ✗ FAIL    Volume vs liquidity: 24h volume $61,000 is 14.52x the reserve — churn signature consistent with wash trading
  ✗ FAIL    Sell pressure (deepest pool, 24h): 890 sells vs 210 buys — 80.9% of trades are exits
  ...
  Agent: Gate FAILED on liquidity depth, volume vs liquidity, ... Treat this mint as unsafe until those numbers change.

Data by CoinGecko API
```

## Screenshots

Terminal output from `npm run demo` (bundled fixture data, labeled as such in each frame; live mode shows real CoinGecko data in the same layout):

![safugate check — healthy token passes all nine gates](docs/screenshots/01-check-pass.png)

![safugate check — rug pattern fails on liquidity, wash volume, sell pressure](docs/screenshots/02-check-fail.png)

![safugate wallet — portfolio risk audit](docs/screenshots/03-wallet-audit.png)

![safugate watch — liquidity drain, price crash and volume collapse alerts](docs/screenshots/04-watch-alerts.png)

A captioned demo video (under 3 minutes) is at [`docs/safugate-demo.mp4`](docs/safugate-demo.mp4).

## How Coingecko API is used

CoinGecko onchain data is the core of every verdict — SafuGate has no other market-data source:

- `GET /onchain/networks/solana/tokens/{mint}` — price, 24h volume, FDV/market cap, reserve totals.
- `GET /onchain/networks/solana/tokens/{mint}/pools` — DEX pools: reserve depth, pool age, 24h buys/sells and unique traders on the deepest pool.
- `GET /onchain/networks/solana/tokens/{mint}/info` — GT score and honeypot flag when the plan exposes them (feature-detected; reported as `SKIP`, never a silent pass, when absent).
- `GET /onchain/simple/networks/solana/token_price/{mints}` — batch pricing for every holding in a wallet audit.

Those responses feed nine explicit gates (liquidity depth, volume vs liquidity, pool age, sell pressure, trader breadth, momentum, FDV vs reserve, honeypot flag, GT score) and a deterministic `PASS / CAUTION / FAIL` verdict. Every run prints a fetch trace (`[trace] GET ... -> 200`) before the verdict, so each number is traceable to the API response it came from. Watch mode re-polls the token/pool endpoints and alerts on liquidity drain (>20%), price crash (>25%), and volume collapse (>80%). All output carries the attribution: **Data by CoinGecko API**.

## How Solana is used

SafuGate operates entirely on Solana mainnet assets:

- Token checks take a Solana mint address and evaluate its Solana DEX pools (network id `solana` in the CoinGecko onchain API).
- Wallet audits read the chain directly via Solana JSON-RPC: `getBalance` for the SOL balance and `getTokenAccountsByOwner` for both SPL Token and Token-2022 holdings, then price and gate each position with CoinGecko data.
- Watch mode monitors Solana mints for rug signals as pool reserves, price, and volume move on-chain.

No custody, no signing, no transactions: SafuGate is a read-only safety agent that other Solana traders and agents can call before they touch a token.

## The gates

Thresholds are explicit constants in [`src/gates.js`](src/gates.js) and overridable per call. A check whose data the API did not return is reported as `SKIP` — never a silent pass.

| Gate | FAIL | CAUTION |
|---|---|---|
| Liquidity depth (total DEX reserve) | < $10k | < $100k |
| Volume / liquidity (24h) | > 5x or < 0.01x | > 2x or < 0.05x |
| Oldest pool age | < 1h | < 24h |
| Sell share of 24h trades (deepest pool) | > 80% | > 65% |
| Unique 24h traders (deepest pool) | — | < 20 |
| Momentum | −30% in 1h or −50% in 24h | +100% in 24h (parabolic) |
| FDV / reserve | > 1000x | > 100x |
| Honeypot flag (token info, if plan exposes it) | flagged **and** live trading corroborates it (sells < 5% of 24h trades, near-zero trader breadth, or no sell evidence) | flagged but contradicted by healthy live sells + trader breadth (observed live on BONK — a single third-party boolean is not proof) |
| CoinGecko GT score (if returned) | — | < 30/100 |

Verdict: any `FAIL` → `FAIL`; else any `CAUTION` → `CAUTION`; else `PASS`.

## Architecture

```
src/cli.js        commands: check / wallet / watch / demo
src/agent.js      orchestration: fetch -> normalize -> gate -> explain;
                  wallet audit; watch loop + rug-signal detection
src/coingecko.js  CoinGecko onchain client (pro/demo hosts, fixture mode,
                  feature-detected optional endpoints, fetch trace)
src/solana.js     Solana JSON-RPC reads (balance, SPL + Token-2022 holdings)
src/gates.js      pure deterministic gate logic (unit-tested)
src/render.js     terminal reports (all carry the CoinGecko attribution)
src/narrate.js    optional LLM narration — only with the user's own key
fixtures/         CoinGecko-shaped demo data (healthy token, rug, wallet)
test/             node:test suite for gates, watch signals, normalization
```

**Data sources.** Token, pool, price, and security data come from the CoinGecko API onchain endpoints (`/onchain/networks/solana/tokens/{mint}`, `.../pools`, `.../info`, `/onchain/simple/networks/solana/token_price/{mints}`). Wallet holdings are enumerated from Solana mainnet via public JSON-RPC (`getTokenAccountsByOwner`, `getBalance`) — that is the Solana onchain integration; pricing and safety evaluation are CoinGecko's.

**Agent character.** Every run prints its fetch trace (`[trace] GET ... -> 200`) before the verdict, so the reasoning is auditable end to end. Verdicts are deterministic and rule-based by default. If the user supplies their own LLM key (`LLM_API_KEY` in `.env`), the agent adds a short narration of the same sourced numbers — never required, never allowed to invent figures.

**Fixture mode.** `--fixtures` (and `npm run demo`) runs the identical pipeline against bundled CoinGecko-shaped JSON, so judges can evaluate the product with no API key. Fixture values are illustrative, modeled on real response shapes; live mode replaces them with real CoinGecko data.

## Honest limitations

- Gates read market structure, not contract code: mint/freeze authority, LP lock status, and holder-by-holder distribution are out of scope for v0.1 (the token-info endpoint's GT score/honeypot signals are used when the plan exposes them, and reported as `SKIP` when it does not).
- Thresholds are tuned for Solana memecoin/long-tail risk; a blue-chip with thin DEX reserve because most liquidity sits on CEXs can read as CAUTION.
- `PASS` means "no red flags in CoinGecko onchain data", never "safe". This is a screening tool, not financial advice.
- Watch mode polls; it is not a streaming feed, and alert latency is bounded by `--interval` and API rate limits.
- Live calls from our build VM took ~35s each through its egress proxy; running locally should see normal API latency.

## Attribution

Data by CoinGecko API. Token and pool data via CoinGecko's onchain API (GeckoTerminal network id `solana`).

MIT licensed.
