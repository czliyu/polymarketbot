/**
 * discover.ts — Candidate Wallet Discovery
 *
 * Finds smart money wallets from Polymarket leaderboards and manual lists.
 * Uses DataApiClient / WalletService for leaderboard data.
 */

import type { PolymarketSDK } from '../../../src/index.js';
import type { BotConfig, CandidateWallet, TrackedWallet } from './types.js';
import { categorizeWallet } from './track.js';

export async function discoverWallets(
  sdk: PolymarketSDK,
  config: BotConfig,
): Promise<CandidateWallet[]> {
  const candidates: CandidateWallet[] = [];

  // 1. Fetch leaderboard from Data API (with 10s timeout)
  try {
    const timePeriod = mapLookbackToTimePeriod(config.discovery.leaderboardLookback);
    const url = `https://data-api.polymarket.com/v1/leaderboard?timePeriod=${timePeriod}&orderBy=PNL&category=OVERALL&limit=50&offset=0`;
    const resp = await withTimeout(fetch(url), 10000, 'Leaderboard fetch');
    if (!resp.ok) throw new Error(`Leaderboard API returned ${resp.status}`);
    const data = await resp.json();
    const leaderboard = Array.isArray(data) ? { entries: data } : data;

    if (leaderboard?.entries) {
      for (const entry of leaderboard.entries) {
        const pnl = extractPnL(entry);
        const tradeCount = extractTradeCount(entry);
        const winRate = extractWinRate(entry);

        if (
          pnl >= config.discovery.minLeaderboardPnL &&
          winRate >= config.discovery.minLeaderboardWinRate &&
          tradeCount >= config.discovery.minTradeCount
        ) {
          candidates.push({
            address: entry.address ?? '',
            pnl,
            winRate,
            tradeCount,
            categoryTags: [],
            discoveredAt: new Date().toISOString(),
          });
        }

        if (candidates.length >= config.discovery.maxWalletsToTrack) break;
      }
    }
  } catch (err) {
    console.error('[discover] Leaderboard fetch failed:', err);
  }

  // 2. Add manual wallets from config
  const existingAddresses = new Set(candidates.map((c) => c.address.toLowerCase()));
  for (const addr of config.manualWallets) {
    if (!existingAddresses.has(addr.toLowerCase())) {
      candidates.push({
        address: addr,
        pnl: 0,
        winRate: 0,
        tradeCount: 0,
        categoryTags: ['manual'],
        discoveredAt: new Date().toISOString(),
      });
    }
  }

  // 3. Enrich with category tags from recent positions
  for (const candidate of candidates) {
    try {
      const positions = await sdk.dataApi.getPositions(candidate.address, {
        limit: 20,
      });
      if (Array.isArray(positions)) {
        const slugs = positions
          .map((p: any) => p.conditionId ?? p.condition_id ?? '')
          .filter(Boolean);
        candidate.categoryTags = slugs;
      }
    } catch {
      // Non-critical — skip enrichment for this wallet
    }
  }

  return candidates;
}

/**
 * Convert a newly discovered candidate into a TrackedWallet.
 */
export function candidateToTracked(
  candidate: CandidateWallet,
  existing?: TrackedWallet,
): TrackedWallet {
  const category = existing?.category ?? categorizeWallet(candidate);

  return {
    address: candidate.address,
    category,
    recentPerformance: {
      pnl7d: existing?.recentPerformance.pnl7d ?? candidate.pnl,
      pnl30d: existing?.recentPerformance.pnl30d ?? candidate.pnl,
      winRate7d: existing?.recentPerformance.winRate7d ?? candidate.winRate,
      winRate30d: existing?.recentPerformance.winRate30d ?? candidate.winRate,
      tradeCount7d: existing?.recentPerformance.tradeCount7d ?? candidate.tradeCount,
      tradeCount30d: existing?.recentPerformance.tradeCount30d ?? candidate.tradeCount,
    },
    marketTypes: existing?.marketTypes ?? [],
    avgPositionSize: existing?.avgPositionSize ?? 0,
    repeatBehavior: existing?.repeatBehavior ?? 'medium',
    lastSeenAt: candidate.discoveredAt,
    addedAt: existing?.addedAt ?? candidate.discoveredAt,
  };
}

// ============================================================================
// Helpers
// ============================================================================

function mapLookbackToTimePeriod(
  lookback: string,
): 'DAY' | 'WEEK' | 'MONTH' | 'ALL' | undefined {
  switch (lookback) {
    case '1d':
      return 'DAY';
    case '1w':
      return 'WEEK';
    case '1m':
      return 'MONTH';
    default:
      return 'ALL';
  }
}

function extractPnL(entry: any): number {
  return Number(entry.pnl ?? entry.profit ?? 0);
}

function extractTradeCount(entry: any): number {
  return Number(entry.trades ?? entry.tradeCount ?? entry.volume ?? 0);
}

function extractWinRate(entry: any): number {
  // LeaderboardEntry doesn't include winRate. We use a neutral default
  // (0.6) so wallets can pass the filter; real win-rate tracking happens
  // once the wallet is in the watchlist and we have position history.
  const wr = entry.winRate ?? entry.winrate ?? 0.6;
  return Number(wr);
}

async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string,
): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timeout after ${ms}ms`)), ms);
  });
  try {
    const result = await Promise.race([promise, timeout]);
    return result;
  } finally {
    clearTimeout(timer!);
  }
}