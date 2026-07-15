# Polymarket Copy Trade Bot — 真实交易测试 Prompt

## 背景

你面前是一个已完成的 Polymarket 聪明钱跟单交易机器人，位于 `polymarket-bot/` 目录。
它基于 `@catalyst-team/poly-sdk` 构建，当前默认运行在 dry-run 模式（只读、不交易）。

现在需要你将这个机器人从 dry-run 升级到可以执行**真实小额交易**的测试阶段。

## Polymarket 认证架构（必读）

在开始之前，理解 Polymarket 的两层认证模型至关重要。
参考文档: https://docs.polymarket.com/api-reference/authentication

### L1 — EIP-712 钱包签名认证

L1 用私钥签名一个 EIP-712 类型化消息来证明钱包所有权。私钥从不离开本地 — 所有交易是非托管的。

**L1 用于：**
- 创建新的 API 凭证（`POST /auth/api-key`）
- 派生已有 API 凭证（`GET /auth/derive-api-key`）
- 签名订单 payload

**EIP-712 签名结构：**
- **Domain:** `name: "ClobAuthDomain"`, `version: "1"`, `chainId: 137`
- **Type (`ClobAuth`):** 四个字段 — `address`（签名者地址）、`timestamp`（字符串）、`nonce`（uint256）、`message`（固定字符串）
- **Message:** `"This message attests that I control the given wallet"`

**L1 请求头：**
| Header | 说明 |
|--------|------|
| `POLY_ADDRESS` | Polygon 签名者地址 |
| `POLY_SIGNATURE` | EIP-712 类型化数据签名 |
| `POLY_TIMESTAMP` | 当前 UNIX 时间戳 |
| `POLY_NONCE` | Nonce 值（默认 0） |

**L1 响应返回三个凭证值：**
```json
{
  "apiKey": "550e8400-e29b-41d4-a716-446655440000",
  "secret": "base64EncodedSecretString",
  "passphrase": "randomPassphraseString"
}
```

### L2 — HMAC-SHA256 API 凭证认证

L2 使用 L1 获取的凭证来签名每个经过认证的 CLOB 请求。

**L2 请求头：**
| Header | 说明 |
|--------|------|
| `POLY_ADDRESS` | Polygon 签名者地址 |
| `POLY_SIGNATURE` | HMAC-SHA256 签名（针对此请求） |
| `POLY_TIMESTAMP` | 当前 UNIX 时间戳 |
| `POLY_API_KEY` | L1 返回的 `apiKey` |
| `POLY_PASSPHRASE` | L1 返回的 `passphrase` |

**HMAC-SHA256 签名构造：**
- 签名密钥 = L1 返回的 `secret`（base64 编码字符串）
- 签名 payload = 请求 path + method + body 的组合

**重要：** 即使有 L2 头，创建订单的方法仍然需要额外的 EIP-712 订单签名。

### 签名类型（Signature Type）

| 类型 | 值 | 说明 |
|------|-----|------|
| `EOA` | 0 | 标准钱包（MetaMask）。Funder = EOA 地址 |
| `POLY_PROXY` | 1 | 旧版 Polymarket 代理钱包（Magic Link 邮箱/Google 登录） |
| `GNOSIS_SAFE` | 2 | Gnosis Safe 多签钱包 |
| `POLY_1271` | 3 | **推荐新用户使用。** 存款钱包，通过 ERC-1271 验证 |

### poly-sdk 如何封装这个流程

`TradingService` 内部自动处理双层认证：
1. 启动时调用 `createOrDeriveApiKey()` → 获取 `{ apiKey, secret, passphrase }`
2. 所有 CLOB 请求自动附加 5 个 `POLY_*` 头 + HMAC-SHA256 签名
3. 创建订单时自动附加 EIP-712 订单签名

**你只需要提供私钥。** SDK 处理其余一切。

## 你的任务

1. 创建 `polymarket-bot/.env` 文件，基于 `.env.example` 填入真实的 Polymarket 认证信息
2. 验证 `src/test-live-trade.ts` 测试脚本可以正常运行
3. 执行一笔真实的小额交易（≤$2 USDC）来验证整个认证链和交易管线
4. 如果交易成功，确认交易已在 Polymarket 上可见
5. 将 `.env` 添加到 `.gitignore`（如果尚未存在）
6. 更新 `README.md`，添加 "Live Trade Test" 章节，说明认证流程和如何执行测试

## 执行步骤

### Step 1: 创建 .env 文件

```bash
cp polymarket-bot/.env.example polymarket-bot/.env
```

编辑 `.env`，填入真实值：
- `POLYMARKET_PRIVATE_KEY` — 你的 Polygon 钱包私钥（**必需**，64 位 hex，可选 0x 前缀）
- `POLYMARKET_CHAIN_ID` — 137（主网）或 80002（Amoy 测试网）
- `POLYMARKET_SIGNATURE_TYPE` — 0（EOA，默认）或 3（POLY_1271，推荐）
- `POLYMARKET_FUNDER_ADDRESS` — 仅当 signatureType=2 或 3 时需要
- `POLYMARKET_API_KEY/SECRET/PASSPHRASE` — 可留空，SDK 自动从私钥生成
- `POLYGON_RPC_URL` — 如果公共 RPC 限流，设置私有 RPC

### Step 2: 确保钱包有资金

交易需要 **USDC.e**（Polygon 上的 USDC，地址 `0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174`）。
如果要测试买入，还需要少量 MATIC 作为 gas。

**注意：** USDC.e 与 Native USDC (`0x3c499c...`) 不同。Polymarket CTF 只接受 USDC.e。

入金方式：
- 通过 Polymarket 前端: https://polymarket.com/portfolio
- 通过桥接: https://portal.polygon.technology/bridge

### Step 3: 运行测试

```bash
cd polymarket-bot
pnpm test:live
```

或指定测试市场：
```bash
TEST_MARKET_SLUG=will-btc-hit-150k npx tsx src/test-live-trade.ts
```

### Step 4: 验证结果

- 测试脚本会打印完整的订单结果（Order ID、成交价、数量、状态）
- 去 https://polymarket.com/portfolio 确认交易可见
- 如果失败，脚本会打印具体的错误原因和修复建议

## 期望输出

成功时：
```
🧪 Polymarket Live Trade Smoke Test
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
[1/6] Loading .env...
   ✓ Private key loaded (not shown)
[2/6] Validating key format...
   ✓ Key format valid
[3/6] Initializing SDK...
   ✓ SDK initialized (chain: 137, wallet: EOA)
   ✓ L1: API credentials created/derived from private key
   ✓ L2: CLOB client ready with HMAC-SHA256 signing
[4/6] Finding test market "will-bitcoin-price-exceed"...
   ✓ Market: Will Bitcoin price exceed $150,000 by EOY?
[5/6] Fetching orderbook...
   ✓ Best ask: 0.4200 | Best bid: 0.4100
   ✓ Will BUY 4 shares @ ~0.4200 = ~$1.68 USDC
[6/6] Placing live order...
   ⚠️  THIS IS A REAL TRADE WITH REAL MONEY
   Max spend: $2 USDC

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
✅ LIVE TRADE EXECUTED
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
   Order ID:   0xabcd1234...
   Side:       BUY
   Shares:     4
   Avg Price:  0.4200
   Status:     matched
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

💡 Verify your trade at: https://polymarket.com/portfolio
```

## 认证失败排查

| 症状 | 认证层 | 原因 | 解决 |
|------|--------|------|------|
| `EIP-712 signature rejected` | L1 | 私钥与地址不匹配 | 检查私钥是否正确 |
| `POLY_SIGNATURE invalid` | L1 | 签名过期或 nonce 冲突 | 重试，SDK 自动处理 |
| `POLY_API_KEY unauthorized` | L2 | API 凭证过期或无效 | 删除缓存的凭证，SDK 重新生成 |
| `HMAC signature mismatch` | L2 | secret 不匹配 | 重新派生 API 凭证 |
| `invalid signatureType` | L2 | signatureType 与 funder 不匹配 | 检查 `POLYMARKET_SIGNATURE_TYPE` 和 `POLYMARKET_FUNDER_ADDRESS` |
| `insufficient balance` | - | 钱包没有 USDC.e | 去 Polymarket 入金 |
| `FOK failed` | - | 流动性不足，无法全部成交 | 换高流动性市场 |
| `RPC timeout` | - | 公共 RPC 限流 | 设置 `POLYGON_RPC_URL` |

## 安全约束

- 单次测试最多花费 $2 USDC
- 私钥仅从 `.env` 读取，绝不打印、日志或写入任何文件
- 使用 FOK (Fill-or-Kill) 订单类型，不会部分成交
- `.env` 已在 `.gitignore` 中，不会提交到版本控制
- 所有交易是非托管的 — 私钥从不离开本地

## 测试成功后

确认交易成功后，告诉我：
1. 交易 Order ID 和成交价格
2. 是否愿意继续测试更大金额
3. 是否准备将跟单机器人的 `config.json` 中 `risk.dryRun` 改为 `false` 以启用自动交易

## 文件参考

| 文件 | 用途 |
|------|------|
| `.env.example` | 认证配置模板（含 L1/L2 完整说明） |
| `src/test-live-trade.ts` | 单次小额交易测试脚本（6 步验证） |
| `config.json` | 机器人配置（含 `risk.dryRun` 开关） |
| `src/executor.ts` | 自动交易执行逻辑（dry-run 门控） |
| `README.md` | 完整使用手册 |