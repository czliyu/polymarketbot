# Polymarket Smart Money Copy Trading Agent — Build Prompt

You are building an automatic Polymarket smart money copy trading agent. This agent
runs inside Claude Code, uses `@catalyst-team/poly-sdk` as the data and trading layer,
and follows a strict dry-run-first philosophy.

---

## 0. Tech Stack & Constraints

- **Data layer**: `@catalyst-team/poly-sdk` (the local SDK in this repo). Import from
  `../src/index.ts` or `@catalyst-team/poly-sdk` if the package is linked.
- **No Bullpen**: Do NOT use Bullpen CLI, Bullpen APIs, or any Bullpen tooling. All
  Polymarket interaction goes through poly-sdk.
- **Runtime**: Node.js (TypeScript or plain JS). Run via `npx tsx` or `node`.
- **Storage**: Local JSON files under `polymarket-bot/data/`. One file per concern:
  watchlist, wallet history, alerts, agent state, config.
- **Secrets**: NEVER hardcode, log, or echo private keys, API keys, session tokens,
  wallet balances, or any credential. Read the private key from
  `POLYMARKET_PRIVATE_KEY` env var. Validate it's set before any trading operation.
- **Schedule**: The agent uses a cron-like loop (setInterval or external cron). The
  schedule is configurable in `polymarket-bot/config.json`.

---

## 1. File Structure

Create everything under `polymarket-bot/`:

```
polymarket-bot/
├── config.json              # All tunable parameters (schedule, limits, filters)
├── src/
│   ├── index.ts             # Entry point: boot, schedule, main loop
│   ├── discover.ts          # Candidate wallet discovery (leaderboard scraping)
│   ├── track.ts             # Wallet tracking, categorization, performance history
│   ├── detect.ts            # New trade detection from tracked wallets
│   ├── filter.ts            # Trade filter pipeline (liquidity, spread, timing, volume)
│   ├── classify.ts          # Classify → copy_candidate | watchlist | skip
│   ├── alerter.ts           # Alert generation, dedup, urgency gating
│   ├── executor.ts          # Live trade execution (disabled in dry-run)
│   ├── reporter.ts          # Daily summary + urgent alert formatting
│   └── types.ts             # All shared TypeScript types
├── data/
│   ├── watchlist.json       # Tracked wallets with metadata
│   ├── wallet-history.json  # Per-wallet trade history snapshots
│   ├── alerts.json          # All past alerts (dedup key = wallet+market+timestamp)
│   ├── state.json           # Agent runtime state (last run, dry-run flag, etc.)
│   └── positions.json       # Current copy positions (live mode only)
├── alerts/
│   └── YYYY-MM-DD.md        # Daily alert log (human-readable)
└── README.md                # How to run, enable live mode, configure
```

---

## 2. Configuration (`config.json`)

Design a typed config object. Key sections:

```json
{
  "schedule": {
    "discoveryIntervalMinutes": 60,
    "tradePollIntervalSeconds": 30,
    "dailySummaryHourUTC": 22
  },
  "discovery": {
    "leaderboardLookback": "1w",
    "minLeaderboardPnL": 5000,
    "minLeaderboardWinRate": 0.55,
    "minTradeCount": 10,
    "maxWalletsToTrack": 50
  },
  "filters": {
    "minMarketVolumeUSDC": 5000,
    "maxSpreadPercent": 3,
    "minLiquidityUSDC": 2000,
    "maxEntryDelaySeconds": 120,
    "minMarketCapUSDC": 10000,
    "blockedMarketSlugs": [],
    "allowedMarketCategories": ["crypto", "politics", "sports", "all"]
  },
  "risk": {
    "dryRun": true,
    "maxPositionSizeUSDC": 100,
    "maxDailyLossUSDC": 500,
    "maxOpenPositions": 5,
    "maxPositionPerMarketPercent": 10,
    "emergencyStop": false
  },
  "alerts": {
    "dedupWindowHours": 24,
    "minScoreForUrgent": 7,
    "consoleOutput": true,
    "markdownLog": true
  }
}
```

---

## 3. Module-by-Module Spec

### 3.1 `discover.ts` — Candidate Wallet Discovery

- Query the Polymarket Data API leaderboard via `DataApiClient.getLeaderboard()`.
- Filter by: min PnL, min win rate, min trade count, lookback period.
- Also accept a manual watchlist from `config.json` (a `manualWallets` array of addresses).
- For each candidate, fetch their recent positions via `DataApiClient.getPositions()` and
  activity via `DataApiClient.getActivity()`.
- Output: `CandidateWallet[]` — each with address, pnl, winRate, tradeCount, category
  tags, discoveredAt.

### 3.2 `track.ts` — Wallet Tracking & Categorization

- Maintain `data/watchlist.json` with the current tracked wallet set.
- For each wallet, store:
  - `address`
  - `category`: "whale" | "insider" | "momentum" | "contrarian" | "unknown"
  - `recentPerformance`: rolling 7d/30d PnL and win rate
  - `marketTypes`: which market categories they trade most
  - `avgPositionSize`: mean USDC position size
  - `repeatBehavior`: how often they re-enter the same market
  - `lastSeenAt`: timestamp of most recent activity
- Categorization logic: classify based on position size, hold time, market diversity,
  win rate patterns. Use heuristics, not ML.
- On each run, update `data/wallet-history.json` with a snapshot of current positions
  per wallet (keyed by wallet address + timestamp).

### 3.3 `detect.ts` — New Trade Detection

- Poll each tracked wallet's activity via `DataApiClient.getActivity()` at the
  configured interval.
- Compare current positions against the last snapshot in `wallet-history.json`.
- A "new trade" is: a position that appears, increases by >20%, or switches sides
  (YES→NO or NO→YES).
- Deduplicate against `alerts.json` by wallet+market+timestamp within the dedup window.
- Output: `DetectedTrade[]` — each with wallet, market, side, size, detectedAt,
  entryPrice (estimated from orderbook at detection time).

### 3.4 `filter.ts` — Trade Filter Pipeline

Apply these filters in order (fail fast):

1. **Market volume**: `GammaApiClient.getMarket()` → check `volume24h` >= min.
2. **Spread**: Fetch orderbook via `TradingService.getMarket()` or
   `MarketService.getProcessedOrderbook()`. Compute spread = (ask-bid)/mid. Reject if
   spread > max.
3. **Liquidity**: Sum best bid + best ask depth. Reject if < min.
4. **Entry timing**: Compute seconds since the trade was detected. Reject if >
   maxEntryDelay.
5. **Market category**: If `allowedMarketCategories` is not "all", reject markets not
   matching. Use `categorizeMarket()` from poly-sdk's smart-money module.
6. **Blocked markets**: Reject any market whose slug is in `blockedMarketSlugs`.
7. **Market cap**: Reject if market volume is too thin.

Output: `FilteredTrade[]` — the survivors with filter metadata (which filters passed,
scores).

### 3.5 `classify.ts` — Opportunity Classification

Score each filtered trade on a 0-10 scale:

| Factor | Weight | How to score |
|--------|--------|-------------|
| Wallet quality | 30% | Win rate + PnL percentile |
| Wallet recency | 15% | How recently was this wallet active? |
| Position conviction | 20% | Size relative to wallet's avg position |
| Market momentum | 15% | Recent price direction aligned with trade? |
| Liquidity depth | 10% | Deeper liquidity = higher score |
| Entry price vs current | 10% | Are we close to the detected entry? |

Classification buckets:
- **7-10**: `copy_candidate` — high conviction, alert immediately
- **4-6**: `watchlist` — log for monitoring, no alert
- **0-3**: `skip` — silently discard

For each `copy_candidate`, generate:
- **Thesis**: 1-2 sentences on why this trade makes sense
- **Risk**: 1-2 sentences on what could go wrong
- **Invalidation trigger**: What market condition would make this trade invalid
- **Suggested max position size**: min(wallet position * 0.5, maxPositionSizeUSDC)

### 3.6 `alerter.ts` — Alert Generation & Dedup

- Dedup key: `${walletAddress}:${marketSlug}:${detectedAt.toISOString().slice(0,16)}`
- Check `alerts.json` for existing alerts within the dedup window.
- If a copy_candidate passes dedup:
  - **Urgent alert** (score >= 8): Print to console in red/bold + write to
    `alerts/YYYY-MM-DD.md` with a `⚠️ URGENT` header.
  - **Standard alert** (score 7): Write to `alerts/YYYY-MM-DD.md` with a `📋 COPY
    CANDIDATE` header.
- Save to `alerts.json` with: id, timestamp, wallet, market, side, score, thesis,
  risk, suggestedSize, status ("alerted" | "executed" | "dismissed").

Alert format (detailed):
```
⚠️ URGENT COPY CANDIDATE — Score 8.5/10
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Wallet:    0x1234...abcd (Whale, 72% WR, +$45K PnL)
Market:    BTC above $110K by EOY? (btc-above-110k)
Side:      BUY YES @ $0.62
Size:      $2,300 USDC
Thesis:    Whale with 72% win rate on crypto markets enters a large YES
           position on BTC breakout. Recent price action confirms upward
           momentum with tightening spreads.
Risk:      Binary event market; whale may be hedging an off-platform
           position. Low liquidity on the NO side.
Invalidate if: Spread widens >5% or price drops below $0.58
Suggested:  Max $100 USDC (5% of whale position, within your limit)
Time:      2026-07-15 14:32 UTC
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
```

Alert format (compact) — use this as the primary production format:
```
SMART MONEY COPY TRADE ALERT
Wallet:        0x1234...abcd
Market:        BTC above $110K by EOY?
Side:          Yes
Wallet entry:  42c
Current price: 48c
Liquidity:     good
Spread:        2c
Status:        copy candidate
Why it matters: wallet has repeated edge in this category and entered
                before volume spike.
Risk:           market resolves against the assumed catalyst.
Action:         preview only, human confirmation required
```

### 3.7 `executor.ts` — Live Trade Execution

**This module is gated behind `config.risk.dryRun === false`.** If dry-run is true,
log what WOULD be executed but place NO orders.

When live mode is enabled:
1. Re-check all filter conditions immediately before placing the order (market state
   may have changed since detection).
2. Check `data/state.json` for:
   - Current daily PnL — if daily loss >= maxDailyLossUSDC, STOP and alert.
   - Emergency stop flag — if true, STOP and alert.
   - Open positions count — if >= maxOpenPositions, skip.
3. Compute position size: min(suggestedSize, remaining daily loss budget).
4. Create the order via `TradingService.createMarketOrder()` or
   `TradingService.createLimitOrder()`.
5. Record the trade in `data/positions.json`.
6. Update the alert in `alerts.json` status → "executed".
7. Log the execution details to `alerts/YYYY-MM-DD.md`.

### 3.8 `reporter.ts` — Daily Summary

At the configured `dailySummaryHourUTC`:
1. Aggregate all alerts from the past 24 hours.
2. Count: total candidates, copy_candidates, executed (if live), skipped.
3. List top 3 wallets by PnL contribution.
4. List top 3 markets by alert frequency.
5. Compute: total PnL if live (or hypothetical PnL if dry-run).
6. Write to `alerts/YYYY-MM-DD.md` as a `📊 DAILY SUMMARY` section.
7. Print to console.

### 3.9 `index.ts` — Entry Point & Main Loop

```
Boot:
  1. Load config.json
  2. Validate: if dryRun=false, require POLYMARKET_PRIVATE_KEY
  3. Initialize poly-sdk: new PolymarketSDK({ privateKey, ... })
  4. Load state from data/state.json (or create defaults)
  5. Check emergency stop — if true, run in read-only mode only

Main loop (every tradePollIntervalSeconds):
  1. Run discovery (if discoveryInterval has elapsed)
  2. Run detection for all tracked wallets
  3. Run filter pipeline
  4. Run classifier
  5. Run alerter
  6. If !dryRun && copy_candidates exist → run executor

Daily summary (at dailySummaryHourUTC):
  - Run reporter
```

---

## 4. Dry-Run Mode (Default)

- `config.risk.dryRun` MUST default to `true`.
- In dry-run mode:
  - All reads work normally (discovery, tracking, detection, filtering, classification).
  - Alerts are generated and logged to `alerts/YYYY-MM-DD.md`.
  - `executor.ts` logs "WOULD EXECUTE: ..." but calls NO trading methods.
  - `data/positions.json` is updated with "hypothetical" positions for PnL tracking.
  - Console output clearly marks every line with `[DRY-RUN]`.

---

## 5. Enabling Live Auto-Execution (Safe)

To enable live mode, the user must explicitly set ALL of these in `config.json`:

```json
{
  "risk": {
    "dryRun": false,
    "maxPositionSizeUSDC": 100,
    "maxDailyLossUSDC": 500,
    "maxOpenPositions": 5,
    "emergencyStop": false
  }
}
```

Safety invariants (enforced in code, not just config):
1. **`POLYMARKET_PRIVATE_KEY` must be set** — agent refuses to start live mode without it.
2. **Max position size is a hard cap** — the executor computes
   `min(suggestedSize, maxPositionSizeUSDC, dailyLossBudget)` and NEVER exceeds it.
3. **Daily loss limit** — tracked in `data/state.json`. If cumulative realized +
   unrealized loss exceeds `maxDailyLossUSDC`, the agent sets `emergencyStop: true` and
   stops all trading for the day.
4. **Emergency stop file** — writing `{"emergencyStop": true}` to `data/state.json`
   (or setting it in config) immediately halts all execution. The agent checks this
   flag at the start of every loop iteration.
5. **Max open positions** — the agent will not open a new position if
   `Object.keys(positions.json).length >= maxOpenPositions`.
6. **Blocked markets** — never traded, checked at filter time.
7. **Allowed categories** — only trade markets matching the configured categories.

---

## 6. What to Build First

Build in this order, verifying each module:

1. `types.ts` — all shared types and interfaces
2. `config.json` — the full configuration with sensible defaults
3. `src/discover.ts` — wallet discovery (read-only, safe)
4. `src/track.ts` — wallet tracking and categorization
5. `src/detect.ts` — trade detection with diff logic
6. `src/filter.ts` — filter pipeline
7. `src/classify.ts` — scoring and classification
8. `src/alerter.ts` — alert generation with dedup
9. `src/reporter.ts` — daily summary
10. `src/executor.ts` — live execution (gated behind dryRun)
11. `src/index.ts` — wire everything together with the main loop
12. `README.md` — run instructions, config guide, live-mode checklist

---

## 7. Example Alerts (Dry-Run)

After building, run the agent and show example alerts. Use the **compact format** as the
primary production format and the detailed format for high-scoring urgent alerts.

### Primary format (compact — use for most alerts):
```
[DRY-RUN] SMART MONEY COPY TRADE ALERT
Wallet:        0x1234...abcd
Market:        BTC above $110K by EOY?
Side:          Yes
Wallet entry:  42c
Current price: 48c
Liquidity:     good
Spread:        2c
Status:        copy candidate
Why it matters: wallet has repeated edge in this category and entered
                before volume spike.
Risk:           market resolves against the assumed catalyst.
Action:         preview only, human confirmation required
```

### Detailed format (for score >= 8 urgent alerts):
```
[DRY-RUN] ⚠️ URGENT COPY CANDIDATE — Score 8.5/10
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Wallet:    0x1234...abcd (Whale, 72% WR, +$45K PnL)
Market:    BTC above $110K by EOY? (btc-above-110k)
Side:      BUY YES @ $0.62
Size:      $2,300 USDC
Thesis:    Whale with 72% win rate on crypto markets enters a large YES
           position on BTC breakout. Recent price action confirms upward
           momentum with tightening spreads.
Risk:      Binary event market; whale may be hedging an off-platform
           position. Low liquidity on the NO side.
Invalidate if: Spread widens >5% or price drops below $0.58
Suggested: Max $100 USDC
Time:      2026-07-15 14:32 UTC
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
[DRY-RUN] Would place: MARKET BUY YES 161 shares @ max $100 USDC on btc-above-110k
```

---

## 8. Deliverables

When you finish building, present:
1. The complete file tree under `polymarket-bot/`.
2. The schedule it runs on (from config.json).
3. The data files it creates and their schemas.
4. One example alert using live read-only data (run the agent in dry-run mode).
5. Exact instructions for enabling live mode with all safety parameters.
6. How to trigger an emergency stop.