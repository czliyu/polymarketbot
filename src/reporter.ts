/**
 * reporter.ts — Daily Summary
 *
 * Generates a daily summary of all alerts and positions.
 * Runs at the configured dailySummaryHourUTC.
 */

import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import type { Alert, BotConfig, ExecutedPosition } from './types.js';
import { loadAlerts } from './alerter.js';
import { loadPositions, loadState } from './executor.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ALERTS_DIR = path.resolve(__dirname, '..', 'alerts');

export function generateDailySummary(config: BotConfig): string {
  const state = loadState();
  const alerts = loadAlerts();
  const positions = loadPositions();
  const prefix = config.risk.dryRun ? '[DRY-RUN] ' : '';

  // Filter to last 24 hours
  const cutoff = Date.now() - 24 * 3600 * 1000;
  const recentAlerts = alerts.filter(
    (a) => new Date(a.timestamp).getTime() > cutoff,
  );
  const recentPositions = positions.filter(
    (p) => new Date(p.openedAt).getTime() > cutoff,
  );

  const copyCandidates = recentAlerts.filter(
    (a) => a.classification === 'copy_candidate',
  ).length;
  const executed = recentPositions.filter((p) => p.status === 'open').length;
  const skipped = recentAlerts.length - copyCandidates;

  // Top wallets by alert count
  const walletCounts = new Map<string, number>();
  for (const a of recentAlerts) {
    walletCounts.set(a.walletAddress, (walletCounts.get(a.walletAddress) ?? 0) + 1);
  }
  const topWallets = [...walletCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([address, count]) => ({ address: truncateAddress(address), count }));

  // Top markets by alert frequency
  const marketCounts = new Map<string, number>();
  for (const a of recentAlerts) {
    marketCounts.set(a.marketSlug, (marketCounts.get(a.marketSlug) ?? 0) + 1);
  }
  const topMarkets = [...marketCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([slug, count]) => ({ slug, count }));

  // PnL
  const totalPnl = recentPositions
    .filter((p) => p.status === 'closed')
    .reduce((sum, p) => sum + (p.pnlUSDC ?? 0), 0);

  const today = new Date().toISOString().slice(0, 10);

  const summary = [
    '',
    `# ${prefix}📊 DAILY SUMMARY — ${today}`,
    '',
    `| Metric | Value |`,
    `|--------|-------|`,
    `| Total alerts | ${recentAlerts.length} |`,
    `| Copy candidates | ${copyCandidates} |`,
    `| Executed (${prefix.trim()}) | ${executed} |`,
    `| Skipped | ${skipped} |`,
    '',
    '### Top Wallets',
    ...topWallets.map(
      (w) => `- \`${w.address}\` — ${w.count} alerts`,
    ),
    '',
    '### Top Markets',
    ...topMarkets.map(
      (m) => `- ${m.slug} — ${m.count} alerts`,
    ),
    '',
    `### PnL: ${prefix}$${totalPnl.toFixed(2)}`,
    `### Daily Loss: $${state.dailyLossUSDC.toFixed(2)} / $${config.risk.maxDailyLossUSDC}`,
    `### Emergency Stop: ${state.emergencyStop ? '⛔ ACTIVE' : '✅ Inactive'}`,
    '',
  ].join('\n');

  // Write to file
  const file = path.join(ALERTS_DIR, `${today}.md`);
  fs.mkdirSync(ALERTS_DIR, { recursive: true });

  if (fs.existsSync(file)) {
    fs.appendFileSync(file, summary, 'utf-8');
  } else {
    fs.writeFileSync(file, summary, 'utf-8');
  }

  return summary;
}

export function shouldRunDailySummary(config: BotConfig): boolean {
  const state = loadState();
  const now = new Date();
  const hour = config.schedule.dailySummaryHourUTC;

  // Check if we're past the summary hour and haven't run today
  if (now.getUTCHours() < hour) return false;

  if (!state.lastDailySummary) return true;

  const last = new Date(state.lastDailySummary);
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour));
  return last < today;
}

function truncateAddress(addr: string): string {
  if (!addr || addr.length < 10) return addr ?? 'unknown';
  return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
}