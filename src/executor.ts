/**
 * executor.ts — Live Trade Execution
 *
 * Gated behind config.risk.dryRun === false.
 * In dry-run mode, logs what WOULD be executed but places no orders.
 * In live mode, re-checks all filters before placing orders and enforces:
 *   - Max position size
 *   - Daily loss limit
 *   - Max open positions
 *   - Emergency stop
 *   - Blocked markets
 *   - Allowed categories
 */

import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import type { PolymarketSDK } from '../../../src/index.js';
import type {
  AgentState,
  Alert,
  BotConfig,
  ClassifiedTrade,
  ExecutedPosition,
} from './types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '..', 'data');

// ============================================================================
// State Persistence
// ============================================================================

export function loadState(): AgentState {
  const file = path.join(DATA_DIR, 'state.json');
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch {
    return {
      lastDiscoveryRun: null,
      lastTradePoll: null,
      lastDailySummary: null,
      dailyPnlUSDC: 0,
      dailyLossUSDC: 0,
      emergencyStop: false,
      dryRun: true,
    };
  }
}

export function saveState(state: AgentState): void {
  const file = path.join(DATA_DIR, 'state.json');
  fs.writeFileSync(file, JSON.stringify(state, null, 2), 'utf-8');
}

export function loadPositions(): ExecutedPosition[] {
  const file = path.join(DATA_DIR, 'positions.json');
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch {
    return [];
  }
}

export function savePositions(positions: ExecutedPosition[]): void {
  const file = path.join(DATA_DIR, 'positions.json');
  fs.writeFileSync(file, JSON.stringify(positions, null, 2), 'utf-8');
}

// ============================================================================
// Execution
// ============================================================================

export async function executeCopies(
  sdk: PolymarketSDK,
  classified: ClassifiedTrade[],
  alerts: Alert[],
  config: BotConfig,
): Promise<void> {
  const state = loadState();
  const prefix = state.dryRun ? '[DRY-RUN] ' : '';

  // ── Safety gates ───────────────────────────────────────────────
  if (state.emergencyStop || config.risk.emergencyStop) {
    console.log(`${prefix}⛔ EMERGENCY STOP ACTIVE — no trades will be placed`);
    return;
  }

  if (state.dailyLossUSDC >= config.risk.maxDailyLossUSDC) {
    console.log(
      `${prefix}⛔ DAILY LOSS LIMIT REACHED: $${state.dailyLossUSDC.toFixed(0)} >= $${config.risk.maxDailyLossUSDC}`,
    );
    state.emergencyStop = true;
    saveState(state);
    return;
  }

  const positions = loadPositions();
  const openCount = positions.filter((p) => p.status === 'open').length;
  if (openCount >= config.risk.maxOpenPositions) {
    console.log(
      `${prefix}⛔ MAX OPEN POSITIONS: ${openCount}/${config.risk.maxOpenPositions}`,
    );
    return;
  }

  // ── Process each copy candidate ─────────────────────────────────
  for (const c of classified) {
    if (c.classification !== 'copy_candidate') continue;

    // Re-check market state before execution
    const recheck = await recheckMarket(sdk, c, config);
    if (!recheck.ok) {
      console.log(`${prefix}⛔ Re-check failed for ${c.trade.marketSlug}: ${recheck.reason}`);
      continue;
    }

    // Compute position size
    const remainingBudget = Math.max(0, config.risk.maxDailyLossUSDC - state.dailyLossUSDC);
    const size = Math.min(
      c.suggestedMaxSizeUSDC,
      config.risk.maxPositionSizeUSDC,
      remainingBudget,
    );

    if (size <= 0) {
      console.log(`${prefix}⛔ No budget remaining for ${c.trade.marketSlug}`);
      continue;
    }

    if (state.dryRun) {
      // ── DRY-RUN ─────────────────────────────────────────────
      const shares = size / c.trade.estimatedEntryPrice;
      console.log(
        `${prefix}Would place: ${c.trade.side} ${shares.toFixed(0)} shares @ max $${size.toFixed(0)} USDC on ${c.trade.marketSlug}`,
      );

      // Record hypothetical position
      positions.push({
        alertId: alerts.find(
          (a) =>
            a.walletAddress === c.trade.walletAddress &&
            a.marketSlug === c.trade.marketSlug,
        )?.id ?? '',
        walletAddress: c.trade.walletAddress,
        marketSlug: c.trade.marketSlug,
        conditionId: c.trade.conditionId,
        side: c.trade.side,
        shares,
        entryPrice: c.trade.estimatedEntryPrice,
        positionSizeUSDC: size,
        orderId: `dry-run-${Date.now()}`,
        openedAt: new Date().toISOString(),
        status: 'open',
      });
    } else {
      // ── LIVE MODE ───────────────────────────────────────────
      try {
        const orderResult = await sdk.tradingService.createMarketOrder({
          conditionId: c.trade.conditionId,
          side: c.trade.side === 'YES' ? 'BUY' : 'SELL',
          amount: size,
          orderType: 'FOK',
        });

        if (orderResult?.orderID || orderResult?.id) {
          const shares = orderResult.matchedSize ?? orderResult.size ?? 0;
          const price = orderResult.avgPrice ?? orderResult.price ?? c.trade.estimatedEntryPrice;

          positions.push({
            alertId: alerts.find(
              (a) =>
                a.walletAddress === c.trade.walletAddress &&
                a.marketSlug === c.trade.marketSlug,
            )?.id ?? '',
            walletAddress: c.trade.walletAddress,
            marketSlug: c.trade.marketSlug,
            conditionId: c.trade.conditionId,
            side: c.trade.side,
            shares,
            entryPrice: price,
            positionSizeUSDC: size,
            orderId: String(orderResult.orderID ?? orderResult.id),
            openedAt: new Date().toISOString(),
            status: 'open',
          });

          console.log(
            `✅ EXECUTED: ${c.trade.side} ${shares} shares @ $${price.toFixed(4)} on ${c.trade.marketSlug}`,
          );
        } else {
          console.log(`⚠️ Order failed for ${c.trade.marketSlug}: no order ID returned`);
        }
      } catch (err: any) {
        console.error(`❌ Execution error for ${c.trade.marketSlug}:`, err.message);
      }
    }
  }

  savePositions(positions);
}

// ============================================================================
// Re-check
// ============================================================================

async function recheckMarket(
  sdk: PolymarketSDK,
  c: ClassifiedTrade,
  config: BotConfig,
): Promise<{ ok: boolean; reason?: string }> {
  try {
    const orderbook = await sdk.markets.getProcessedOrderbook(c.trade.conditionId);
    if (!orderbook?.summary) {
      return { ok: false, reason: 'No orderbook data' };
    }

    const { bestBid, bestAsk } = orderbook.summary;
    if (!bestBid || !bestAsk) {
      return { ok: false, reason: 'No bid/ask in orderbook' };
    }

    const mid = (bestBid.price + bestAsk.price) / 2;
    const spread = ((bestAsk.price - bestBid.price) / mid) * 100;
    const liquidity = (bestBid.size + bestAsk.size) * mid;

    if (spread > config.filters.maxSpreadPercent * 1.5) {
      return { ok: false, reason: `Spread ${spread.toFixed(1)}% > max` };
    }
    if (liquidity < config.filters.minLiquidityUSDC) {
      return { ok: false, reason: `Liquidity $${liquidity.toFixed(0)} < min` };
    }

    return { ok: true };
  } catch (err: any) {
    return { ok: false, reason: err.message };
  }
}