/**
 * polymarket-bot — Shared Types
 *
 * All type definitions for the smart money copy trading agent.
 */

// ============================================================================
// Configuration
// ============================================================================

export interface ScheduleConfig {
  /** How often to refresh the wallet leaderboard (minutes) */
  discoveryIntervalMinutes: number;
  /** How often to poll tracked wallets for new trades (seconds) */
  tradePollIntervalSeconds: number;
  /** UTC hour to emit the daily summary */
  dailySummaryHourUTC: number;
}

export interface DiscoveryConfig {
  /** Leaderboard time window: "1d" | "1w" | "1m" | "all" */
  leaderboardLookback: string;
  /** Minimum PnL in USDC for a wallet to qualify */
  minLeaderboardPnL: number;
  /** Minimum win rate (0-1) */
  minLeaderboardWinRate: number;
  /** Minimum number of trades placed */
  minTradeCount: number;
  /** Hard cap on tracked wallets */
  maxWalletsToTrack: number;
}

export interface FilterConfig {
  /** Minimum 24h market volume in USDC */
  minMarketVolumeUSDC: number;
  /** Maximum bid-ask spread as percentage of mid-price */
  maxSpreadPercent: number;
  /** Minimum combined depth of best bid + best ask in USDC */
  minLiquidityUSDC: number;
  /** Maximum seconds since wallet's trade was detected before we consider ourselves late */
  maxEntryDelaySeconds: number;
  /** Minimum market cap (total volume) in USDC */
  minMarketCapUSDC: number;
  /** Market slugs to never trade */
  blockedMarketSlugs: string[];
  /** Market categories to allow: "all" or specific tags */
  allowedMarketCategories: string[];
}

export interface RiskConfig {
  /** When true, no orders are placed — alerts only */
  dryRun: boolean;
  /** Hard cap on any single position in USDC */
  maxPositionSizeUSDC: number;
  /** Maximum cumulative daily loss before emergency stop */
  maxDailyLossUSDC: number;
  /** Maximum number of simultaneous open positions */
  maxOpenPositions: number;
  /** Maximum position size as % of market volume */
  maxPositionPerMarketPercent: number;
  /** Emergency stop — set to true to halt all trading immediately */
  emergencyStop: boolean;
}

export interface AlertConfig {
  /** Hours before the same wallet+market combo can re-alert */
  dedupWindowHours: number;
  /** Minimum score (0-10) to trigger an urgent alert */
  minScoreForUrgent: number;
  /** Print alerts to stdout */
  consoleOutput: boolean;
  /** Write alerts to markdown log */
  markdownLog: boolean;
}

export interface BotConfig {
  schedule: ScheduleConfig;
  discovery: DiscoveryConfig;
  filters: FilterConfig;
  risk: RiskConfig;
  alerts: AlertConfig;
  /** Manually added wallet addresses to always track */
  manualWallets: string[];
}

// ============================================================================
// Wallet
// ============================================================================

export type WalletCategory = 'whale' | 'insider' | 'momentum' | 'contrarian' | 'unknown';

export interface WalletPerformance {
  pnl7d: number;
  pnl30d: number;
  winRate7d: number;
  winRate30d: number;
  tradeCount7d: number;
  tradeCount30d: number;
}

export interface TrackedWallet {
  address: string;
  category: WalletCategory;
  recentPerformance: WalletPerformance;
  /** Market categories this wallet trades most (e.g. ["crypto", "politics"]) */
  marketTypes: string[];
  /** Mean USDC position size across recent trades */
  avgPositionSize: number;
  /** How often they re-enter the same market slug */
  repeatBehavior: 'high' | 'medium' | 'low';
  /** ISO timestamp of most recent activity */
  lastSeenAt: string;
  /** ISO timestamp when this wallet was added to the watchlist */
  addedAt: string;
  /** Human-readable label (optional) */
  label?: string;
}

export interface CandidateWallet {
  address: string;
  pnl: number;
  winRate: number;
  tradeCount: number;
  categoryTags: string[];
  discoveredAt: string;
}

// ============================================================================
// Positions & Activity
// ============================================================================

export interface WalletPositionSnapshot {
  conditionId: string;
  marketSlug: string;
  side: 'YES' | 'NO';
  /** Number of shares held */
  shares: number;
  /** Average entry price in USDC */
  avgPrice: number;
  /** Current market price in USDC */
  currentPrice: number;
  /** Position value in USDC */
  valueUSDC: number;
  /** ISO timestamp of this snapshot */
  capturedAt: string;
}

export interface WalletHistoryEntry {
  walletAddress: string;
  positions: WalletPositionSnapshot[];
  capturedAt: string;
}

// ============================================================================
// Detection
// ============================================================================

export type DiffType = 'new' | 'increased' | 'decreased' | 'closed' | 'side_switch';

export interface PositionDiff {
  walletAddress: string;
  conditionId: string;
  marketSlug: string;
  side: 'YES' | 'NO';
  diffType: DiffType;
  /** Previous share count (0 for new positions) */
  previousShares: number;
  /** Current share count */
  currentShares: number;
  /** Estimated entry price at detection time */
  estimatedEntryPrice: number;
  /** Estimated USDC value of the change */
  estimatedValueUSDC: number;
  detectedAt: string;
}

export interface DetectedTrade extends PositionDiff {
  walletCategory: WalletCategory;
  walletPerformance: WalletPerformance;
  walletAvgPositionSize: number;
}

// ============================================================================
// Filtering & Classification
// ============================================================================

export interface FilterResult {
  trade: DetectedTrade;
  passed: boolean;
  failures: string[];
  metrics: {
    marketVolumeUSDC: number;
    spreadPercent: number;
    liquidityUSDC: number;
    entryDelaySeconds: number;
    marketCapUSDC: number;
  };
}

export type Classification = 'copy_candidate' | 'watchlist' | 'skip';

export interface ClassifiedTrade {
  trade: DetectedTrade;
  filterResult: FilterResult;
  classification: Classification;
  score: number;
  scoreBreakdown: {
    walletQuality: number;
    walletRecency: number;
    positionConviction: number;
    marketMomentum: number;
    liquidityDepth: number;
    entryPriceVsCurrent: number;
  };
  thesis: string;
  risk: string;
  invalidationTrigger: string;
  suggestedMaxSizeUSDC: number;
}

// ============================================================================
// Alerts
// ============================================================================

export type AlertStatus = 'alerted' | 'executed' | 'dismissed';

export interface Alert {
  id: string;
  timestamp: string;
  walletAddress: string;
  walletCategory: WalletCategory;
  marketSlug: string;
  marketTitle: string;
  side: 'YES' | 'NO';
  walletEntryPrice: number;
  currentPrice: number;
  liquidity: 'excellent' | 'good' | 'thin' | 'poor';
  spread: number;
  walletSizeUSDC: number;
  score: number;
  classification: Classification;
  thesis: string;
  risk: string;
  invalidationTrigger: string;
  suggestedMaxSizeUSDC: number;
  status: AlertStatus;
  /** Dedup key: wallet:marketSlug:dateHour */
  dedupKey: string;
}

// ============================================================================
// Execution
// ============================================================================

export interface ExecutedPosition {
  alertId: string;
  walletAddress: string;
  marketSlug: string;
  conditionId: string;
  side: 'YES' | 'NO';
  shares: number;
  entryPrice: number;
  positionSizeUSDC: number;
  orderId: string;
  openedAt: string;
  closedAt?: string;
  closePrice?: number;
  pnlUSDC?: number;
  status: 'open' | 'closed';
}

// ============================================================================
// Agent State
// ============================================================================

export interface AgentState {
  lastDiscoveryRun: string | null;
  lastTradePoll: string | null;
  lastDailySummary: string | null;
  dailyPnlUSDC: number;
  dailyLossUSDC: number;
  emergencyStop: boolean;
  dryRun: boolean;
}

// ============================================================================
// Daily Summary
// ============================================================================

export interface DailySummary {
  date: string;
  totalAlerts: number;
  copyCandidates: number;
  executed: number;
  skipped: number;
  topWallets: { address: string; pnlContribution: number }[];
  topMarkets: { slug: string; alertCount: number }[];
  totalPnlUSDC: number;
  dryRun: boolean;
}