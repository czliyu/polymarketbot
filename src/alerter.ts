/**
 * alerter.ts — Alert Generation & Dedup
 *
 * Generates alerts for copy_candidate trades, deduplicates against
 * previous alerts, and writes both compact and detailed formats.
 */

import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import type { Alert, AlertStatus, BotConfig, ClassifiedTrade } from './types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '..', 'data');
const ALERTS_DIR = path.resolve(__dirname, '..', 'alerts');

// ============================================================================
// Persistence
// ============================================================================

export function loadAlerts(): Alert[] {
  const file = path.join(DATA_DIR, 'alerts.json');
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch {
    return [];
  }
}

export function saveAlerts(alerts: Alert[]): void {
  const file = path.join(DATA_DIR, 'alerts.json');
  // Keep only last 1000 alerts
  const trimmed = alerts.slice(-1000);
  fs.writeFileSync(file, JSON.stringify(trimmed, null, 2), 'utf-8');
}

// ============================================================================
// Dedup
// ============================================================================

function makeDedupKey(trade: ClassifiedTrade): string {
  const d = new Date(trade.trade.detectedAt);
  const dateHour = `${d.toISOString().slice(0, 13)}`;
  return `${trade.trade.walletAddress.toLowerCase()}:${trade.trade.marketSlug}:${dateHour}`;
}

function isDuplicate(alerts: Alert[], dedupKey: string, windowHours: number): boolean {
  const cutoff = Date.now() - windowHours * 3600 * 1000;
  return alerts.some(
    (a) =>
      a.dedupKey === dedupKey && new Date(a.timestamp).getTime() > cutoff,
  );
}

// ============================================================================
// Alert Generation
// ============================================================================

export function generateAlerts(
  classified: ClassifiedTrade[],
  config: BotConfig,
): Alert[] {
  const existing = loadAlerts();
  const newAlerts: Alert[] = [];

  for (const c of classified) {
    if (c.classification !== 'copy_candidate') continue;

    const dedupKey = makeDedupKey(c);
    if (isDuplicate(existing, dedupKey, config.alerts.dedupWindowHours)) {
      continue;
    }

    const alert: Alert = {
      id: `alert_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      timestamp: new Date().toISOString(),
      walletAddress: c.trade.walletAddress,
      walletCategory: c.trade.walletCategory,
      marketSlug: c.trade.marketSlug,
      marketTitle: c.trade.marketSlug,
      side: c.trade.side,
      walletEntryPrice: c.trade.estimatedEntryPrice,
      currentPrice: c.trade.estimatedEntryPrice,
      liquidity: liquidityLabel(c.filterResult.metrics.liquidityUSDC),
      spread: c.filterResult.metrics.spreadPercent,
      walletSizeUSDC: c.trade.estimatedValueUSDC,
      score: c.score,
      classification: c.classification,
      thesis: c.thesis,
      risk: c.risk,
      invalidationTrigger: c.invalidationTrigger,
      suggestedMaxSizeUSDC: c.suggestedMaxSizeUSDC,
      status: 'alerted',
      dedupKey,
    };

    newAlerts.push(alert);
    existing.push(alert);
  }

  saveAlerts(existing);
  return newAlerts;
}

// ============================================================================
// Output
// ============================================================================

export function outputAlerts(alerts: Alert[], config: BotConfig, dryRun: boolean): void {
  if (alerts.length === 0) return;

  const prefix = dryRun ? '[DRY-RUN] ' : '';

  for (const alert of alerts) {
    const isUrgent = alert.score >= config.alerts.minScoreForUrgent;

    if (config.alerts.consoleOutput) {
      if (isUrgent) {
        console.log(formatDetailedAlert(alert, prefix));
      } else {
        console.log(formatCompactAlert(alert, prefix));
      }
    }

    if (config.alerts.markdownLog) {
      appendToMarkdownLog(alert, prefix, isUrgent);
    }
  }
}

function formatCompactAlert(alert: Alert, prefix: string): string {
  return [
    `${prefix}SMART MONEY COPY TRADE ALERT`,
    `Wallet:        ${truncateAddress(alert.walletAddress)}`,
    `Market:        ${alert.marketTitle}`,
    `Side:          ${alert.side}`,
    `Wallet entry:  ${formatPrice(alert.walletEntryPrice)}`,
    `Current price: ${formatPrice(alert.currentPrice)}`,
    `Liquidity:     ${alert.liquidity}`,
    `Spread:        ${alert.spread.toFixed(1)}%`,
    `Status:        ${alert.classification}`,
    `Why it matters: ${alert.thesis}`,
    `Risk:           ${alert.risk}`,
    `Action:         preview only, human confirmation required`,
    `Score:          ${alert.score.toFixed(1)}/10`,
    `Time:           ${alert.timestamp}`,
    `──`,
  ].join('\n');
}

function formatDetailedAlert(alert: Alert, prefix: string): string {
  const wr = alert.walletCategory;
  return [
    `${prefix}⚠️ URGENT COPY CANDIDATE — Score ${alert.score.toFixed(1)}/10`,
    `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
    `Wallet:    ${truncateAddress(alert.walletAddress)} (${wr})`,
    `Market:    ${alert.marketTitle}`,
    `Side:      ${alert.side} @ ${formatPrice(alert.walletEntryPrice)}`,
    `Size:      $${alert.walletSizeUSDC.toFixed(0)} USDC`,
    `Thesis:    ${alert.thesis}`,
    `Risk:      ${alert.risk}`,
    `Invalidate if: ${alert.invalidationTrigger}`,
    `Suggested: Max $${alert.suggestedMaxSizeUSDC.toFixed(0)} USDC`,
    `Time:      ${alert.timestamp}`,
    `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
  ].join('\n');
}

function appendToMarkdownLog(alert: Alert, prefix: string, urgent: boolean): void {
  const today = new Date().toISOString().slice(0, 10);
  const file = path.join(ALERTS_DIR, `${today}.md`);
  fs.mkdirSync(ALERTS_DIR, { recursive: true });

  const header = urgent ? '### ⚠️ URGENT' : '### 📋 COPY CANDIDATE';
  const entry = [
    '',
    `${header}`,
    '',
    `- **Wallet:** \`${truncateAddress(alert.walletAddress)}\` (${alert.walletCategory})`,
    `- **Market:** ${alert.marketTitle}`,
    `- **Side:** ${alert.side}`,
    `- **Wallet entry:** ${formatPrice(alert.walletEntryPrice)}`,
    `- **Current price:** ${formatPrice(alert.currentPrice)}`,
    `- **Liquidity:** ${alert.liquidity}`,
    `- **Spread:** ${alert.spread.toFixed(1)}%`,
    `- **Score:** ${alert.score.toFixed(1)}/10`,
    `- **Thesis:** ${alert.thesis}`,
    `- **Risk:** ${alert.risk}`,
    `- **Invalidate if:** ${alert.invalidationTrigger}`,
    `- **Suggested:** $${alert.suggestedMaxSizeUSDC.toFixed(0)} USDC`,
    `- **Time:** ${alert.timestamp}`,
    `- **Status:** ${alert.status}`,
    `- **Prefix:** ${prefix.trim()}`,
    '',
  ].join('\n');

  // Append or create
  if (fs.existsSync(file)) {
    fs.appendFileSync(file, entry, 'utf-8');
  } else {
    fs.writeFileSync(file, `# ${prefix}Copy Trade Alerts — ${today}\n${entry}`, 'utf-8');
  }
}

// ============================================================================
// Helpers
// ============================================================================

function truncateAddress(addr: string): string {
  if (!addr || addr.length < 10) return addr ?? 'unknown';
  return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
}

function formatPrice(price: number): string {
  return `${(price * 100).toFixed(0)}c`;
}

function liquidityLabel(usdc: number): Alert['liquidity'] {
  if (usdc > 20000) return 'excellent';
  if (usdc > 5000) return 'good';
  if (usdc > 2000) return 'thin';
  return 'poor';
}