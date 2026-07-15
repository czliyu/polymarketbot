/**
 * classify.ts — Opportunity Classification
 *
 * Scores each filtered trade on a 0-10 scale using 6 factors.
 * Classification buckets:
 *   - 7-10: copy_candidate — alert immediately
 *   - 4-6:  watchlist — log for monitoring, no alert
 *   - 0-3:  skip — silently discard
 */

import type {
  BotConfig,
  ClassifiedTrade,
  FilterResult,
  WalletCategory,
} from './types.js';

/** Factor weights (must sum to 1.0) */
const WEIGHTS = {
  walletQuality: 0.3,
  walletRecency: 0.15,
  positionConviction: 0.2,
  marketMomentum: 0.15,
  liquidityDepth: 0.1,
  entryPriceVsCurrent: 0.1,
};

export function classifyTrades(
  results: FilterResult[],
  config: BotConfig,
): ClassifiedTrade[] {
  const classified: ClassifiedTrade[] = [];

  for (const result of results) {
    if (!result.passed) {
      classified.push(skipResult(result, 'Filters failed: ' + result.failures.join('; ')));
      continue;
    }

    const breakdown = computeScoreBreakdown(result);
    const totalScore = weightedSum(breakdown);

    let classification: ClassifiedTrade['classification'];
    if (totalScore >= 7) {
      classification = 'copy_candidate';
    } else if (totalScore >= 4) {
      classification = 'watchlist';
    } else {
      classification = 'skip';
    }

    const { thesis, risk, invalidation } = generateThesisAndRisk(result, totalScore);
    const suggestedSize = computeSuggestedSize(result, config);

    classified.push({
      trade: result.trade,
      filterResult: result,
      classification,
      score: totalScore,
      scoreBreakdown: breakdown,
      thesis,
      risk,
      invalidationTrigger: invalidation,
      suggestedMaxSizeUSDC: suggestedSize,
    });
  }

  return classified;
}

// ============================================================================
// Scoring
// ============================================================================

function computeScoreBreakdown(r: FilterResult) {
  const { trade, metrics } = r;

  // 1. Wallet quality (30% weight)
  const walletQuality = scoreWalletQuality(
    trade.walletCategory,
    trade.walletPerformance.winRate7d,
    trade.walletPerformance.pnl7d,
  );

  // 2. Wallet recency (15% weight)
  const hoursSinceLastSeen =
    (Date.now() - new Date(trade.detectedAt).getTime()) / 3600000;
  const walletRecency = hoursSinceLastSeen < 1 ? 10 : hoursSinceLastSeen < 6 ? 7 : hoursSinceLastSeen < 24 ? 4 : 1;

  // 3. Position conviction (20% weight)
  const convictionRatio =
    trade.walletAvgPositionSize > 0
      ? trade.estimatedValueUSDC / trade.walletAvgPositionSize
      : 1;
  const positionConviction = clamp(convictionRatio * 5, 0, 10);

  // 4. Market momentum (15% weight)
  // Higher score when spread is tight (liquid market with price discovery)
  const marketMomentum =
    metrics.spreadPercent < 0.5
      ? 10
      : metrics.spreadPercent < 1
        ? 8
        : metrics.spreadPercent < 2
          ? 5
          : 2;

  // 5. Liquidity depth (10% weight)
  const liquidityDepth =
    metrics.liquidityUSDC > 10000
      ? 10
      : metrics.liquidityUSDC > 5000
        ? 7
        : metrics.liquidityUSDC > 2000
          ? 4
          : 1;

  // 6. Entry price vs current (10% weight)
  const entryDelay = metrics.entryDelaySeconds;
  const entryPriceVsCurrent = entryDelay < 30 ? 10 : entryDelay < 60 ? 7 : entryDelay < 120 ? 4 : 1;

  return {
    walletQuality,
    walletRecency,
    positionConviction,
    marketMomentum,
    liquidityDepth,
    entryPriceVsCurrent,
  };
}

function weightedSum(breakdown: Record<string, number>): number {
  return (
    breakdown.walletQuality * WEIGHTS.walletQuality +
    breakdown.walletRecency * WEIGHTS.walletRecency +
    breakdown.positionConviction * WEIGHTS.positionConviction +
    breakdown.marketMomentum * WEIGHTS.marketMomentum +
    breakdown.liquidityDepth * WEIGHTS.liquidityDepth +
    breakdown.entryPriceVsCurrent * WEIGHTS.entryPriceVsCurrent
  );
}

function scoreWalletQuality(
  category: WalletCategory,
  winRate: number,
  pnl: number,
): number {
  let score = 5;

  // Category bonus
  if (category === 'insider') score += 2;
  else if (category === 'whale') score += 1;
  else if (category === 'momentum') score += 0.5;
  else if (category === 'unknown') score -= 2;

  // Win rate bonus
  if (winRate > 0.7) score += 2;
  else if (winRate > 0.6) score += 1;
  else if (winRate < 0.45) score -= 2;

  // PnL bonus
  if (pnl > 100000) score += 2;
  else if (pnl > 50000) score += 1.5;
  else if (pnl > 10000) score += 1;
  else if (pnl < 1000) score -= 1;

  return clamp(score, 0, 10);
}

// ============================================================================
// Thesis & Risk Generation
// ============================================================================

function generateThesisAndRisk(
  r: FilterResult,
  score: number,
): { thesis: string; risk: string; invalidation: string } {
  const { trade, metrics } = r;
  const catLabel = categoryLabel(trade.walletCategory);
  const winRate = (trade.walletPerformance.winRate7d * 100).toFixed(0);
  const pnl = trade.walletPerformance.pnl7d.toFixed(0);

  const thesis =
    `${catLabel} wallet (${winRate}% WR, +$${pnl} PnL) opened a ` +
    `${trade.side} position on "${trade.marketSlug || trade.conditionId}" ` +
    `worth ~$${trade.estimatedValueUSDC.toFixed(0)}. ` +
    `Spread is ${metrics.spreadPercent.toFixed(1)}% with ` +
    `$${metrics.liquidityUSDC.toFixed(0)} liquidity. ` +
    `Entry delay: ${metrics.entryDelaySeconds.toFixed(0)}s.`;

  const risk =
    trade.walletCategory === 'unknown'
      ? 'Wallet category is unverified — behavior may be inconsistent. '
      : '' +
        (metrics.spreadPercent > 2
          ? 'Wide spread increases slippage risk. '
          : '') +
        (metrics.liquidityUSDC < 5000
          ? 'Thin liquidity may cause exit difficulty. '
          : '') +
        'Market may resolve against the assumed catalyst.';

  const invalidation =
    metrics.spreadPercent > 2
      ? `Spread widens >${(metrics.spreadPercent * 1.5).toFixed(1)}%`
      : `Price moves >${(metrics.spreadPercent * 2).toFixed(1)}% against entry`;

  return { thesis, risk: risk || 'Standard binary event risk.', invalidation };
}

function categoryLabel(c: WalletCategory): string {
  switch (c) {
    case 'whale':
      return 'Whale';
    case 'insider':
      return 'Insider';
    case 'momentum':
      return 'Momentum';
    case 'contrarian':
      return 'Contrarian';
    default:
      return 'Unknown';
  }
}

// ============================================================================
// Size Calculation
// ============================================================================

function computeSuggestedSize(r: FilterResult, config: BotConfig): number {
  // Start with a fraction of the wallet's position
  const followSize = r.trade.estimatedValueUSDC * 0.05;

  // Cap at user's max position size
  const capped = Math.min(followSize, config.risk.maxPositionSizeUSDC);

  // Ensure minimum reasonable size
  return Math.max(capped, 5);
}

// ============================================================================
// Helpers
// ============================================================================

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function skipResult(
  result: FilterResult,
  reason: string,
): ClassifiedTrade {
  return {
    trade: result.trade,
    filterResult: result,
    classification: 'skip',
    score: 0,
    scoreBreakdown: {
      walletQuality: 0,
      walletRecency: 0,
      positionConviction: 0,
      marketMomentum: 0,
      liquidityDepth: 0,
      entryPriceVsCurrent: 0,
    },
    thesis: reason,
    risk: '',
    invalidationTrigger: '',
    suggestedMaxSizeUSDC: 0,
  };
}