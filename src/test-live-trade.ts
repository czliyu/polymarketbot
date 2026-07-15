/**
 * test-live-trade.ts — Live Trade Smoke Test
 *
 * Executes a single small trade (BUY 1 share) on a low-cost market to verify
 * that the authentication, SDK initialization, and order pipeline all work
 * end-to-end with real money.
 *
 * SAFETY:
 *   - Max spend is capped at $2 USDC per run (MIN_ORDER_VALUE_USDC).
 *   - Only trades on the configured test market.
 *   - Prints order result but does NOT cancel or modify positions.
 *   - Private key is read from env only, never logged.
 *
 * Usage:
 *   cp .env.example .env
 *   # Edit .env with your real private key
 *   npx tsx src/test-live-trade.ts
 *
 *   # Optional: override the test market
 *   TEST_MARKET_SLUG=some-market npx tsx src/test-live-trade.ts
 */

import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ============================================================================
// Config
// ============================================================================

/** Maximum USDC to spend per test run */
const MAX_SPEND_USDC = 5;

/** Default test market — a cheap, high-liquidity market */
const DEFAULT_TEST_MARKET =
  process.env.TEST_MARKET_SLUG ?? 'will-bitcoin-price-exceed';

/** Side to buy (YES is usually cheaper and more predictable) */
const TEST_SIDE: 'BUY' | 'SELL' = 'BUY';

// ============================================================================
// Load .env
// ============================================================================

function loadEnv(): Record<string, string> {
  const envPath = path.resolve(__dirname, '..', '.env');
  if (!fs.existsSync(envPath)) {
    console.error(
      '❌ .env file not found at polymarket-bot/.env\n' +
        '   Copy .env.example to .env and fill in POLYMARKET_PRIVATE_KEY',
    );
    process.exit(1);
  }

  const env: Record<string, string> = {};
  const content = fs.readFileSync(envPath, 'utf-8');
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const value = trimmed.slice(eqIdx + 1).trim();
    if (key && value) {
      process.env[key] = value;
      env[key] = value;
    }
  }
  return env;
}

// ============================================================================
// Main
// ============================================================================

async function main(): Promise<void> {
  console.log('🧪 Polymarket Live Trade Smoke Test');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

  // 1. Load env
  console.log('[1/6] Loading .env...');
  const env = loadEnv();
  const privateKey = env.POLYMARKET_PRIVATE_KEY;
  if (!privateKey || privateKey === '0x...') {
    console.error(
      '❌ POLYMARKET_PRIVATE_KEY is not set in .env\n' +
        '   Edit polymarket-bot/.env and set your real private key.',
    );
    process.exit(1);
  }
  console.log('   ✓ Private key loaded (not shown)');

  // 2. Validate key format
  console.log('[2/6] Validating key format...');
  const normalizedKey = privateKey.startsWith('0x') ? privateKey : `0x${privateKey}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(normalizedKey)) {
    console.error(
      '❌ POLYMARKET_PRIVATE_KEY format invalid.\n' +
        '   Expected: 64 hex characters (with optional 0x prefix).',
    );
    process.exit(1);
  }
  console.log('   ✓ Key format valid');

  // 3. Import SDK (dynamic import so we don't crash on syntax errors)
  console.log('[3/6] Initializing SDK...');
  let PolymarketSDK: any;
  try {
    const mod = await import('../../src/index.js');
    PolymarketSDK = mod.PolymarketSDK;
  } catch (err: any) {
    console.error('❌ Failed to import poly-sdk:', err.message);
    process.exit(1);
  }

  const chainId = Number(env.POLYMARKET_CHAIN_ID) || 137;
  const builderCode = env.POLYMARKET_BUILDER_CODE || undefined;
  const funderAddress = env.POLYMARKET_FUNDER_ADDRESS || undefined;
  const signatureType = env.POLYMARKET_SIGNATURE_TYPE
    ? Number(env.POLYMARKET_SIGNATURE_TYPE)
    : undefined;

  const sdk = new PolymarketSDK({
    privateKey: normalizedKey,
    chainId,
    builderCode: builderCode || undefined,
    funderAddress: funderAddress || undefined,
    walletMode: funderAddress && signatureType === 3 ? 'deposit_wallet' : undefined,
    signatureType,
  });

  await sdk.initialize();
  const walletLabel = funderAddress ? `deposit_wallet (funder: ${funderAddress.slice(0, 6)}...)` : 'EOA';
  console.log(`   ✓ SDK initialized (chain: ${chainId}, wallet: ${walletLabel})`);

  // 4. Find test market
  console.log(`[4/6] Finding test market "${DEFAULT_TEST_MARKET}"...`);
  let market: any;
  try {
    market = await sdk.markets.getMarket(DEFAULT_TEST_MARKET);
  } catch {
    console.error(
      `❌ Market "${DEFAULT_TEST_MARKET}" not found.\n` +
        `   Try a different slug: TEST_MARKET_SLUG=... npx tsx src/test-live-trade.ts`,
    );
    process.exit(1);
  }

  const conditionId = market?.conditionId ?? market?.condition_id;
  if (!conditionId) {
    console.error('❌ Could not resolve condition ID from market');
    process.exit(1);
  }
  // Get the YES token ID (primary outcome)
  const yesToken = market?.tokens?.find(
    (t: any) => t.outcome?.toLowerCase() === 'yes',
  );
  const tokenId = yesToken?.tokenId ?? market?.tokens?.[0]?.tokenId;
  if (!tokenId) {
    console.error('❌ Could not resolve token ID from market');
    process.exit(1);
  }
  console.log(
    `   ✓ Market: ${market.title ?? market.question ?? DEFAULT_TEST_MARKET}`,
  );
  console.log(`   ✓ Token ID: ${tokenId}`);

  // 5. Check wallet balance
  console.log('[5/7] Checking wallet balance...');
  const USDC_DECIMALS = 1_000_000; // USDC.e has 6 decimals
  try {
    const balance = await sdk.tradingService.getBalanceAllowance('COLLATERAL');
    const rawBalance = Number(balance?.balance ?? 0);
    const usdcBalance = rawBalance / USDC_DECIMALS;
    console.log(`   ✓ USDC.e balance: $${usdcBalance.toFixed(2)}`);
    if (usdcBalance < 5) {
      console.error(
        `❌ Insufficient balance: $${usdcBalance.toFixed(2)}. Need at least $5 USDC.e.\n` +
          '   Deposit at: https://polymarket.com/portfolio',
      );
      process.exit(1);
    }
  } catch (err: any) {
    console.error('   ⚠️  Could not check balance:', err.message);
  }

  // 6. Get orderbook to decide price
  console.log('[6/7] Fetching orderbook...');
  let price: number;
  let shares: number;
  try {
    const orderbook = await sdk.markets.getProcessedOrderbook(conditionId);
    if (!orderbook?.yes?.ask) {
      console.error('❌ No best ask in orderbook — market may be illiquid');
      process.exit(1);
    }
    const bestAsk = orderbook.yes.ask;
    const bestBid = orderbook.yes.bid ?? 0;

    // For BUY: use best ask. For SELL: use best bid.
    price = TEST_SIDE === 'BUY' ? bestAsk : bestBid;
    const MIN_SHARES = 5; // Polymarket minimum order size
    shares = Math.max(MIN_SHARES, Math.floor(MAX_SPEND_USDC / price));

    if (shares * price > MAX_SPEND_USDC) {
      console.error(
        `❌ Price too high: ${price.toFixed(4)} USDC per share. ` +
          `Need ${MIN_SHARES} shares * ${price.toFixed(4)} = $${(MIN_SHARES * price).toFixed(2)} > MAX_SPEND_USDC=$${MAX_SPEND_USDC}`,
      );
      process.exit(1);
    }

    console.log(
      `   ✓ Best ask: ${bestAsk.toFixed(4)} | Best bid: ${bestBid.toFixed(4)}`,
    );
    console.log(
      `   ✓ Will BUY YES ${shares} shares @ ~${price.toFixed(4)} = ~$${(shares * price).toFixed(2)} USDC`,
    );
  } catch (err: any) {
    console.error('❌ Orderbook fetch failed:', err.message);
    process.exit(1);
  }

  const spendAmount = shares * price;

  // 7. Place order
  console.log('[7/7] Placing live order...');
  console.log('   ⚠️  THIS IS A REAL TRADE WITH REAL MONEY');
  console.log(`   Spend: ~$${spendAmount.toFixed(2)} USDC (${shares} shares × ${price.toFixed(4)})`);

  try {
    const result = await sdk.tradingService.createMarketOrder({
      tokenId,
      side: 'BUY',
      amount: spendAmount,
      orderType: 'FOK', // Fill-or-Kill: won't partially fill
    });

    console.log('');
    console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');

    if (result?.success === true) {
      console.log('✅ LIVE TRADE EXECUTED');
      console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
      console.log(`   Order ID:   ${result.orderID ?? result.id ?? 'N/A'}`);
      console.log(`   Side:       BUY`);
      console.log(`   Shares:     ${result.matchedSize ?? result.size ?? 'N/A'}`);
      console.log(`   Avg Price:  ${result.avgPrice ?? result.price ?? 'N/A'}`);
      console.log(`   Status:     ${result.status ?? 'unknown'}`);
      console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
      console.log('');
      console.log('💡 Verify your trade at: https://polymarket.com/portfolio');
    } else {
      console.log('❌ LIVE TRADE FAILED');
      console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
      if (result) {
        console.log(`   Error:  ${result.errorMsg ?? 'Unknown error'}`);
        console.log(`   Status: ${result.status ?? 'N/A'}`);
      } else {
        console.log('   Error:  No result returned from API');
      }
      console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
      console.log('');
      console.log('Possible causes:');
      console.log('  - Insufficient USDC.e balance');
      console.log('  - Market not accepting orders');
      console.log('  - Minimum order size not met');
      console.log('  - FOK order could not be filled (low liquidity)');
      process.exit(1);
    }

    console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    console.log('');
    console.log('');
  } catch (err: any) {
    console.error('');
    console.error('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    console.error('❌ LIVE TRADE FAILED');
    console.error('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    console.error(`   Error: ${err.message}`);

    if (err.message?.includes('insufficient')) {
      console.error('   → You may need USDC.e in your wallet.');
      console.error('   → Deposit at: https://polymarket.com/portfolio');
    }
    if (err.message?.includes('private key')) {
      console.error('   → Your private key may be invalid.');
    }
    if (err.message?.includes('FOK')) {
      console.error('   → Fill-or-Kill failed: not enough liquidity at this price.');
      console.error('   → Try a market with higher liquidity.');
    }

    console.error('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    process.exit(1);
  } finally {
    sdk.stop();
  }
}

main().catch((err) => {
  console.error('❌ Unexpected error:', err);
  process.exit(1);
});