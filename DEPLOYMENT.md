# 部署指南

## 概览

`packages/app` 与 `packages/dashboard` 都接了 Cloudflare Workers Builds：推送到 `master` 即自动触发构建与部署，不需要手动执行 `wrangler deploy`。

- `packages/shared-db` 负责共享 D1 schema、migration 与迁移脚本
- `packages/app` 负责 API Worker
- `packages/dashboard` 负责用户侧与管理后台

如果本次发布包含数据库结构变更，先执行 `packages/shared-db` 的生产迁移，再推送到 `master`。数据库迁移不在自动部署范围内，必须手动跑。

## 发布前检查

建议在仓库根目录按以下顺序执行：

```bash
pnpm --dir packages/app run test
pnpm --dir packages/dashboard run test
pnpm run typecheck
pnpm --dir packages/app run build
pnpm --dir packages/dashboard run build
```

如果变更涉及 API 行为或页面主流程，再补充对应 E2E。

## 数据库迁移

### 本地

```bash
pnpm --dir packages/shared-db run db:migrate:local
```

### 生产

```bash
pnpm --dir packages/shared-db run db:migrate:prod
```

说明：

- 共享 D1 的 schema、migration 和迁移入口统一由 `packages/shared-db` 维护
- `packages/app` 和 `packages/dashboard` 只保留运行时 bindings，不各自维护一份 SQL 历史

## API Worker 部署

### 必需 secrets

- `CF_AIG_TOKEN`
- `CF_TOKEN` — CF API Token，Claude Unified Billing 代付凭证（原生 `/v1/messages` 透传用）
- `ADMIN_SECRET`
- `ADMIN_EMAIL`
- `BASE_URL`
- `FROM_EMAIL`

部署守卫：`packages/app/wrangler.jsonc` 的 `secrets.required`（`CF_AIG_TOKEN` / `RESEND_API_KEY` / `ADMIN_EMAIL`）在部署时校验这三个关键 secret 必须已存在，缺失会直接失败——新增「缺了就跑不起来」的 secret 时记得同步更新该清单。

### 可选 secrets

- `RESEND_API_KEY`
- `MOONSHOT_API_KEY` — 启用 `moonshot` provider / `kimi-k3` 时必需，直连 Moonshot AI 官方接口
- `MOONSHOT_BASE_URL` — 可选，默认 `https://api.moonshot.ai/v1`
- `MIMO_API_KEY` — 启用 `xiaomi-mimo` provider 时必需，直连 Xiaomi MiMo OpenAI 兼容接口
- `MIMO_BASE_URL` — Xiaomi MiMo OpenAI 兼容接口地址，默认 `https://api.xiaomimimo.com/v1`
- `ANTHROPIC_CREDENTIAL_MODE` — `unified`（默认）/ `byok`，切自有 Anthropic key 时设 `byok`
- `ANTHROPIC_API_KEY` — 自有 Anthropic key，仅 `byok` 模式需要

生产环境配置 Kimi K3 密钥时使用交互式 Wrangler，不要把密钥写入仓库或命令历史：

```bash
pnpm --dir packages/app exec wrangler secret put MOONSHOT_API_KEY
```

Moonshot 请求由 Worker 直接发往官方接口，不经过 CF AI Gateway，因此不会出现在 AI Gateway 日志中。

### 部署

推送到 `master` 即自动部署，无需手动执行。本地只需在推送前跑一遍上面「发布前检查」的构建命令确认能过：

```bash
pnpm --dir packages/app run build
```

Workers Builds 故障或需要绕过 CI 紧急止血时，`run deploy` 脚本仍在，可以手动跑：

```bash
pnpm --dir packages/app run deploy
```

## Dashboard 部署

### 必需 secrets

- `BETTER_AUTH_SECRET`
- `STRIPE_SECRET_KEY`
- `STRIPE_WEBHOOK_SECRET`
- `WAFFO_PRIVATE_KEY` — 同一区块创建 API Key 时下载的 RSA 私钥（PEM）。支持真实换行、字面量 `\n`、或整段 PEM 的 base64；API Key 决定环境，test key 只能访问 test 数据

`WAFFO_PRIVATE_KEY` 已写入 `wrangler.jsonc` 的 `secrets.required`，**未配置时 `wrangler deploy` 会失败**，部署前必须先设置：

```bash
pnpm --dir packages/dashboard exec wrangler secret put WAFFO_PRIVATE_KEY
```

### Waffo Pancake 充值上线清单

非密钥配置在 `packages/dashboard/wrangler.jsonc` 的 `vars`：

| 变量                | 说明                                                                                                            |
| ------------------- | --------------------------------------------------------------------------------------------------------------- |
| `WAFFO_STORE_ID`    | 店铺 ID（`STO_...`）。webhook 会校验事件的 `storeId`，防止其它店铺的合法签名事件冒充                            |
| `WAFFO_ENV`         | `test` 或 `prod`，必须与 `WAFFO_PRIVATE_KEY` 对应 API Key 的环境一致；当前为 `prod`                             |
| `WAFFO_MERCHANT_ID` | 商户 ID（`MER_...`，**不是** Store ID，是账号标识不是密钥），Dashboard → API 与开发 → 「Create an API Key」区块 |
| `WAFFO_PRODUCT_IDS` | JSON，`{"10":"PROD_..","20":"PROD_..","50":"PROD_.."}`。任一档缺失则前端不展示 Waffo 选项（可用于灰度）         |

上线 / 环境切换检查：

1. Waffo Dashboard 把三个充值商品 **publish** 到生产（未发布时生产结账会失败）。
2. 创建生产环境 API Key，用 `wrangler secret put WAFFO_PRIVATE_KEY` 写入；确认 `wrangler.jsonc` 的 `WAFFO_ENV` 为 `"prod"`，且 `WAFFO_PRODUCT_IDS` 是生产商品 ID（与 test 相同则无需改）。
3. 本地用 test key 联调时，在 `.env` 里覆盖 `WAFFO_ENV=test` 和对应的 `WAFFO_MERCHANT_ID`，不要改 `wrangler.jsonc`。
4. Dashboard → Settings → Webhooks 注册 `https://muirouter.com/api/waffo/webhook`，只订阅 `order.completed`；test 与 prod 各注册一条（`testMode` 不同）。
5. 先在 test 环境用测试卡 `4576 7500 0000 0110`（成功）/ `4576 7500 0000 0220`（拒绝）走完整流程，再做一笔生产小额验证，确认余额到账、`recharge_logs` 出现 `source='waffo_pancake'` 的记录。
6. 生产迁移（含 `0033_add_waffo_topups.sql`）先于部署执行：`pnpm --dir packages/shared-db run db:migrate:prod`。

退款（`refund.*`）和拒付（`chargeback.*`）事件目前只记日志，不自动扣减余额，需要人工处理。

### 邮箱 OTP 发布检查

OTP 使用 Cloudflare Email Service 的 `send_email` binding，发件人由 vars 中的 `FROM_EMAIL=support@muirouter.com` 指定；`muirouter.com` 必须已完成 Email Sending 域名接入。发布前先执行生产迁移：

```bash
pnpm --dir packages/shared-db run db:migrate:prod
```

如果同一主邮箱对应多个历史账号，必须人工确认保留账号并制定钱包 / API Key / OAuth 关联迁移方案，不能直接改邮箱或自动合并。旧密码凭证也应在备份后人工清理，不提交一次性脚本。

### 部署

推送到 `master` 即自动部署，无需手动执行。本地只需在推送前跑一遍上面「发布前检查」的构建命令确认能过：

```bash
pnpm --dir packages/dashboard run build
```

Workers Builds 故障或需要绕过 CI 紧急止血时，`run deploy` 脚本仍在，可以手动跑：

```bash
pnpm --dir packages/dashboard run deploy
```

## 配置约束

- 两个 package 共享同一个 D1 数据库与 KV namespace，binding name 必须保持一致
- 如果改动了 Cloudflare bindings 或类型定义，先在对应 package 中执行 `cf-typegen`
- 本地开发时应显式关闭 remote bindings，避免本地联调误写远程 D1 / KV

## 本地联调

`packages/app dev`、`packages/dashboard dev` 和 `packages/shared-db db:migrate:local` 默认共用仓库根目录下同一份 `.wrangler/state/v3`，便于联调共享本地状态。
