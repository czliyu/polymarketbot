# Polymarket Copy Trade Agent

Smart money copy trading agent for Polymarket. Tracks top-performing wallets, detects
new trades, filters and classifies opportunities, and alerts you when a high-quality
copy candidate appears.

## Quick Start

```bash
# From the poly-sdk repo root:
cd polymarket-bot

# Dry-run mode (safe, no trades placed):
POLYMARKET_PRIVATE_KEY=0x... npx tsx src/index.ts
```

The agent runs continuously, polling tracked wallets at the configured interval.

## File Structure

```
polymarket-bot/
├── config.json              # All tunable parameters
├── package.json
├── src/
│   ├── index.ts             # Entry point, main loop, scheduling
│   ├── discover.ts          # Wallet discovery from leaderboards
│   ├── track.ts             # Wallet tracking, categorization, history
│   ├── detect.ts            # New trade detection (position diffing)
│   ├── filter.ts            # Trade filter pipeline (7 filters)
│   ├── classify.ts          # Scoring (0-10) and classification
│   ├── alerter.ts           # Alert generation, dedup, formatting
│   ├── executor.ts          # Live trade execution (dry-run gated)
│   ├── reporter.ts          # Daily summary
│   └── types.ts             # All shared TypeScript types
├── data/
│   ├── watchlist.json       # Tracked wallets with metadata
│   ├── wallet-history.json  # Per-wallet position snapshots
│   ├── alerts.json          # All past alerts (dedup)
│   ├── state.json           # Agent runtime state
│   └── positions.json       # Current positions (live + hypothetical)
└── alerts/
    └── YYYY-MM-DD.md        # Daily alert log (human-readable)
```

## Schedule

| Task | Default Interval | Config Key |
|------|-----------------|------------|
| Wallet discovery | Every 60 minutes | `schedule.discoveryIntervalMinutes` |
| Trade detection | Every 30 seconds | `schedule.tradePollIntervalSeconds` |
| Daily summary | 22:00 UTC | `schedule.dailySummaryHourUTC` |

## Configuration

All tunable parameters are in `config.json`. Key sections:

### Discovery
```json
{
  "discovery": {
    "leaderboardLookback": "1w",
    "minLeaderboardPnL": 5000,
    "minLeaderboardWinRate": 0.55,
    "minTradeCount": 10,
    "maxWalletsToTrack": 50
  }
}
```

### Filters
```json
{
  "filters": {
    "minMarketVolumeUSDC": 5000,
    "maxSpreadPercent": 3,
    "minLiquidityUSDC": 2000,
    "maxEntryDelaySeconds": 120,
    "minMarketCapUSDC": 10000,
    "blockedMarketSlugs": [],
    "allowedMarketCategories": ["all"]
  }
}
```

### Risk (Live Mode)
```json
{
  "risk": {
    "dryRun": true,
    "maxPositionSizeUSDC": 100,
    "maxDailyLossUSDC": 500,
    "maxOpenPositions": 5,
    "maxPositionPerMarketPercent": 10,
    "emergencyStop": false
  }
}
```

## Dry-Run Mode (Default)

The agent starts in **dry-run mode** by default. It:
- Discovers and tracks wallets normally
- Detects trades and runs all filters
- Classifies opportunities and generates alerts
- **Logs** what it WOULD execute but places **NO orders**
- Records hypothetical positions for PnL tracking

Every console output is prefixed with `[DRY-RUN]` when in dry-run mode.

## Enabling Live Auto-Execution

> ⚠️ **Only enable after reviewing dry-run alerts for at least 24 hours.**

### Step 1: Set up your private key

```bash
export POLYMARKET_PRIVATE_KEY=0x...
```

### Step 2: Configure risk parameters

Edit `config.json` and set:

```json
{
  "risk": {
    "dryRun": false,
    "maxPositionSizeUSDC": 100,
    "maxDailyLossUSDC": 500,
    "maxOpenPositions": 5,
    "maxPositionPerMarketPercent": 10,
    "emergencyStop": false
  }
}
```

### Step 3: Set allowed markets

```json
{
  "filters": {
    "allowedMarketCategories": ["crypto", "politics"],
    "blockedMarketSlugs": ["some-skip-market"]
  }
}
```

### Step 4: Start the agent

```bash
POLYMARKET_PRIVATE_KEY=0x... npx tsx src/index.ts
```

The agent will now print `🤖 Polymarket Copy Trade Agent — LIVE MODE` and execute
trades automatically when all conditions are met.

## Safety Guardrails

1. **Emergency stop**: Set `risk.emergencyStop: true` in `config.json` or
   `data/state.json` to immediately halt all trading.
2. **Daily loss limit**: If `data/state.json` cumulative loss exceeds
   `maxDailyLossUSDC`, the agent auto-sets emergency stop.
3. **Max position size**: Hard cap per trade, computed as
   `min(suggestedSize, maxPositionSizeUSDC, dailyLossBudget)`.
4. **Max open positions**: Will not open a new position when at capacity.
5. **Blocked markets**: Never traded, checked at filter time.
6. **Pre-execution re-check**: Orderbook spread and liquidity re-verified
   immediately before placing any order.
7. **Private key safety**: Never logged, echoed, or written to disk.

## Emergency Stop

To stop all trading immediately, set `emergencyStop: true` in either:
- `config.json` — restart the agent for it to take effect
- `data/state.json` — takes effect on the next poll cycle

```bash
# Quick emergency stop via state file:
echo '{"emergencyStop": true}' > polymarket-bot/data/state.json
```

Or edit `data/state.json` and set `"emergencyStop": true`.

## Alert Format

### Compact (daily alerts, score 7-8):
```
SMART MONEY COPY TRADE ALERT
Wallet:        0x1234...abcd
Market:        BTC above $110K by EOY?
Side:          Yes
Wallet entry:  42c
Current price: 48c
Liquidity:     good
Spread:        2.0%
Status:        copy candidate
Why it matters: Insider wallet (72% WR, +$45K PnL) opened a YES position...
Risk:           Market may resolve against the assumed catalyst.
Action:         preview only, human confirmation required
```

### Detailed (urgent alerts, score >= 8):
```
⚠️ URGENT COPY CANDIDATE — Score 8.5/10
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Wallet:    0x1234...abcd (insider)
Market:    BTC above $110K by EOY?
Side:      YES @ 42c
Size:      $2,300 USDC
Thesis:    ...
Risk:      ...
Invalidate if: Price moves >4.0% against entry
Suggested: Max $100 USDC
Time:      2026-07-15 14:32:00 UTC
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
```

## Manual Wallets

Add addresses you want to always track in `config.json`:

```json
{
  "manualWallets": [
    "0x1234567890abcdef1234567890abcdef12345678"
  ]
}
```

## Scoring System

Every detected trade is scored 0-10 using 6 weighted factors:

| Factor | Weight | Description |
|--------|--------|-------------|
| Wallet quality | 30% | Category + win rate + PnL |
| Wallet recency | 15% | How recently was the wallet active |
| Position conviction | 20% | Size relative to wallet's average |
| Market momentum | 15% | Spread tightness = price discovery |
| Liquidity depth | 10% | Combined bid+ask depth |
| Entry price vs current | 10% | How close we are to detected entry |

## Data Files

All data is stored as JSON in `polymarket-bot/data/`:

| File | Schema | Purpose |
|------|--------|---------|
| `watchlist.json` | `TrackedWallet[]` | Active watchlist with metadata |
| `wallet-history.json` | `Record<string, WalletHistoryEntry[]>` | Per-wallet position snapshots |
| `alerts.json` | `Alert[]` | All past alerts (last 1000) |
| `state.json` | `AgentState` | Runtime state, PnL, emergency stop |
| `positions.json` | `ExecutedPosition[]` | Open/closed positions |