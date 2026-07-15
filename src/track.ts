/**
 * track.ts — Wallet Tracking & Categorization
 *
 * Maintains the watchlist, categorizes wallets by trading behavior,
 * and updates performance history.
 */

import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import type { CandidateWallet, TrackedWallet, WalletHistoryEntry, WalletPositionSnapshot } from './types.js';
import type { PolymarketSDK } from '../../../src/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '..', 'data');

// ============================================================================
// Watchlist Persistence
// ============================================================================

export function loadWatchlist(): TrackedWallet[] {
  const file = path.join(DATA_DIR, 'watchlist.json');
  try {
    const raw = fs.readFileSync(file, 'utf-8');
    return JSON.parse(raw);
  } catch {
    return [];
  }
}

export function saveWatchlist(wallets: TrackedWallet[]): void {
  const file = path.join(DATA_DIR, 'watchlist.json');
  fs.writeFileSync(file, JSON.stringify(wallets, null, 2), 'utf-8');
}

// ============================================================================
// Wallet History Persistence
// ============================================================================

export function loadWalletHistory(): Record<string, WalletHistoryEntry[]> {
  const file = path.join(DATA_DIR, 'wallet-history.json');
  try {
    const raw = fs.readFileSync(file, 'utf-8');
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

export function saveWalletHistory(history: Record<string, WalletHistoryEntry[]>): void {
  const file = path.join(DATA_DIR, 'wallet-history.json');
  fs.writeFileSync(file, JSON.stringify(history, null, 2), 'utf-8');
}

// ============================================================================
// Categorization
// ============================================================================

/**
 * Categorize a wallet based on observable behavior patterns.
 */
export function categorizeWallet(candidate: CandidateWallet): TrackedWallet['category'] {
  // Large PnL + high trade count → whale
  if (candidate.pnl > 50000 && candidate.tradeCount > 50) {
    return 'whale';
  }

  // High win rate + moderate trades → possibly insider
  if (candidate.winRate > 0.7 && candidate.tradeCount > 10) {
    return 'insider';
  }

  // High trade count + moderate win rate → momentum trader
  if (candidate.tradeCount > 30 && candidate.winRate > 0.5) {
    return 'momentum';
  }

  // Low win rate on winning trades + high PnL → contrarian
  if (candidate.winRate > 0.4 && candidate.pnl > 10000) {
    return 'contrarian';
  }

  return 'unknown';
}

// ============================================================================
// Tracking Operations
// ============================================================================

/**
 * Merge new candidates into the existing watchlist.
 * Updates existing wallets, adds new ones, prunes to maxWalletsToTrack.
 */
export function mergeWatchlist(
  existing: TrackedWallet[],
  candidates: CandidateWallet[],
  maxWallets: number,
): TrackedWallet[] {
  const map = new Map<string, TrackedWallet>();
  for (const w of existing) {
    map.set(w.address.toLowerCase(), w);
  }

  for (const c of candidates) {
    const key = c.address.toLowerCase();
    const existingWallet = map.get(key);
    const tracked: TrackedWallet = {
      address: c.address,
      category: existingWallet?.category ?? categorizeWallet(c),
      recentPerformance: {
        pnl7d: c.pnl,
        pnl30d: existingWallet?.recentPerformance.pnl30d ?? c.pnl,
        winRate7d: c.winRate,
        winRate30d: existingWallet?.recentPerformance.winRate30d ?? c.winRate,
        tradeCount7d: c.tradeCount,
        tradeCount30d: existingWallet?.recentPerformance.tradeCount30d ?? c.tradeCount,
      },
      marketTypes: existingWallet?.marketTypes ?? [],
      avgPositionSize: existingWallet?.avgPositionSize ?? 0,
      repeatBehavior: existingWallet?.repeatBehavior ?? 'medium',
      lastSeenAt: c.discoveredAt,
      addedAt: existingWallet?.addedAt ?? c.discoveredAt,
      label: existingWallet?.label,
    };
    map.set(key, tracked);
  }

  // Sort by PnL descending, keep top N
  const sorted = [...map.values()].sort(
    (a, b) => b.recentPerformance.pnl7d - a.recentPerformance.pnl7d,
  );
  return sorted.slice(0, maxWallets);
}

/**
 * Capture a position snapshot for a wallet and store it in history.
 */
export async function captureWalletSnapshot(
  sdk: PolymarketSDK,
  wallet: TrackedWallet,
  history: Record<string, WalletHistoryEntry[]>,
): Promise<WalletPositionSnapshot[]> {
  const positions: WalletPositionSnapshot[] = [];

  try {
    const raw = await sdk.dataApi.getPositions(wallet.address, {
      limit: 50,
    });

    if (Array.isArray(raw)) {
      for (const p of raw as any[]) {
        positions.push({
          conditionId: p.conditionId ?? p.condition_id ?? '',
          marketSlug: p.marketSlug ?? p.market_slug ?? p.slug ?? '',
          side: normalizeSide(p.side ?? p.outcome),
          shares: Number(p.shares ?? p.size ?? 0),
          avgPrice: Number(p.avgPrice ?? p.avg_price ?? p.averagePrice ?? 0),
          currentPrice: Number(p.currentPrice ?? p.current_price ?? p.price ?? 0),
          valueUSDC: Number(p.value ?? p.currentValue ?? p.current_value ?? 0),
          capturedAt: new Date().toISOString(),
        });
      }
    }
  } catch (err) {
    console.error(`[track] Failed to capture snapshot for ${wallet.address}:`, err);
  }

  // Store in history
  const key = wallet.address.toLowerCase();
  if (!history[key]) history[key] = [];
  history[key].push({
    walletAddress: wallet.address,
    positions,
    capturedAt: new Date().toISOString(),
  });

  // Keep only last 48 snapshots per wallet
  if (history[key].length > 48) {
    history[key] = history[key].slice(-48);
  }

  return positions;
}

/**
 * Update wallet performance metrics based on recent activity.
 */
export function updateWalletPerformance(
  wallet: TrackedWallet,
  positions: WalletPositionSnapshot[],
): TrackedWallet {
  if (positions.length === 0) return wallet;

  const totalValue = positions.reduce((sum, p) => sum + p.valueUSDC, 0);
  const avgSize = positions.length > 0 ? totalValue / positions.length : 0;

  // Detect market types from position slugs
  const marketTypes = new Set(wallet.marketTypes);
  for (const p of positions) {
    if (p.marketSlug) {
      const category = detectMarketCategory(p.marketSlug);
      if (category) marketTypes.add(category);
    }
  }

  return {
    ...wallet,
    avgPositionSize: avgSize > 0 ? avgSize : wallet.avgPositionSize,
    marketTypes: [...marketTypes],
    lastSeenAt: new Date().toISOString(),
  };
}

// ============================================================================
// Helpers
// ============================================================================

function normalizeSide(side: string): 'YES' | 'NO' {
  const s = String(side).toUpperCase().trim();
  if (s === 'YES' || s === 'Y' || s === 'LONG' || s === 'BUY') return 'YES';
  return 'NO';
}

function detectMarketCategory(slug: string): string | null {
  const lower = slug.toLowerCase();
  if (/btc|eth|bitcoin|ethereum|crypto|sol|solana|defi/i.test(lower)) return 'crypto';
  if (/trump|biden|election|senate|congress|democrat|republican|gop/i.test(lower))
    return 'politics';
  if (/nfl|nba|mlb|soccer|football|ufc|sports|super.?bowl/i.test(lower))
    return 'sports';
  if (/fed|rate|gdp|cpi|inflation|jobs/i.test(lower)) return 'macro';
  return null;
}