/**
 * polymarket-bot — Smart Money Copy Trading Agent
 *
 * Entry point. Boots the agent, runs the main loop on a schedule,
 * and handles graceful shutdown.
 *
 * Usage:
 *   npx tsx polymarket-bot/src/index.ts
 *
 * Config: polymarket-bot/config.json
 * Data:   polymarket-bot/data/
 * Alerts: polymarket-bot/alerts/
 */

import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { PolymarketSDK } from '../../src/index.js';
import type { AgentState, BotConfig } from './types.js';
import { discoverWallets, candidateToTracked } from './discover.js';
import { loadWatchlist, saveWatchlist, loadWalletHistory, saveWalletHistory, mergeWatchlist } from './track.js';
import { detectTrades } from './detect.js';
import { filterTrades } from './filter.js';
import { classifyTrades } from './classify.js';
import { generateAlerts, outputAlerts } from './alerter.js';
import { executeCopies, loadState, saveState } from './executor.js';
import { generateDailySummary, shouldRunDailySummary } from './reporter.js';

// ============================================================================
// Config Loading
// ============================================================================

function loadConfig(): BotConfig {
  const __filename = fileURLToPath(import.meta.url);
  const __dirname = path.dirname(__filename);
  const configPath = path.resolve(__dirname, '..', 'config.json');
  const raw = fs.readFileSync(configPath, 'utf-8');
  return JSON.parse(raw);
}

// ============================================================================
// Bootstrap
// ============================================================================

async function bootstrap(): Promise<{
  sdk: PolymarketSDK;
  config: BotConfig;
  state: AgentState;
}> {
  const config = loadConfig();
  const state = loadState();

  // Validate
  if (!config.risk.dryRun) {
    const pk = process.env.POLYMARKET_PRIVATE_KEY;
    if (!pk) {
      console.error(
        '❌ POLYMARKET_PRIVATE_KEY env var is required for live mode.\n' +
          '   Set it or enable dryRun in config.json.',
      );
      process.exit(1);
    }
  }

  if (state.emergencyStop || config.risk.emergencyStop) {
    console.log('⛔ EMERGENCY STOP IS ACTIVE — running in read-only mode');
    config.risk.dryRun = true;
  }

  const sdk = new PolymarketSDK({
    privateKey: config.risk.dryRun
      ? undefined
      : process.env.POLYMARKET_PRIVATE_KEY,
  });

  await sdk.initialize();

  const mode = config.risk.dryRun ? 'DRY-RUN' : 'LIVE';
  console.log(`🤖 Polymarket Copy Trade Agent — ${mode} MODE`);
  console.log(`   Tracking up to ${config.discovery.maxWalletsToTrack} wallets`);
  console.log(`   Poll interval: ${config.schedule.tradePollIntervalSeconds}s`);
  console.log(`   Discovery interval: ${config.schedule.discoveryIntervalMinutes}min`);
  console.log(`   Max position: $${config.risk.maxPositionSizeUSDC}`);
  console.log(`   Max daily loss: $${config.risk.maxDailyLossUSDC}`);
  console.log(`   Emergency stop: ${state.emergencyStop ? '⛔ ACTIVE' : '✅ inactive'}`);
  console.log('');

  return { sdk, config, state };
}

// ============================================================================
// Main Loop
// ============================================================================

async function mainLoop(
  sdk: PolymarketSDK,
  config: BotConfig,
  state: AgentState,
): Promise<void> {
  const now = new Date();

  // ── Discovery (periodic) ───────────────────────────────────────
  let runDiscovery = false;
  if (!state.lastDiscoveryRun) {
    runDiscovery = true;
  } else {
    const elapsed =
      (now.getTime() - new Date(state.lastDiscoveryRun).getTime()) / 60000;
    if (elapsed >= config.schedule.discoveryIntervalMinutes) {
      runDiscovery = true;
    }
  }

  if (runDiscovery) {
    console.log('[discover] Scanning leaderboard for candidate wallets...');
    const candidates = await discoverWallets(sdk, config);
    console.log(`[discover] Found ${candidates.length} candidates`);

    const existing = loadWatchlist();
    const merged = mergeWatchlist(
      existing,
      candidates,
      config.discovery.maxWalletsToTrack,
    );
    saveWatchlist(merged);
    console.log(`[discover] Watchlist now has ${merged.length} wallets`);
    state.lastDiscoveryRun = now.toISOString();
  }

  // ── Detection ──────────────────────────────────────────────────
  const wallets = loadWatchlist();
  if (wallets.length === 0) {
    console.log('[detect] No wallets in watchlist — skipping detection');
    state.lastTradePoll = now.toISOString();
    saveState(state);
    return;
  }

  console.log(`[detect] Polling ${wallets.length} wallets for new trades...`);
  const history = loadWalletHistory();
  const trades = await detectTrades(sdk, wallets, history, config);
  saveWalletHistory(history);
  console.log(`[detect] Detected ${trades.length} new trades`);

  if (trades.length === 0) {
    state.lastTradePoll = now.toISOString();
    saveState(state);
    return;
  }

  // ── Filtering ──────────────────────────────────────────────────
  const filterResults = await filterTrades(sdk, trades, config);
  const passed = filterResults.filter((f) => f.passed).length;
  console.log(`[filter] ${passed}/${filterResults.length} passed filters`);

  // ── Classification ─────────────────────────────────────────────
  const classified = classifyTrades(filterResults, config);
  const copyCandidates = classified.filter(
    (c) => c.classification === 'copy_candidate',
  );
  const watchlist = classified.filter((c) => c.classification === 'watchlist');
  const skipped = classified.filter((c) => c.classification === 'skip');

  console.log(
    `[classify] copy_candidates: ${copyCandidates.length}, ` +
      `watchlist: ${watchlist.length}, skipped: ${skipped.length}`,
  );

  // ── Alerts ─────────────────────────────────────────────────────
  const alerts = generateAlerts(classified, config);
  outputAlerts(alerts, config, config.risk.dryRun);

  // ── Execution ──────────────────────────────────────────────────
  if (copyCandidates.length > 0) {
    await executeCopies(sdk, classified, alerts, config);
  }

  // ── Daily Summary ──────────────────────────────────────────────
  if (shouldRunDailySummary(config)) {
    console.log('[reporter] Generating daily summary...');
    const summary = generateDailySummary(config);
    console.log(summary);
    state.lastDailySummary = now.toISOString();
  }

  state.lastTradePoll = now.toISOString();
  saveState(state);
}

// ============================================================================
// Entry Point
// ============================================================================

async function main(): Promise<void> {
  const { sdk, config, state } = await bootstrap();

  // Run immediately
  await mainLoop(sdk, config, state);

  // Schedule recurring runs
  const intervalMs = config.schedule.tradePollIntervalSeconds * 1000;
  setInterval(async () => {
    const currentState = loadState();
    try {
      await mainLoop(sdk, config, currentState);
    } catch (err) {
      console.error('[main] Loop error:', err);
    }
  }, intervalMs);

  // Graceful shutdown
  process.on('SIGINT', () => {
    console.log('\n👋 Shutting down...');
    sdk.stop();
    process.exit(0);
  });

  process.on('SIGTERM', () => {
    console.log('\n👋 Shutting down...');
    sdk.stop();
    process.exit(0);
  });

  console.log(`⏰ Next poll in ${config.schedule.tradePollIntervalSeconds}s`);
  console.log('Press Ctrl+C to stop\n');
}

main().catch((err) => {
  console.error('❌ Fatal error:', err);
  process.exit(1);
});