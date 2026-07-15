/**
 * detect.ts — New Trade Detection
 *
 * Polls tracked wallets for new positions and detects changes vs previous snapshots.
 * A "new trade" is: new position, >20% increase, decrease, or side switch.
 */

import type { PolymarketSDK } from '../../../src/index.js';
import type {
  BotConfig,
  DetectedTrade,
  PositionDiff,
  TrackedWallet,
  WalletPositionSnapshot,
} from './types.js';
import { captureWalletSnapshot } from './track.js';

/**
 * Detect trades for all tracked wallets by comparing current positions
 * against the previous snapshot.
 */
export async function detectTrades(
  sdk: PolymarketSDK,
  wallets: TrackedWallet[],
  history: Record<string, any>,
  config: BotConfig,
): Promise<DetectedTrade[]> {
  const detected: DetectedTrade[] = [];

  for (const wallet of wallets) {
    try {
      const current = await captureWalletSnapshot(sdk, wallet, history);
      const previous = getPreviousSnapshot(wallet.address, history);

      const diffs = computePositionDiffs(wallet.address, previous, current);

      for (const diff of diffs) {
        // Only report new/increased/side_switch as actionable trades
        if (diff.diffType === 'new' || diff.diffType === 'increased' || diff.diffType === 'side_switch') {
          detected.push({
            ...diff,
            walletCategory: wallet.category,
            walletPerformance: wallet.recentPerformance,
            walletAvgPositionSize: wallet.avgPositionSize,
          });
        }
      }
    } catch (err) {
      console.error(`[detect] Error processing wallet ${wallet.address}:`, err);
    }
  }

  return detected;
}

/**
 * Get the most recent snapshot for a wallet.
 */
function getPreviousSnapshot(
  address: string,
  history: Record<string, any[]>,
): WalletPositionSnapshot[] {
  const entries = history[address.toLowerCase()];
  if (!entries || entries.length < 2) return [];
  // Second-to-last entry is the "previous" snapshot
  return entries[entries.length - 2]?.positions ?? [];
}

/**
 * Compare current positions against previous snapshot to find diffs.
 */
export function computePositionDiffs(
  walletAddress: string,
  previous: WalletPositionSnapshot[],
  current: WalletPositionSnapshot[],
): PositionDiff[] {
  const diffs: PositionDiff[] = [];
  const now = new Date().toISOString();

  const prevMap = new Map<string, WalletPositionSnapshot>();
  for (const p of previous) {
    prevMap.set(positionKey(p), p);
  }

  const currMap = new Map<string, WalletPositionSnapshot>();
  for (const p of current) {
    currMap.set(positionKey(p), p);
  }

  // Check for new or changed positions
  for (const [key, curr] of currMap) {
    const prev = prevMap.get(key);

    if (!prev) {
      // New position
      diffs.push({
        walletAddress,
        conditionId: curr.conditionId,
        marketSlug: curr.marketSlug,
        side: curr.side,
        diffType: 'new',
        previousShares: 0,
        currentShares: curr.shares,
        estimatedEntryPrice: curr.avgPrice,
        estimatedValueUSDC: curr.valueUSDC,
        detectedAt: now,
      });
    } else {
      const changePct = prev.shares > 0 ? (curr.shares - prev.shares) / prev.shares : 0;
      if (changePct > 0.2) {
        // Increased by more than 20%
        diffs.push({
          walletAddress,
          conditionId: curr.conditionId,
          marketSlug: curr.marketSlug,
          side: curr.side,
          diffType: 'increased',
          previousShares: prev.shares,
          currentShares: curr.shares,
          estimatedEntryPrice: curr.avgPrice,
          estimatedValueUSDC: curr.valueUSDC - prev.valueUSDC,
          detectedAt: now,
        });
      } else if (changePct < -0.2) {
        // Decreased by more than 20%
        diffs.push({
          walletAddress,
          conditionId: curr.conditionId,
          marketSlug: curr.marketSlug,
          side: curr.side,
          diffType: 'decreased',
          previousShares: prev.shares,
          currentShares: curr.shares,
          estimatedEntryPrice: curr.avgPrice,
          estimatedValueUSDC: prev.valueUSDC - curr.valueUSDC,
          detectedAt: now,
        });
      }
    }
  }

  // Check for side switches (YES → NO or NO → YES on same market)
  for (const [key, prev] of prevMap) {
    const oppositeSide = prev.side === 'YES' ? 'NO' : 'YES';
    const oppositeKey = `${prev.conditionId}:${oppositeSide}`;
    const oppositeCurr = currMap.get(oppositeKey);

    if (oppositeCurr && !currMap.has(key)) {
      diffs.push({
        walletAddress,
        conditionId: prev.conditionId,
        marketSlug: prev.marketSlug,
        side: oppositeCurr.side,
        diffType: 'side_switch',
        previousShares: prev.shares,
        currentShares: oppositeCurr.shares,
        estimatedEntryPrice: oppositeCurr.avgPrice,
        estimatedValueUSDC: oppositeCurr.valueUSDC,
        detectedAt: now,
      });
    }
  }

  // Check for closed positions
  for (const [key, prev] of prevMap) {
    if (!currMap.has(key)) {
      diffs.push({
        walletAddress,
        conditionId: prev.conditionId,
        marketSlug: prev.marketSlug,
        side: prev.side,
        diffType: 'closed',
        previousShares: prev.shares,
        currentShares: 0,
        estimatedEntryPrice: prev.currentPrice,
        estimatedValueUSDC: prev.valueUSDC,
        detectedAt: now,
      });
    }
  }

  return diffs;
}

function positionKey(p: WalletPositionSnapshot): string {
  return `${p.conditionId}:${p.side}`;
}