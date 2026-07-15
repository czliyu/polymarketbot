/**
 * filter.ts — Trade Filter Pipeline
 *
 * Applies a sequence of filters to each detected trade.
 * Filters fail fast — the first failure stops further checks.
 *
 * Filter order:
 *   1. Market volume (24h)
 *   2. Spread (bid-ask / mid)
 *   3. Liquidity (best bid + best ask depth)
 *   4. Entry timing (seconds since detection)
 *   5. Market category (allowed list)
 *   6. Blocked markets (slug blacklist)
 *   7. Market cap (total volume)
 */

import type { PolymarketSDK } from '../../../src/index.js';
import type { BotConfig, DetectedTrade, FilterResult } from './types.js';

export async function filterTrades(
  sdk: PolymarketSDK,
  trades: DetectedTrade[],
  config: BotConfig,
): Promise<FilterResult[]> {
  const results: FilterResult[] = [];

  for (const trade of trades) {
    const result = await filterOne(sdk, trade, config);
    results.push(result);
  }

  return results;
}

async function filterOne(
  sdk: PolymarketSDK,
  trade: DetectedTrade,
  config: BotConfig,
): Promise<FilterResult> {
  const failures: string[] = [];
  const metrics = {
    marketVolumeUSDC: 0,
    spreadPercent: 0,
    liquidityUSDC: 0,
    entryDelaySeconds: 0,
    marketCapUSDC: 0,
  };

  // ── Fetch market data ──────────────────────────────────────────
  let market: any = null;
  try {
    // Try to fetch via Gamma API for market metadata
    const markets = await sdk.gammaApi.getMarkets({
      conditionId: trade.conditionId,
      limit: 1,
    });
    if (Array.isArray(markets) && markets.length > 0) {
      market = markets[0];
    }
  } catch {
    // Continue with null market — some filters will fail
  }

  // ── Filter 1: Market volume ────────────────────────────────────
  const volume24h = Number(market?.volume24h ?? market?.volume ?? 0);
  metrics.marketVolumeUSDC = volume24h;
  if (volume24h < config.filters.minMarketVolumeUSDC) {
    failures.push(
      `volume: ${volume24h.toFixed(0)} < ${config.filters.minMarketVolumeUSDC}`,
    );
  }

  // ── Filter 2: Spread ───────────────────────────────────────────
  let spreadPct = 0;
  let liquidity = 0;
  try {
    const orderbook = await sdk.markets.getProcessedOrderbook(trade.conditionId);
    if (orderbook?.summary) {
      const s = orderbook.summary;
      if (s.bestBid && s.bestAsk) {
        const mid = (s.bestBid.price + s.bestAsk.price) / 2;
        if (mid > 0) {
          spreadPct = ((s.bestAsk.price - s.bestBid.price) / mid) * 100;
        }
        liquidity = (s.bestBid.size + s.bestAsk.size) * (s.bestBid.price + s.bestAsk.price) / 2;
      }
    }
  } catch {
    // Can't get orderbook — skip spread/liquidity filters
  }
  metrics.spreadPercent = spreadPct;
  metrics.liquidityUSDC = liquidity;

  if (spreadPct > config.filters.maxSpreadPercent) {
    failures.push(
      `spread: ${spreadPct.toFixed(1)}% > ${config.filters.maxSpreadPercent}%`,
    );
  }

  // ── Filter 3: Liquidity ────────────────────────────────────────
  if (liquidity < config.filters.minLiquidityUSDC) {
    failures.push(
      `liquidity: $${liquidity.toFixed(0)} < $${config.filters.minLiquidityUSDC}`,
    );
  }

  // ── Filter 4: Entry timing ─────────────────────────────────────
  const entryDelay = (Date.now() - new Date(trade.detectedAt).getTime()) / 1000;
  metrics.entryDelaySeconds = entryDelay;
  if (entryDelay > config.filters.maxEntryDelaySeconds) {
    failures.push(
      `entry delay: ${entryDelay.toFixed(0)}s > ${config.filters.maxEntryDelaySeconds}s`,
    );
  }

  // ── Filter 5: Market category ──────────────────────────────────
  if (
    config.filters.allowedMarketCategories.length > 0 &&
    !config.filters.allowedMarketCategories.includes('all')
  ) {
    const slug = trade.marketSlug?.toLowerCase() ?? '';
    const matches = config.filters.allowedMarketCategories.some((cat) =>
      slug.includes(cat.toLowerCase()),
    );
    if (!matches) {
      failures.push(`category: ${trade.marketSlug} not in allowed categories`);
    }
  }

  // ── Filter 6: Blocked markets ──────────────────────────────────
  if (config.filters.blockedMarketSlugs.includes(trade.marketSlug)) {
    failures.push(`blocked: ${trade.marketSlug}`);
  }

  // ── Filter 7: Market cap ───────────────────────────────────────
  metrics.marketCapUSDC = volume24h;
  if (volume24h < config.filters.minMarketCapUSDC) {
    failures.push(
      `market cap: $${volume24h.toFixed(0)} < $${config.filters.minMarketCapUSDC}`,
    );
  }

  return {
    trade,
    passed: failures.length === 0,
    failures,
    metrics,
  };
}