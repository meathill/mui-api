# 开发笔记

记录架构决策、技术选型依据、以及开发过程中积累的非显而易见的知识。

## 架构决策

### CF AI Gateway Stored Keys 认证

**决策**：优先用 CF AI Gateway Stored Keys 管理受支持 Provider 的凭证；Moonshot AI、Xiaomi MiMo 等直连 Provider 则使用 Worker secrets，具体分流见「AI Provider 路由分发」。

**原因**：

- 集中化凭证管理，Provider Key 不暴露在代码或环境变量中
- Gateway 路径只需 `CF_AIG_TOKEN`，由 CF Gateway 负责路由到正确的 Provider
- 支持两种代理模式：`compat`（OpenAI 兼容）和 `native`（Provider 原生端点）
- 认证头使用 `cf-aig-authorization: Bearer {CF_AIG_TOKEN}`

### KV + D1 + Durable Object 分层存储

**决策**：用户配置和展示镜像放 KV，并发准入 / 钱包账本放 Durable Object，持久化/可查询数据放 D1。

| 存储           | 用途                                                                                                                 | 原因                                                                                            |
| -------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| KV             | `user:{userId}` 记录的只读展示镜像、API Key hash 验证、花费统计                                                      | 每次请求都要读，需要亚 60ms 延迟；由 `WalletDO`/`ConcurrencyLimiterDO` 写回，业务代码不再直接写 |
| Durable Object | `ConcurrencyLimiterDO`：每用户活跃 lease、并发准入、过期清理；`WalletDO`：余额/免费额度/暂停状态/metadata 的唯一写者 | 同一用户状态天然串行，避免并发读改写丢更新（详见下面「钱包账本迁移到 Durable Object」）         |
| D1             | 用户账户、使用日志、模型定价、花费限额、better-auth 表                                                               | 需要 SQL 查询、聚合、关联                                                                       |

**KV Key 命名约定**：

- `user:{userId}` — 用户数据（余额、并发等），只读镜像，唯一写者是 `WalletDO`
- `apikey:{keyHash}` — API Key 到 userId 的映射
- `config:global` — 全局配置（每日/每月花费上限、服务暂停标志）
- `stats:daily:{date}` / `stats:monthly:{month}` — 全局花费统计（带 TTL）
- `spending:user:{userId}:{month}` — 用户月度花费（TTL 35 天）
- `indexnow:known-blog-urls` — 已通过 IndexNow 同步的博客文章 URL 基线快照（`packages/dashboard/src/lib/blog.ts` 在刷新 CMS 缓存时增量对比并仅推送新增 URL）

### 钱包账本迁移到 Durable Object（WalletDO）

**背景**：早期实现里 `KVService.deductBalance/addBalance/consumeFreeQuota/suspendUser/unsuspendUser`（以及 dashboard 里独立复制的一份等价逻辑）都是对 `user:{userId}` 这条 KV 记录的读-改-写，不是原子操作。`ConcurrencyLimiterDO` 允许每用户最多 `maxConcurrency`（默认 3）个并发请求，意味着并发扣费时后写覆盖先写、静默丢失扣费是设计上就会触发的场景，不是理论边界情况。由于 `Math.max(0, ...)` 兜底，丢失的扣费只会让余额虚高（少扣钱），是持续的收入损失。

**决策**：新建 `WalletDO`（`packages/app/src/durable-objects/wallet.ts`），按 `idFromName(userId)` 分区，成为 `user:{userId}` 这条 KV 记录（`data` + `metadata` 两部分）的唯一写者。`packages/app` 和 `packages/dashboard`（跨 Worker 绑定，`script_name: "mui-api"`）都通过它读写余额，KV 变成两边共用的只读展示镜像。

**为什么不合并进 `ConcurrencyLimiterDO`**：职责分离（并发租约 vs 财务账本），避免让一个已经稳定在生产跑的类风险敞口变大；且合并不会带来正确性上的好处——DO 调用的串行化保证跟是否合并成一个类无关。

**自愈式迁移**：不做一次性 batch 迁移脚本。`WalletDO` 实例第一次收到请求时，若自己的 storage 还没有数据，从当前 KV 镜像 adopt 一次再继续。零停机，不会漏迁移任何用户。

**踩过的坑：`blockConcurrencyWhile` 用在哪一层**。最初的实现只在「首次 bootstrap（从 KV adopt）」这一步加了 `blockConcurrencyWhile`，以为 DO 的「一次只处理一个请求」保证会自动覆盖后续的稳态读-改-写。写了一个真并发的回归测试（`e2e/wallet-concurrency.test.ts`，用 `cloudflare:test` 的真实 DO 运行时对同一实例并发发起多个 `/deduct`）才发现：**DO 的 input/output gate 只保护 `ctx.storage` 操作之间的互斥**，一旦某个请求在两次 storage 操作之间 `await` 了外部 I/O（这里是 KV 读/写），其它并发请求就能插进来读到同一份旧值——稳态的读-改-写照样会丢更新，不只是首次 bootstrap。最终修复：把「读 storage → 应用变更 → 写 storage」整体包进 `blockConcurrencyWhile`（这段本身不含任何外部 I/O，符合官方「不要跨外部 I/O 持锁」的准则），KV 镜像同步放到锁外——镜像只是展示副本，偶尔与其它并发请求交错不影响 storage 里的权威账本。**教训：写涉及 DO 并发正确性的代码时，必须用真实 DO 运行时的并发测试验证，纯 mock 的单测测不出真正的并发语义。**

**2026-07-21 充值"未到账"事故与镜像单一写者的硬化**：用户 Stripe 充值 $20 已正确写入 WalletDO 权威账本，但用户与后台看到的余额没变。根因是 `ConcurrencyLimiterDO.syncConcurrencyMirror` 旁路对 `user:{userId}` 做 KV 读-改-写整条覆盖（只想改 `concurrency`，却把并发期间已变化的 `balance` 用旧值写回）——lease 过期 alarm 恰在充值后触发，把镜像覆盖回充值前余额，且此后用户无任何钱包变动，脏值无人纠正。两点修复：① 并发数镜像统一走 WalletDO `/set-concurrency`，限流器不再直接触碰 KV，"WalletDO 是该键唯一写者"从注释约定升级为结构保证；② WalletDO 镜像写改为 single-flight（每轮 put 前重新快照 storage），并发变更的镜像写不再乱序。另配套 `/sync-mirror` + `POST /admin/sync-wallet-mirror` 运维端点，可把脏镜像强制刷回权威账本。**教训：声明"唯一写者"的键，要用结构（收敛写入口）而不是注释去保证；任何"只改一个字段"的 KV 读-改-写都是整条记录的覆盖写。**

**2026-12-17 允许扣成负数**：移除 `WalletDO` `/deduct` 与 `/settle-reservation` 的 `Math.max(0, ...)` 下限截断。原因：鉴权预检读取 KV 镜像存在最终一致性延迟，连续或并发尾部请求可能在余额耗尽前被放行；若截断在 0 会导致实际已产生的费用静默丢失。允许负余额后，欠费如实落账并在下次充值时自动抵扣。

**本地开发限制**：`packages/dashboard`（Next.js / OpenNext，`next dev`）和 `packages/app`（`@cloudflare/vite-plugin`，`vite dev`）是两个独立的本地 dev 进程，不共享跨 Worker 的 service/DO 绑定发现机制。本地同时跑两个 dev server 时，dashboard 侧调用 `env.WALLET`（跨 Worker 绑定到 `mui-api`）会收到 "Service Unavailable"——这是本地工具链的已知限制，不是代码 bug；两个 Worker 都部署到 Cloudflare 后，跨 Worker DO 绑定按标准机制工作。本地要完整验证 dashboard 侧钱包写路径，需要用单个 `wrangler dev` 进程加载两份 config（未配置），或直接在预发环境验证。

### D1 Read Replication（Sessions API）

**决策**：`packages/app` 全局中间件（`src/middleware/d1-session.ts`）在每个请求开始时创建 `env.DB.withSession('first-unconstrained')`，通过 Hono context（`c.get('db')`）供该请求内所有 DB 访问复用；`packages/dashboard` 更简单，因为 `getDb()`（`src/lib/db.ts`）本来就是全仓库唯一入口，直接在里面包一层 session 即可，不需要 Next.js 中间件或跨请求 context 穿线。

**一致性策略：不做跨请求 bookmark 回传**。原因：余额真账本不在 D1（在 `WalletDO`），D1 里能读到的东西（`usage_logs`、`recharge_logs`、`lifetime_*` 聚合统计、`oauth_tokens` 校验）都是审计/统计类数据，副本延迟（通常亚秒级）造成的短暂陈旧对这些只读端点几乎无感知。本身是公开的 OpenAI 兼容 API，第三方 SDK 也不会配合回传自定义 bookmark header。

**类型兼容性**：drizzle-orm@0.45.1 的 `AnyD1Database` 类型未收录 `D1DatabaseSession`，但两者在 `prepare`/`batch` 上结构兼容（drizzle 的 D1 session 实现只调用这两个方法），`db/index.ts` 的 `createDb()` 内部做了一次 cast，是安全的。

**踩过的坑：Sessions API 会偶发 `Network connection lost`**。启用 Sessions API 后生产上出现间歇性登录失败（OAuth 社交登录写 `verification` 表时报 `SERVER_ERROR`），一开始怀疑是「D1 库过载」，但 `wrangler d1 insights` 查出的真实查询量很低（最高频查询 7 天才 780 次、均延迟 <1ms），量级远够不上过载，这个猜测被数据推翻。真正定位靠的是在 `getDb()`/`createDb()` 上加了一层诊断日志（先不重试，只记录完整错误链路），等到下次真实报错才拿到样本：

```
D1_ERROR: Network connection lost.
  caused by: Network connection lost.
```

抛出点是 `D1DatabaseSession._sendOrThrow`——只有走 Sessions API（`env.DB.withSession(...)`）才会经过的内部方法，说明这是 D1 read replication 引入的、和查询负载无关的瞬时网络错误，不是这个项目独有的问题（Cloudflare 官方在 workers-sdk issue 里确认过「D1 常见的瞬时性错误」这个说法）。**教训：判断「是不是过载」不能只凭错误信息里的字面意思（"overloaded"/"queued"这类词），要么拿 `d1 insights` 这样的真实指标验证，要么先加诊断日志拿到下一次的真实样本，再下结论。**

**修复**：新增 `packages/shared-db/src/d1-retry.ts` 的 `withD1Retry()`，包一层 `prepare/bind/run/all/raw/first/batch`（`batch()` 需要用 `WeakMap` 反解出真实的 `D1PreparedStatement` 再传给底层 `d1.batch()`，因为包装出来的壳对象不能直接喂给 workerd 的原生实现）。用白名单（而非黑名单）判断是否值得重试：只匹配已知的瞬时性错误特征（`overloaded`/`internal error`/`network`/`timeout`），约束/schema 类错误（`constraint failed`/`no such table`/`no such column`/`syntax error`）明确排除、不重试——这次的真实样本命中 `/network/i`，验证了分类逻辑。`packages/dashboard/src/lib/db.ts` 的 `getDb()` 和 `packages/app/src/db/index.ts` 的 `createDb()` 都接入了这层包装，因为两边都用同一个 D1 库、同一个 Sessions API 用法。

### better-auth session cookieCache 与 user 表写入规范（issue #22）

2026-11-21 排查「Google 登录后进控制台 14s」（Clarity 回放 167ty30）时落地。

**决策**：better-auth 开启 `session.cookieCache`（`maxAge: 60`）。session 校验结果缓存在签名 cookie 里，OAuth 回调后首屏（layout SSR + 3 个 API）原本 4 次 D1 session 查询降为 1 次。maxAge 只取 60s 而非官方默认 5 分钟，是为了把缓存窗口内的滞后收窄：admin 权限、条款状态在 cookieCache 有效期内最多滞后 60s。余额/并发走 KV 镜像，不受影响。

**连带规范：凡更新 user 表的写入必须走 `auth.api.updateUser`，不要直接 drizzle update user 表**。直接写库绕过 better-auth，既不会同步 session 表记录，也不会失效/刷新 cookieCache——表现为写入后 60s 内 SSR 仍拿到旧 session（accept-terms 场景就是同意后刷新页面重弹弹窗）。updateUser 会同时更新 session 记录并 Set-Cookie 新缓存。`POST /api/user/accept-terms` 已按此改造。

**观测配套**：`src/lib/request-timing.ts` 输出 `[dashboard-timing]` 前缀日志，打点 auth handler（覆盖 OAuth callback 的 Google 往返与 D1 写入）、dashboard layout getSession、`GET /api/user`、`GET /api/user/keys`；≥3s 自动升级 warn。dashboard 的 observability 已开启（Workers Logs），事后可按前缀过滤查真实用户耗时分布。

### 注册登录改为邮箱 OTP 与 + 别名归一化（2026-11-25）

**决策**：邮箱登录改为 better-auth `emailOTP`，关闭密码注册/登录；GitHub / Google 保留。新主邮箱验证后自动建档，`abc+tag@example.com` 统一按 `abc@example.com` 处理。

**别名策略**：Better Auth 没有内置 + 别名配置，通过 `hooks.before` 在 OTP 发送/验证前归一化。别名只能登录已存在的主账号；历史别名账号首次 OTP 登录时会懒迁移为主邮箱，主账号不存在时返回统一响应，不发码、不建档。没有打开 `disableSignUp`，因为它是全局禁止 OTP 自动注册，会误伤正常新用户。OAuth 通过 `mapProfileToUser` 做同样归一化，确保社交登录关联主账号。

**安全参数**：6 位验证码、5 分钟有效、最多 3 次尝试、60 秒重发冷却；验证码哈希存储。IP 限流使用 D1 `rate_limit` 表，避免 Workers 内存计数在多实例下失效；发送邮件通过请求上下文 `ctx.waitUntil` 后台执行。Dashboard 邮件统一走 Cloudflare Email Service `send_email` binding，发件人固定为 vars 中的 `support@muirouter.com`，不再依赖 Resend secret。

**UI**：使用 Coss UI `@coss/otp-field`（基于 Base UI），登录/注册共用 `EmailOtpForm`。条款版本由服务端在新用户创建时写入，避免客户端伪造。

**存量风险**：历史 `abc` 与 `abc+tag` 可能同时存在。钱包、API Key、并发和 OAuth 关联按 `user.id` 分键，不能只改邮箱或自动合并。生产发布前必须人工审计重复组并制定迁移方案，不提交一次性脚本。

**E2E**：Playwright 设置 `E2E_AUTH_OTP=1`，使用固定验证码 `123456` 并放宽限流；生产环境禁止启用。

### 异步计费（waitUntil）

**决策**：计费在响应返回后异步执行，不阻塞 API 响应。

**实现**：

- 非流式：从 JSON response body 提取 usage
- 流式：用 `tee()` 分流 body，一份给客户端，一份给计费处理器
- 通过 `c.executionCtx.waitUntil()` 执行计费管道：计算费用 → `WalletDO` 扣余额 → D1 记日志 → 告警检查

**注意**：计费崩溃不影响已发送的响应。需要依赖告警系统发现计费异常。

### 计费兜底与漏单治理（2026-08-31）

8 月底集中治理了两类静默漏单，原则：**usage 缺失时宁可保守兜底，也不静默跳过计费管道**。

- **流式漏单：强制补齐 `stream_options.include_usage`**（b71fa5f）。客户端（OpenAI JS SDK 6.34 等）默认不带该字段时，上游终态 SSE 不带 usage，extractor 返回 null 被静默跳过——8/30-31 实测网关 227 个请求只有 13 个落了 D1。修复：`chat-body-normalize` 对 `stream: true` 一律注入 `include_usage: true`；`usage-extractor` 兼容 anthropic `delta.usage` / `message_stop` 兜底。
- **非法请求兜底：`GROK_NO_USAGE_BASE_COST`**（9588936）。grok / grok-image 响应异常缺失 usage 时按 $0.01 兜底计费（新增 `processFixedCost`，受 markupRate 与 userRateMultiplier 影响，允许 freeQuota 抵扣，0 token 也记日志），避免恶意/畸形请求白嫖且不留审计痕迹。
- **视频按提交计费**：见「Grok 异步视频生成」一节的口径变更。
- **管理侧配套**（d5fcca1）：支持负数冲正（修错账）、用户详情页余额调整、按天统计对齐 UTC——统计口径一律以 UTC 日切，勿混用本地时区。
- **统计尾部实时补拼**（2026-12-17）：`usage_stats` 仅保存 cron 聚合后的已闭合周期（`daily` 在次日 UTC 00:15 才生成），`/api/admin/statistics` 命中 `usage_stats` 时以最大 `periodEnd` 为水位线，从 `usage_logs` 实时补查 `[maxPeriodEnd, endDate]` 并合并（`merge-stats.ts`），使「近 7 天」等区间无需额外高频 cron 也能实时看到当天/当前小时数据。

### 模型白名单免费额度

**决策**：免费体验额度放在全局 KV 配置 `config:global.freeQuota`，用户侧只在 `user:{userId}.freeQuotaUsed` 记录已使用金额。

**原因**：

- 免费额度要能按模型白名单控制，优先用于 MiMo 等成本可控、希望推广的新模型
- 额度是全局策略，不需要逐用户发券；调高额度时用户自动获得差额，调低或关闭时立即生效
- 计费日志仍记录真实请求成本，实际钱包只扣除抵扣后的 `chargedCost`，便于统计真实成本与运营补贴
- Native provider 透传路由不使用免费额度，因为该路径无法可靠提前识别具体模型，避免绕过白名单准入

### 计费定价矩阵

**背景**：早期 `models` 表只有 `inputPrice` / `outputPrice`。接入 Anthropic cache 与长上下文分档后，定价扩展为「标准档 / 长上下文档 × 普通输入 / cache 命中输入 / cache 写入 / 输出」的矩阵，集中记录于此，避免口径散落各处。

**定价字段**（均为「每 100 万 token 美元单价」，存于 `models` 表）：

| token 类别     | 标准档             | 长上下文档                    |
| -------------- | ------------------ | ----------------------------- |
| 普通输入       | `inputPrice`       | `longContextInputPrice`       |
| cache 命中输入 | `cachedInputPrice` | `longContextCachedInputPrice` |
| cache 写入     | `cacheWritePrice`  | `longContextCacheWritePrice`  |
| 输出           | `outputPrice`      | `longContextOutputPrice`      |

**档位判定**：`contextSize = inputTokens + cachedInputTokens + cacheWriteTokens`；当配置了 `longContextThresholdTokens` 且 `contextSize` 超过阈值时走 `long_context` 档，否则 `standard`。

**回退规则**（字段为 `null` = 未配置）：长上下文价缺失回退到同名标准价；`cachedInputPrice` / `cacheWritePrice` 缺失回退到 `inputPrice`。

**计费公式**：`rawCost = Σ(各类 token × 对应单价) / 1e6`；`cost = rawCost × markupRate × userRateMultiplier`。

**扣费与记账**：`chargedCost = max(0, cost − freeQuotaDeducted)`，KV 只扣 `chargedCost`；D1 `usage_logs` 记录完整 `cost`、`tier` 及四类 token，用于区分真实成本与运营补贴。

**实现**：`billing-service.ts` 的 `calculateCost`（档位判定 + 回退）与 `processUsage`（免费额度 → KV 扣费 → D1 日志）。

### 图片模型计费粒度

**现状**：定价矩阵已覆盖 cache 与长上下文分档（见上），但仍按单一 `inputPrice` 计所有输入 token，未区分文本输入 token 与图片输入 token 的单价——而 OpenAI 图片模型两者单价并不相同。

**当前决策**：`gpt-image-2` 种子数据使用图片输入价作为 `inputPrice`，避免编辑图片时低估成本；纯文本生成场景会略高估输入成本，但图片输出通常占主要成本。

**后续优化**：如果图片调用量增加，需要把模型定价扩展为按 token 类型计费，例如 text input、image input、cached input、output 分列。

### AI Provider 路由分发 (Gateway vs. env.AI)

**决策**：根据不同 Provider 的特性采取不同的调用方式，不再一刀切地全部走 AI Gateway Stored Keys。

**实现**（2026-08-26 起，c27e2b0）：

- **OpenAI**：优先走 CF AI Gateway（Stored Keys，`CF_AIG_TOKEN`）；仅当没有 Gateway token 时才用 `OPENAI_API_KEY` 直连 `https://api.openai.com/v1`（`OPENAI_BASE_URL` 可覆盖）。**2026-12-09 起改为 Gateway 优先**（此前是直连优先）：OpenAI 的 Stored Key 已在 Gateway 配好，统一在 Gateway 观测/计费，`/health` 的 `openai_direct` / `openai_base_url` 反映实际路由。直连时代的 "Country not supported" 靠 smart placement 规避，回退直连路径仍依赖它。Google AI Studio 仍走 Gateway Stored Keys。
- **Anthropic (Claude)**：全量经 CF AI Gateway（Stored Keys）+ 官方 `@anthropic-ai/sdk`，原生 `/v1/messages` 与 compat `/v1/chat/completions` 统一走 SDK，byok/unified 分流已移除（详见下方「Claude 计费模式演进」）。upstreamModelId 用 Anthropic 规范连字符 ID（如 `claude-haiku-4-5`；`claude-haiku-4.5` dot 写法已做兼容归一）。
  - **入站认证兼容 `x-api-key`**：Anthropic 官方 SDK / Claude Code 默认用 `x-api-key` 头而非 `Authorization: Bearer` 发送凭证，`authMiddleware` 两种头都接受（`middleware/auth.ts`），否则原生 SDK 直连会全部 401。
  - **早期误区订正**：曾以为 Claude 可走 `env.AI.run`（Workers AI binding）「免 Key、按 Workers AI 计费」——这是错的：Workers AI 不托管 Claude，且 Workers AI 模型走 Gateway 也不计入 Unified Billing。
- **Moonshot AI**：不走 CF AI Gateway，使用 `MOONSHOT_API_KEY` 直连 `https://api.moonshot.ai/v1/chat/completions`，可通过 `MOONSHOT_BASE_URL` 覆盖 base URL。Provider 标识为 `moonshot`，因此请求不会出现在 AI Gateway 日志中。
- **Xiaomi MiMo**：不走 CF AI Gateway，直接用 `MIMO_API_KEY` 请求 OpenAI 兼容接口，默认 base URL 为 `https://api.xiaomimimo.com/v1`，可通过 `MIMO_BASE_URL` 覆盖。Provider 标识为 `xiaomi-mimo`，计费 usage 按 OpenAI 兼容响应解析。
- **Workers AI (`@cf/*`)**：走 `env.AI.run` + `gateway: { id }`，按 Workers AI 用量（neuron）计费，保留 Gateway 监控。
- **xAI Grok**：经 CF AI Gateway 转发，xAI key 以 Stored Keys 形式配置在网关侧（`callGrokEndpoint()` 只带 `cf-aig-authorization`，不注入 `Authorization`），本服务不持有真实 xAI key，接入模式与 OpenAI / Google AI Studio 一致。详见下方「xAI Grok 接入」一节。

### Moonshot AI Kimi K3 接入

**协议与能力**：`kimi-k3` 只接入 `/v1/chat/completions`，请求中的 `reasoning_effort`、tools、`tool_choice`、`response_format`、多模态 messages 与 stream 原样透传。K3 的上下文窗口为 1,048,576 tokens，当前只支持 `reasoning_effort=max` 且始终推理。Playground 默认 `max_completion_tokens=16384`，支持 PNG/JPEG/WebP/GIF 图片；原始文件合计限制为 50MB，避免 Base64 后逼近上游 100MB request 限制。历史只保存最终答案，不保存推理过程或上传文件。本轮不代理 `/v1/files`，因此不提供视频上传，也不新增 Responses API。

**计费**：1M context 全程统一使用 cache miss `$3/M`、cache hit `$0.30/M`、output `$15/M`，`markupRate=1.2`，不设置长上下文价格档位。非流式 usage 位于顶层；Kimi 流式 usage 位于最后一个 chunk 的 `choices[0].usage`。缓存输入优先兼容 OpenAI details 字段，并读取 Kimi 的 `usage.cached_tokens`；`completion_tokens` 已包含 reasoning tokens，不能重复累加。

### GPT-5.6 模型目录接入（Sol / Terra / Luna）

**决策**：`gpt-5.6-sol`（含短名 alias `gpt-5.6`）/ `gpt-5.6-terra` / `gpt-5.6-luna` 作为纯 `provider: 'openai'` 目录数据接入种子库，复用既有 OpenAI Chat Completions 路由分发与计费链路（`callOpenAI` + `openaiCacheWithWrite`），未新增任何 provider 专属代码路径或计价逻辑。

**定价**：官方 list price（$/1M tokens）：Sol $5/$30、Terra $2.5/$15、Luna $1/$6；cache write 统一为 input 的 1.25×（`openaiCacheWithWrite` helper，GPT-5.6 起生效，早于此的 GPT-5 系列 cache write 倍率不同，不要混用）。`markupRate` 统一 1.2。

**运营须知**：网关路由已经能转发这些 model id，但真实调用能否成功取决于 CF AI Gateway 上游是否已对这几个具体 model id 开通访问——本项目侧无法验证，接入当天未做真实调用冒烟，只验证了 format/typecheck/单测/构建。

### MiniMax M4 接入与 Gemini 4 Argon 下线（2026-12-05）

**决策**：`minimax-m4` 作为纯目录数据接入种子库（`provider: 'minimax'`、`upstream_model_id: 'minimax-m4'`），复用既有 `callMinimax` → `callViaOpenCodeGo` 订阅链路，未新增任何 provider 专属代码路径。MiniMax provider 只有 OpenCode Go 订阅出口，没有官方直连路径（见下方「订阅优先语义」）。上游 model id 用 Go 侧的小写名 `minimax-m4`，不是官方端的 `MiniMax-M4`。

**定价**：官方 Pay-as-you-go（$/1M tokens）input $0.80 / output $3.10，Prompt 缓存读 $0.05（6.25% input），无 cache write、无长上下文档位（1M 上下文全程同价）。`markupRate=1`，与同 provider 的 `minimax-m3` / `minimax-m3.1-flash` 一致。思考深度由上游 `reasoning_effort`（low / medium / high / xhigh / max）控制，透传即可，不要在网关层做映射。

**Gemini 4 Argon 下线**：上游已把 `gemini-4-argon` 标记为 deprecated，故从种子库与营销页移除。**注意**：seed SQL 是 `INSERT ... ON CONFLICT DO UPDATE`，删行必须单独执行 `DELETE FROM models WHERE id = 'gemini-4-argon'`，否则线上 D1 里的旧行仍会出现在 `/models` 与 `GET /v1/models`；改完还要清 KV `models:catalog`。

**踩坑**：`packages/dashboard/seed-models.sql` 在 0031 清理 dot/hyphen 别名行时没有同步重新生成，一直保留着会被 `models_normalized_id_unique` 唯一索引拒绝的别名行。两份 SQL 都应由 `node packages/app/scripts/print-seed-sql.ts` 生成，不要手改。

### 模型 ID 别名（dot/hyphen）不写入 models 表

**决策**：`claude-sonnet-5.5` / `gemini-3-8-flash` 这类与规范 ID 只差 `.` 和 `-` 的写法，靠 `ModelCatalogService.getById` 的归一化解析（全量替换、末段版本号、中间段版本号），不作为独立行落库。

**原因**：2026-11-25 用户反馈 Playground 模型列表每个模型出现两遍（`claude-sonnet-5-5` 与 `claude-sonnet-5.5` 并列）。根源是历史别名行是 D1 真实记录，dashboard `/api/models`（直读 D1）和 `GET /v1/models`（KV→D1 catalog）都会把它们当独立模型展示，并同步污染定价页、admin 与 models.dev TOML。别名请求本来就能被 `getById` 解析，落库纯属冗余。

**数据层保障**：`models_normalized_id_unique` 唯一索引（`0031_models_normalized_id_unique.sql`）约束 `replace(id, '.', '-')` 全局唯一，任何写入路径（seed / admin / 手工 SQL）都无法再产生 dot/hyphen 重复行。不能改成 `(provider, upstream_model_id)` 复合唯一——合法短名 alias（如 `gpt-6.2 → gpt-6.2-sol`）必须共享同一个 `upstream_model_id`。`seed.test.ts` 只负责让种子错误在提交前暴露、报错能直接指出冲突 id。

**存量清理**：`packages/app/migrations/remove-dot-hyphen-alias-models.sql` 删除后，必须 `wrangler kv key delete models:catalog --namespace-id=<KV_ID> --remote`，否则旧 catalog 会继续生效（KV 无 TTL）。

### OpenAI Responses API 透传（/v1/responses，服务 Codex CLI）

**背景**：OpenAI Codex CLI 的自定义 provider 只支持 Responses API（`wire_api = "responses"`），不支持 Chat Completions；Cloudflare AI Gateway 官方文档已确认 `.../openai/responses` 是受支持的透传路径，与 `.../openai/chat/completions` 同构。

**决策**：新增 `routes/responses.ts` 独立文件（结构镜像 `anthropic.ts`：单一 provider 原生格式、handler 级 `authMiddleware`，不用 `.use('/*', ...)`，避免反向拦截 `openai.ts` 的同前缀路由），走 `callOpenAIEndpoint()` 原始 fetch 透传到 CF AI Gateway 的 `openai/responses` 端点，不用 `openai` SDK 的 `client.responses.create()`。原因：Responses API 字段面广且演进快（`tools`/`reasoning`/`store`/`previous_response_id`/`background` 等），原始透传不需要网关关心每个字段的类型定义；不注入任何默认字段，请求体完全由调用方掌控，网关只改写 `model` 为 `upstreamModelId`。仅服务 `provider === 'openai'` 的模型，其它一律 400 拒绝——Responses API 是 OpenAI 专属 wire format，没有跨 provider 转译的意义。

**计费兼容性修复**：`usage-extractor.ts` 的 `extractOpenAIUsage()` 原先只认 Chat Completions 的字段名（`prompt_tokens_details.cached_tokens`，且非流式/流式都假设 usage 在顶层），Responses API 用 `input_tokens_details.cached_tokens`，且流式场景 usage 只出现在终态 SSE 事件（`response.completed`/`incomplete`/`failed`）嵌套的 `data.response.usage` 里。已扩展该函数同时兼容两种 envelope：cached token 字段名两个都读一遍；用 `data.response` 是否存在且为对象、并带 `usage` 字段来判断要不要下钻读取，不逐一枚举具体事件名字符串。**关键正确性细节**：判断条件必须包含 `typeof nested === 'object'`——部分 workers-ai 模型原生返回 `{ response: "纯文本字符串", usage }`，`.response` 是字符串而非对象，这个类型判断能让代码正确回退读顶层 `data.usage`，不会误判成 Responses API 的嵌套结构，这是让同一个函数能被 chat completions / images / xiaomi-mimo / workers-ai / responses 五个调用方安全共用的必要条件。不新增 `ProviderKey`/billingProvider 字符串，统一复用 `'openai'` 分支。`output_tokens_details.reasoning_tokens` 不需要特殊处理——已经是 `output_tokens` 的子集（breakdown 展示用），不额外累加。

**已知限制（v1）**：不支持 `background: true` 轮询 / `GET` 检索 / 取消（Codex 交互式流式场景不需要）；所有网关用户共享同一上游 OpenAI 账号（AI Gateway Stored Keys），`previous_response_id` 未做租户级加密隔离——这是本项目现有共享凭证模型的既有属性，不是这次改动引入的新风险。

### Claude 计费模式演进：Unified Billing → BYOK → 全量 Gateway Stored Keys（2026-08-26 去 BYOK）

**终态（2026-08-26，c27e2b0）**：`ANTHROPIC_CREDENTIAL_MODE` 的 byok/unified 分流已整体移除，Claude 原生 `/v1/messages` 与 compat `/v1/chat/completions` 统一改用官方 `@anthropic-ai/sdk` 经 CF AI Gateway Stored Keys 转发，凭证由网关后台托管。BYOK 时 `markupRate=1.05`、unified 时 5% 充值费的经济性对比随开关一起成为历史。以下两条教训仍然有效。

**背景**：其它 provider 的 key 容易获得（OpenAI/Gemini 走 Gateway Stored Keys 自付、MiMo 直连自有 key），只有 Claude 因账号门槛走 CF 代付。Unified Billing 有 5% 充值费与 200 req/min/网关 限速，必须严格限定只有 Claude 用。

**决策**：

- `gateway-service.ts` 的代付凭证注入改为**显式 allow-list** `UNIFIED_BILLING_PROVIDERS = {anthropic}`（取代原来的反向 deny-list `SELF_PAID_PROVIDERS`）。默认「未知 provider → 自付」，杜绝将来新增 provider 忘记排除而静默落入代付烧 credits。单测断言 openai/google-ai-studio/workers-ai 均不被注入代付凭证。
- **BYOK 开关** `ANTHROPIC_CREDENTIAL_MODE`（`unified` / `byok`）：byok 时原生路注入 `x-api-key`、compat 路注入 `Authorization: Bearer ANTHROPIC_API_KEY`，且**绝不带** `Authorization: Bearer CF_TOKEN`（带了会触发代付 / 被 compat 当成 key 报 401）。
- **计费经济性**：Claude `markupRate` = 1.05（2026-07-08 起，从 1.1 下调），byok 下不再产生 CF Unified Billing 的 5% 充值费，只需覆盖 Stripe 手续费。
- **2026-07-08：全量切到 byok，代码层验证通过**。此前"作者自有 Anthropic 组织被禁用"的限制已解除。用 `scripts/smoke-claude-unified.ts` 的 Leg C（byok 原生透传）+ 新增的 Leg D（byok OpenAI 兼容）分别用真实 `ANTHROPIC_API_KEY` 验证两条路径均 200、usage 字段正常，才把生产 `ANTHROPIC_CREDENTIAL_MODE` 从缺省的 `unified` 改成显式 `byok`（`wrangler.jsonc` `vars`）。
- **踩过的坑：CF AI Gateway 后台的 Stored Key 会绕过代码层开关**。排查这次切换时发现，`api-router` 网关的 `anthropic` provider 早就在 CF 后台配置了一个 Stored Key（推测是更早排查"组织被禁用"时留下的），这个设置完全不受版本控制、代码里也查不到——即使代码从未设过 `ANTHROPIC_CREDENTIAL_MODE=byok`（缺省 `unified`，`/v1/messages` 会显式发 `Authorization: Bearer CF_TOKEN`），CF Gateway 仍然优先用 Stored Key 打上游，实际效果是请求早就在用自己的 Anthropic 账号出钱、Unified Billing credits 完全没扣——直到今天对着 Anthropic Console 和 CF Gateway credits 两边对账才发现。**教训**：CF Gateway 后台的 Provider Keys 配置是脱离代码库的隐藏状态，会让"代码里写的模式"和"实际生效的模式"悄悄脱节；本次显式把 `ANTHROPIC_CREDENTIAL_MODE=byok` 写回 `wrangler.jsonc`，就是让这个 Stored Key 万一被误删/轮换时，代码层还有一层不依赖 CF 后台点击操作的保险丝。

### xAI Grok 接入（/v1/chat/completions、/v1/images/generations）

**背景**：Cloudflare AI Gateway 于 2026-06-04 起原生支持 xAI Grok（`grok` 是网关 provider slug）。聊天补全接口与 OpenAI Chat Completions 兼容，图片生成接口路径、鉴权方式与 OpenAI Images API 一致（`POST /v1/images/generations`）。

**决策**：不复用 `GatewayService.proxyNative()`（该类的代付凭证注入是为 Anthropic 的 unified/byok 双模式 allow-list 设计的），而是在 `provider-dispatch.ts` 新增独立的 `callGrokEndpoint()`，chat 和 images 两个端点共用同一个函数（镜像 `callOpenAIEndpoint` 的"共享 path 参数"写法）。网关路径保留 `/v1` 前缀（`.../grok/v1/chat/completions`），与 `openAIGatewayBase()` 的路径约定（不带 `/v1`）不同，已用官方文档核实。

**凭证**：xAI key 以 Stored Keys 形式配置在 CF AI Gateway 后台（`api-router` 网关的 `grok` provider），本服务不持有真实 xAI key，`callGrokEndpoint()` 只带 `cf-aig-authorization` 网关凭证、不注入 `Authorization`——与 `proxyNative()` 里 openai/google-ai-studio（非 `UNIFIED_BILLING_PROVIDERS` allow-list 内的 provider）的凭证模式一致。[CF 官方文档](https://developers.cloudflare.com/ai-gateway/usage/providers/grok/)展示的调用示例是调用方自带 `Authorization: Bearer {xai_api_token}`、未提及 Stored Keys，但 Stored Keys 是 AI Gateway 的通用能力，本项目网关后台已配置生效，故沿用零凭证注入的写法而非 BYOK。

**推理 Token 计费差异（2026-12-17）**：与 OpenAI / Moonshot（`reasoning_tokens` 是 `completion_tokens` 子集）不同，xAI Grok Chat Completions API 返回的 `completion_tokens` **不包含** `completion_tokens_details.reasoning_tokens`（`total_tokens = prompt_tokens + completion_tokens + reasoning_tokens`），且按两者之和收取输出费用。`extractOpenAIUsage()` 通过 `includeSeparateReasoningTokens` 仅对 `grok` 在 `total_tokens` 校验通过时累加 `reasoning_tokens`，避免普通 OpenAI 兼容模型重复计费或未来上游改口径时多算。

**图片计费换算**：xAI 图片响应会返回 `usage.cost_in_usd_ticks`，换算率是 `1 USD = 10^10 ticks`。两个图片模型统一配置为 `inputPrice=0`、`outputPrice=1`（即 `$1/1M` 内部 tokens），`extractGrokImageUsage()` 用 `ticks / 10,000` 得到内部 output token，再复用现有 markup、免费额度、钱包与 usage log 链路。若上游异常缺少 ticks，则按共享的官方价格配置、参考图数量、输出数量和分辨率算美元成本，再乘 `1,000,000` 得到内部 token；不要重新引入按张计费 schema。

**图片模型与协议**：支持 `grok-imagine-image`（参考图 `$0.002/张`、输出 `$0.02/张`）和 `grok-imagine-image-quality`（参考图 `$0.01/张`、1K 输出 `$0.05/张`、2K 输出 `$0.07/张`）。生成端点支持 `n`、`aspect_ratio`、`resolution`、`response_format`；编辑端点要求 `application/json`，单图使用 `image`、2–3 张使用 `images`，不能复用 OpenAI SDK 的 multipart 编辑协议。模型能力和价格集中在 `@muirouter/shared-db/grok-image`，后端和 Playground 必须共用。`markupRate` 统一为 1.05。

**范围**：本轮仅接入文本对话模型（`grok-4.3`/`grok-4.5`）+ 图片生成。视频生成（`grok-imagine-video`）是异步任务模型（提交请求拿 `request_id`，轮询 `GET /v1/videos/{request_id}` 直到 `status: done`），需要一套新的任务状态追踪子系统（记录谁提交了哪个 job、避免轮询到 done 时重复扣费），与现有「单次请求单次响应」的同步代理架构不兼容，体量远超接入一个 provider 本身，拆成独立后续任务（见 GitHub issue），本轮未接入。`/providers/grok/*` 原生透传路由（`gateway-service.ts` / `routes/providers.ts` 的 `SUPPORTED_PROVIDERS`）同样未接入，仅通过 `/v1/chat/completions`、`/v1/images/generations` 两个既有端点分发，接入深度与 Gemini/MiMo 一致；如需裸透传，只需给这两个 Set 加一行。

### Grok 异步视频生成（/v1/videos/generations、/v1/videos/:requestId）

**任务归属与协议**：视频 generation 使用独立的 `video_generation_jobs` 表，以 xAI `request_id` 为主键，保存用户/API Key、模型参数、预占 ID、费率快照和终态结算结果。查询必须同时匹配 `request_id + user_id`，不存在和越权统一返回 404。当前只支持 generation：`grok-imagine-video` 可文生视频或单图生视频，`grok-imagine-video-1.5` 必须带单图；不代理 reference/edit/extension。

**预占后结算 → 按提交计费（2026-08-31 口径变更，4f944a5）**：POST 提交时即按估算成本写入 `usage_logs`（`video:{request_id}`，pending 预占即计费，与 Grok 控制台按提交计费的口径对齐）；`GET /videos/:id` 失败/过期时回滚 pending 日志、不计费；完成时按实际成本 `onConflictDoUpdate` 覆盖估算值（actual ≤ estimated）。变更原因：旧口径在完成前 `usage_logs` 无记录，余额已扣但统计为 0，属计费漏洞。下述「预占后结算」细节中，钱包 reservation 机制不变，变的只是 usage log 的写入时点。

**预占后结算**：视频不使用免费额度。提交前按 duration、resolution、输入图成本、模型 markup 和用户费率倍率计算最高授权金额，`WalletDO` 以 reservation ID 原子预占可用余额，但不提前扣款。`pending` 查询把预占有效期续到 24 小时；`failed/expired` 幂等释放；`done` 优先按 `usage.cost_in_usd_ticks` 计算实际费用，缺失时使用提交估算，低于预占则只扣实际值，高于预占则以授权金额封顶。

**幂等边界**：钱包 reservation 记录负责并发结算去重，`usage_logs.id = video:{request_id}` 负责审计日志去重，任务表的 `billed_at` 负责快速跳过已完成结算。顺序是钱包结算、确定性 usage log、任务 billed 标记；任何一步失败都可由下次轮询安全重试。视频链接保持 xAI 临时 URL，不在本服务转存。

### AWS Bedrock 直连方案：已设计，暂时搁置

**背景**：2026-07-08 曾计划把 `claude-opus-4-6`/`claude-sonnet-4-6`/`claude-haiku-4-5`（"4.6 及之前"）直连 AWS Bedrock（账号已获这几个模型的访问权限），更高级的模型（`opus-4-7`/`opus-4-8`/`sonnet-5`）切 CF AI Gateway BYOK。调研到细节：AWS Bedrock 不支持 Claude 的 OpenAI Chat Completions 协议（只能走 Messages/Invoke/Converse）；`claude-haiku-4-5` 能走新的 `bedrock-mantle` 端点（纯 Bearer token 鉴权，`POST https://bedrock-mantle.{region}.api.aws/anthropic/v1/messages`）；`claude-opus-4-6`/`claude-sonnet-4-6` 只能走老的 `bedrock-runtime`（`POST .../model/{us.anthropic.claude-...}/invoke`，模型 ID 需要 `us.` cross-region 前缀，鉴权是纯 Bearer 还是要上 AWS SigV4 未有定论，流式响应是 AWS 专有二进制 eventstream 格式，非 SSE）。

**搁置原因**：当天 AWS Bedrock 账号本身访问不稳定（原因未明），且已发现 CF AI Gateway 后台的 Stored Key 让 byok 实际上早就在生效（见上方"只有 Claude 走 Unified Billing / BYOK"一节），能达成同样的省钱目标（绕开 CF 5% 充值费），不需要再额外接入一个尚不稳定、鉴权细节也没完全钉死的新上游。`AWS_BEDROCK_API_KEY` secret 仍然部署在生产（未被代码引用），`bedrock-mantle`/`bedrock-runtime` 拆分方案设计留档于此，以后 Bedrock 稳定或需要绕开 Anthropic 账号限额时可以直接捡回来实现，不需要重新调研端点/鉴权细节。

### Claude Sonnet 5 限时定价

**决策**：`claude-sonnet-5` 种子数据按 Anthropic 发布时的限时价 $2/$10（input/output，`anthropicCache(2)` → cache read $0.2、write $2.5）录入，markup 1.05，与其它 Claude 型号一致。

**原因**：Anthropic 官方公告明确该价格仅到 **2026-08-31**，2026-09-01 起涨回标准价 $3/$15（与 `claude-sonnet-4-6` 同价）。

**待办（已于 2026-09-05 执行完毕）**：调价曾在 2026-09-01 前逾期未执行，seed.ts 已改为 `3`/`15` + `anthropicCache(3)`，生产 D1 已 UPDATE 至同价（`cached_input_price=0.3`、`cache_write_price=3.75`）并清除 KV `models:catalog` 缓存；一次性 SQL 脚本已删除。

### Xiaomi MiMo 定价记录

**决策**：种子数据中 `xiaomi-mimo` 文本/多模态模型定价使用官方海外价格的 cache miss、`Input ≤ 256K` 档位；TTS 系列当前官方标记为限时免费，因此暂记为 `0 / 0`。

**原因**：

- `models` 表现已支持 cache 命中价与长上下文分档（见「计费定价矩阵」），但仍无法表达夜间折扣等时间相关定价
- 选择 cache miss 基础档位能避免缓存命中假设带来的低估
- `mimo-v2.5-pro` / `mimo-v2-pro` 在 256K-1M 输入区间存在更高档位，如果长上下文使用量明显增加，需要把模型计价扩展为上下文分段计费
- `mimo-v2.5-tts`、`mimo-v2.5-tts-voiceclone`、`mimo-v2.5-tts-voicedesign`、`mimo-v2-tts` 的免费状态不是长期价格承诺，需要在官方结束免费后同步更新生产库模型价格

**节点切换（2026-08-02）**：`MIMO_BASE_URL` 从 `token-plan-sgp.xiaomimimo.com` 切到 `token-plan-cn.xiaomimimo.com`，原因是国内续订的 standard 方案价格更低。`packages/app` 与 `packages/dashboard` 两处 `wrangler.jsonc` 需保持同步，对应 e2e 断言（`packages/app/e2e/chat-completions.test.ts`）已同步更新为 cn。

### OpenCode Go 订阅直连与会话标识协议

**订阅优先语义**：配置 `OPENCODE_GO_API_KEY` 后，OpenAI 兼容直连链路（`provider-dispatch.ts` 的 `callOpenAICompatDirect`）会**优先走 OpenCode Go 订阅端点** `https://opencode.ai/zen/go/v1`，而不是各自官方 API——即 Moonshot / Xiaomi MiMo / DeepSeek 在配置了订阅 key 时实际出口是订阅池，`MOONSHOT_API_KEY` 等退化为订阅不可用时的兜底。`zai` / `qwen` / `minimax` / `meta` / `longcat` / `hy` / `opencode-go` 这些 provider 则只经订阅端点（`callViaOpenCodeGo`），没有官方直连路径。排查「为什么配了官方 key 还走别处」先看这里；要强制某 provider 不走订阅，给它的 `OpenAICompatDirectConfig` 传 `allowOpenCodeGoFallback: false`。

**会话标识（`x-opencode-session`）**：订阅端点要求每个请求带稳定会话头，用于上游按会话聚合/分流。解析优先级（`resolveOpenCodeSession`）：客户端带来的 `x-opencode-session` / `x-session-id` 头 → 基于用户特征（登录 `userId`，未登录取 `cf-connecting-ip`）做 `SHA-256("opencode-session:" + trait)` 截断拼成 UUID v4 形状的**确定性 ID**（同一用户/同一 IP 永远同一会话）→ 都没有时随机 UUID。会话头在 `routes/openai.ts` 对所有上述 provider 统一注入，provider 内部不重复解析。**注意**：这是会话归属标识、不是鉴权；不要把「每次请求生成新 UUID」当修复手段——那会把一个用户的连续对话拆成无数上游会话，破坏订阅侧按会话计的语义。

### Route Handler（route.tsx）不会自动继承祖先 layout 的 generateStaticParams

**背景**：`og-image/route.tsx` 长期被 Next.js 当作全动态路由处理，即使 `[locale]/layout.tsx` 早已声明了 `generateStaticParams()`。根因是 Next.js 内部按文件类型走两条不同的静态参数收集路径：`page.tsx` 用 `collectAppPageSegments`，会遍历整条 loader 树，因此自动拿到祖先 layout 声明的 `generateStaticParams`；`route.tsx` 用 `collectAppRouteSegments`，只读取路由文件自身的导出，不继承任何祖先声明。结果是所有 `[locale]/.../route.tsx` 只要没有自己单独声明 `generateStaticParams`，就会一直是动态路由，每次请求都现算、不进静态缓存——这条路由曾因此导致 og:image 抓取超时（Twitter/Facebook 卡片完全不带图，2.9~6.5s 无缓存响应，修复后降到几毫秒）。

**结论**：任何新增的 `[locale]/**/route.tsx` 如果希望走静态生成（尤其是 `next/og` 这类计算成本高的响应），必须在文件里单独写一份 `generateStaticParams`（通常就是 `routing.locales.map((locale) => ({ locale }))`），不能指望祖先 layout 的声明会生效；同时建议加 `export const dynamic = 'force-static'` 让意图显式化。

### Phosphor 图标在 Server Component 里必须从 `/ssr` 子路径导入

**背景**：2026-07-18 把图标库从 lucide-react 迁移到 Phosphor 时，`next build` 在 8 个营销页 Server Component（无 `use client`）和 `components/ui/spinner.tsx` 上报 `TypeError: (0 , b.createContext) is not a function`，构建直接失败。lucide-react 的图标是无状态的纯 SVG 包装组件，在 Server/Client Component 里导入方式完全一样，之前从未遇到过这类问题；Phosphor 默认导出（`@phosphor-icons/react`）内部依赖 `IconContext`（`React.createContext`）做 weight/color/size 的上下文继承，这个实现只能在 Client Component 的 React 运行时里工作，Server Component 渲染时找不到对应的 `createContext` 实现就会在模块求值阶段直接抛错。

**结论**：Phosphor 官方为此提供了单独的 SSR 版本，图标名完全一致，只是包路径不同——**没有 `'use client'` 的文件**（Server Component）必须从 `@phosphor-icons/react/ssr` 导入图标，**有 `'use client'` 的文件**（Client Component）继续从 `@phosphor-icons/react` 导入。新增用到图标的文件时，先看这个文件是不是 Server Component，选错路径本地 `next dev` 不一定会立刻报错，要跑一次 `next build` 才会在"Collecting page data"阶段暴露。

### 营销页静态文案死点击治理（issue #18 / #28）

**决策**：纯展示的营销文案用容器级 `select-none`，消除移动端误选与「看起来能点」的暗示；真实可点击的内容必须是真实 `<Link>` / `<button>`，不要用 `div + onClick` 或加假交互。范围只限营销页的短说明/装饰文案——博客正文、法务 MDX、代码块、模型 ID 等有真实复制需求的文本保持可选中。

**价格锚点契约**：`/models` 表格里的价格链到 `/pricing#<provider>`；`pricing-cards.tsx` 的 `ProviderPricingCard` 必须保留 `id={section.provider}` 与 `scroll-mt-24`，新增 provider 时不能丢，否则模型页价格链接会跳到页面顶部而不是对应厂商卡片。

**两个被证伪的假设**：营销布局的 `bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60` 是**顶部静态 header**（`(marketing)/layout.tsx`），不是 sticky/fixed，全站也没有底部固定导航条，不存在「内容看得见点不到」的遮挡。Clarity 的 dead click 对静态文本和原生 `<select>` 会误判——原生下拉点击后弹出的是 OS 菜单，DOM 无变化；不要为了指标把原生 select 换成自定义组件。

**e2e 注意**：`dev` 下目标路由首次访问会触发 Turbopack 按需编译，可能把一次正常软导航拖过断言窗口。涉及点击导航的用例要先 `page.request.get(目标路径)` 预热，并在点击前等待 `document.documentElement.dataset.navFallbackGuard === 'ready'`（issue #27 的守卫）；`user-select` 断言要落在带 `select-none` 的容器上，子元素的 computed 值不可靠。

### 多语言与国际化 (i18n)

**决策**：Dashboard 全面采用 `next-intl` 提供多语言支持。

**要点**：

- 支持包括中文、英文在内的 8 种语言。
- 语言配置文件和翻译文本由 `next-intl` 标准结构维护。
- SEO 适配多语言，`sitemap.xml` 和 `robots.txt`、JSON-LD 都考虑了多语言版本的动态生成。

### 博客内容源切换到 muicv CMS（articles 集合）

**注意 sitemap 的 24 小时缓存**：`getPublishedBlogSitemapPosts()` 走 `unstable_cache`（`PUBLIC_CONTENT_REVALIDATE_SECONDS = 86_400`，tag `blog-content`）。在 CMS 后台发布新文章后，页面最长 24h 才自然更新（无 webhook 打 tag，CMS 侧编辑不通知本站）。要立刻生效就绕过 sitemap 直接 POST IndexNow（key 与 host 见 `scripts/indexnow.ts`）。

**决策**：博客正文与元数据全部存 muicv Payload CMS 的 `articles` 集合（`site='muirouter'`，`site+locale+slug` 唯一），站点侧只保留只读客户端 `src/lib/cms-blog-client.ts`。阅读时间（`readingMinutes`）、引用来源（`sources` / `sourcePublishedAt`）是 articles 集合的可选字段；本地 `blog_posts` / `blog_post_translations` 表已 drop（迁移 `0030`），105 个 MDX 正文文件已删除。正文用 `MarkdownRenderer`（react-markdown + remark-gfm）运行时渲染，mermaid 代码块继续走 `Mermaid` 组件；`mdx-components.tsx` 与 `@next/mdx` 管线仅为 legal（terms/privacy/about）页面保留。

**取数链路**（对齐 dyqr 仓库同款模式，2026-09 迁移）：

- 运行时优先走 `MUICV_CMS` service binding（同 Cloudflare 账号内网，不出公网）；**构建期 `NEXT_PHASE === 'phase-production-build'` 与本地 `next dev`（NODE_ENV=development，platformProxy 的 binding 是 503 stub）都直接回落公网 `https://cms.muicv.com`**（env `MUICV_CMS_URL` 可覆盖）。这是 Workers Builds 场景最容易踩的坑。
- **binding.fetch 不接受相对路径**（`Invalid URL`）：必须传完整 URL，baseUrl 用虚构 host `https://muicv-cms.internal` 即可（workerd 只按 binding 路由、忽略 host）。首版用空串 + 相对路径，列表/详情页靠构建期预渲染掩盖，运行期的 og-image/sitemap 直接 500/空，2026-09-06 修复（1559ae9）。dyqr 仓库的 cms-blog-client.ts 存在同款 bug，被其 D1 降级掩盖。
- 一次全量拉 `site=muirouter` + `status=published`（limit 200，当前 112 条文档），列表/详情/sitemap/OG 图共用；locale 在 client 层映射（CMS `zh-CN` → 站点 `zh`），`publishedAt` 截取为 `YYYY-MM-DD`（页面 `formatDate` 拼 `T00:00:00.000Z` 依赖此格式）。
- locale 回退链「请求 locale → en → 第一可用」，与旧 D1 `pickTranslation` 语义一致；gpt-6-astra 这类「中文先行」文章在所有语言下仍显示原文版。详情页按 `documentLocale !== 请求 locale` 显示「暂无译文」提示条（2026-09-06）。
- 运行期 CMS 返回空列表视为故障：`loadCmsBlogDocuments` 抛错让 `unstable_cache` 保留旧值，也不把空结果缓存一整天；构建期允许为空，详情页 `generateStaticParams` 返回 `[]` 降级按需 ISR，不阻断构建。

**发文流程与缓存刷新机制（无需修改业务代码）**：

- **新模型发布文章清单**：先发 muicv CMS（或 MCP `upsert_article`，`site=muirouter`）填齐 `summary` / `seoTitle` / `seoDescription` / `sources` 并置为 `published` → 跑 `pnpm --dir packages/dashboard run check:cms-seo` 校验 meta 长度 → 刷新缓存（升 `BLOG_CACHE_VERSION` 后访问 `/sitemap.xml` 自动增量推送新增语言 URL，或手动执行 `pnpm --dir packages/dashboard run submit:indexnow -- --slug <slug>`）→ 确认 IndexNow 已推送成功。
- 在 muicv CMS 后台（或 MCP `upsert_article`，`site=muirouter`）新建文档、填齐 summary / seoTitle / seoDescription / sources，置为 published；新增文章/语言本身不需要修改仓库代码。
- 博文列表走 24h `unstable_cache`，若需立刻同步最新文章上线，提供三种无需修改 TypeScript 代码的刷新方式：
  1. **方案 A（无需重新构建，线上秒级生效）**：在 Cloudflare Dashboard（Worker Settings -> Variables）中修改环境变量 `BLOG_CACHE_VERSION`（例如修改为新版本或当天日期），保存并部署后 Worker 运行时通过 `getCloudflareContext().env` 动态读取，缓存键立即失效回源 CMS。
  2. **方案 B（改配置文件变量）**：修改 `packages/dashboard/wrangler.jsonc` 中的 `vars.BLOG_CACHE_VERSION`（可改为具体版本号，或设为 `"auto"`）。设为 `"auto"` 时每次构建会自动关联 Build ID / Commit SHA。
  3. **方案 C（构建期环境变量 / 重跑构建）**：在 Cloudflare Workers Builds 构建变量或命令行指定 `BLOG_CACHE_VERSION=xxx` 或 `CONTENT_VERSION=xxx` 执行构建；或在配置为 `"auto"` 时在 Cloudflare 控制台直接点击「Retry deployment」重跑构建即可。

### 数据库迁移（D1 / Drizzle）与数据回填原则

**严格区分 Schema 迁移（DDL）与数据管理（DML）**：

- **`packages/shared-db/drizzle/*.sql` 仅且只用于表结构变更**（如 `CREATE TABLE`、`ALTER TABLE`、`DROP TABLE`、`CREATE INDEX` 等）。
- **严禁将数据回填、运营数据调整作为 Drizzle Migration 提交**：
  - 例如模型价格调整、模型元数据回填（`display_name`、`context_length`、`metadata_json`）等，属于业务数据操作。
  - 混入 migration 会导致历史迁移文件持续膨胀、不可逆修改风险，以及新环境初始化跑迁移时执行大量不必要的 UPDATE。
- **数据初始化与变更标准路径**：
  1. **种子数据（Seed）**：基础模型数据维护在 `packages/app/src/db/seed.ts` 与 `seed-models.sql` 中，生成 SQL 采用 `INSERT INTO ... VALUES ... ON CONFLICT(id) DO UPDATE SET ...` 语法，避免覆盖已有元数据列。
  2. **数据回填与批量更新**：存放于 `packages/app/scripts/sql/`（如 `backfill-model-metadata.sql`），或作为一次性临时脚本存放于 `scripts/`，通过 `wrangler d1 execute DB --local/--remote --file=...` 独立执行。

### 博客评论组件（Awesome Comment）远程加载与已知坑

**集成方式**：`src/components/marketing/awesome-comment.tsx` 运行时从 unpkg 拉远程 ESM（`webpackIgnore`），版本 pin 在 4 处字符串（tsx 的 cssUrl + 两个 import()、`remote-modules.d.ts` 的 declare module），升级必须同步改，测试里 `vi.mock` 的 URL 也要对齐。`@roudanio/awesome-auth` 与 `awesome-comment` 版本独立演进，查 npm 最新版再升。

**「评论区无样式」根因（2026-09-06 定位，2026-09-07 随上游 0.12.1 解决）**：0.10.10 与 0.12.0 的 `dist/style.css` 是上游构建缺陷，**awesomecomment.org 官方站点同样中招**，不是本仓库集成的锅。daisyUI5 语义变量（`--color-primary`、`--color-base-100`、`--radius-field` 等）的 4 种定义选择器全部无法命中标准集成 DOM：`.awesome-comment [data-theme=light]`（后代式，而实际 DOM 是外层容器挂 `data-theme`，应为祖先式 `[data-theme=light] .awesome-comment`）、`.awesome-comment:has(input.ac-theme-controller...)`（要求 widget 内部渲染主题切换 input）。结果所有引用这些变量的规则（`.ac-btn`/`.ac-textarea` 等）invalid at computed-value time。**「其它站点看起来正常」是错觉**：评论列表靠无变量依赖的 utility 类和图标呈现，裸的只有 textarea / POST COMMENT 等输入控件——官方 Examples 页的 Live demo 输入区同样全裸（实测 computed 全透明、0 圆角）。修复在 awesomecomment 仓库（修正 CSS 构建的 scoping 规则后发版），本仓库 bump pin 即可（2026-09-07 已升到 0.12.1 并验证线上产物）；排查手法：对比 `getComputedStyle(root)` 里各 CSS 变量的解析值与规则引用。

### ⛔ Cache Components / PPR 不能在 Cloudflare Workers 上用

**结论**：Next 16.3 的 `cacheComponents`、`partialPrefetching`、`export const instant`、`'use cache'` 在 `@opennextjs/cloudflare` + workerd 上**一律不能开**。上游 [opennextjs-cloudflare#1225](https://github.com/opennextjs/opennextjs-cloudflare/issues/1225)、[#662](https://github.com/opennextjs/opennextjs-cloudflare/issues/662) 未修复前不要再试，1.20.2 已是最新版且文档从未声明支持。

**事故（2026-08-09 → 08-10）**：提交 `8991df5` 打开 `cacheComponents` 后，**所有需要在 Worker 里跑 React 渲染的页面全部 500**——96 条 blog/pricing SEO 页面，外加 `/keys`、`/usage`、`/oauth/authorize`，登录后台和 OAuth 授权流断了约一天。只有构建期完全静态化、直接从 R2 增量缓存吐 HTML 的页面幸存。

**根因**：Cache Components 的渲染调度依赖 `next/dist/server/app-render/app-render-scheduling.js` 里的 `createAtomicTimerGroup()`——它假设成对的 `setTimeout(cb, 0)` 会在同一轮事件循环里执行，并靠 `_idleStart` 补丁保证。workerd 的定时器语义不满足这个假设，渲染 promise 永不 resolve，Worker 挂死被运行时取消，对外是 Cloudflare `error code: 1101` / HTTP 500。

**排查手法**（下次遇到同类问题直接照做）：

1. `wrangler tail mui-api-dashboard --format json`，看是不是 `Worker's code had hung and would never generate a response`，以及 Next 那条 `cannot guarantee that Cache Components will run as expected due to the current runtime's implementation of setTimeout()` 警告。
2. 对 `.next/prerender-manifest.json` 按 `compute` 字段分组：`static` 的活、`resuming`（PPR 运行时 resume）和 `blocking`（运行时整页渲染）的死。这个对照能一次性区分「渲染路径问题」和「数据源问题」。
3. 反证数据源无辜：`/sitemap.xml` 当时同样跑 `'use cache'` + D1 却返回 200——Route Handler 不走 PPR 渲染路径。

**当前方案**：公共 D1 查询用 `unstable_cache(fn, keyParts, { revalidate: 86400, tags })`（`src/lib/public-cache.ts` 定义常量），页面用 `export const dynamic = 'force-dynamic'`。博客页已改为 muicv CMS 数据源 + `export const revalidate = 86400` 预渲染（见上文），不再受此事故影响；pricing/models 仍走 force-dynamic + D1 快照（24h `unstable_cache`）。

**不要给公共页加 Suspense 外壳**：外层 shell 一旦 flush，HTTP 状态就锁死在 200。`8991df5` 因此还引入了两个隐性问题——不存在的 slug 返回 200 + 404 页面（soft 404，会被搜索引擎当正常页收录），D1 出错时返回 200 + 骨架屏（Ahrefs 报告里的 `Is rendered page: false`）。`notFound()` 和数据读取都必须在任何 Suspense 边界之外完成，宁可整页 500 也不要 soft 200。

**防线**：`pnpm --dir packages/dashboard run build` 会在 `next build` 之后跑 `scripts/check-render-modes.ts`，只要预渲染路由里出现非 `static` 的 `compute` 就直接失败。这个检查**必须建在构建产物上**——e2e 的 webServer 跑的是 `next dev`（Node 运行时），定时器语义和 workerd 不同，根本复现不了。本地要真复现只能 `opennextjs-cloudflare build && wrangler dev`。

**私有内容隔离**：Dashboard、Admin、OAuth 与相关 API 必须保持 request-time，页面用 `export const dynamic = 'force-dynamic'`，Route Handler 保留 `connection()`（该 API 不依赖 cacheComponents）。不能给用户内容加任何共享缓存。

**OpenNext**：incremental cache **2026-09-12（`e7f4785`）曾改为 `dummy`，2026-10-15（issue #14）已接回 R2**。dummy 期间的代价比当时评估的更重：预渲染 HTML 不从边缘出，**每个请求都在 Worker 里重新渲染**，实测 `/mcp-router`、`/ai-router` TTFB 2–3s、`x-nextjs-cache` 恒为 `MISS`，移动端 LCP 因此到 5s（Core Web Vitals 直接失败）。现在配置为 `withRegionalCache(r2IncrementalCache, { mode: 'long-lived' })` + `wrangler.jsonc` 的 `NEXT_INC_CACHE_R2_BUCKET` → `site-cache`：预渲染产物先走 Cache API（区域级），未命中再读 R2，都不命中才在 Worker 渲染并回写。回退方式：把 `incrementalCache` 改回 `'dummy'` 并摘掉 R2 绑定。`queue: doQueue` 只在有 durable 增量缓存时才有意义。不配 `tagCache`：代码里没有任何 `revalidateTag` / `revalidatePath` 调用，配上只会给每次缓存查找多一次 D1 往返，而且远端 `tag-cache` 库里并没有 `revalidations` 表（配上会每次报错）。将来真要做「后台一键刷新缓存」，需要同时加回 `NEXT_TAG_CACHE_D1` binding 并建好该表。远端 D1 资源本身不删除。

**R2 增量缓存的 TTL 治理**：`site-cache` 桶已配置 lifecycle rule（前缀 `incremental-cache/`，7 天过期）——OpenNext 的 R2 key 形如 `incremental-cache/<buildId>/<hash>.cache`，每次部署换 buildId，旧条目不再可达；没有该规则会像 free-ai-api 的 KV 一样永久沉淀（2026-12 实测桶内 8908 个对象 / 1.59GB）。排查桶体积用 `wrangler r2 bucket info site-cache`（需设 `CLOUDFLARE_ACCOUNT_ID`），规则用 `wrangler r2 bucket lifecycle list site-cache` 查看。

**长尾 ISR 新鲜度修正（参考 free-ai-api，2026-12-09）**：`open-next.config.ts` 现为 `withStoredRevalidate(withRegionalCache(r2IncrementalCache, ...))`。Next 16 判定页面条目是否过期时，revalidate 只从 prerender-manifest（具体路径）或进程内存取；运行时按需生成的路径（部署后新发布的博文、非默认 locale 的 `/blog/[slug]`）不在 manifest 里，Workers isolate 又频繁更替，于是回退到「1 秒过期」默认值，`export const revalidate = 86_400` 对它们实际无效，每次请求都触发后台重渲染。包装层（`src/lib/isr-freshness-cache.ts`）按条目自带的 `value.revalidate` 判定：TTL 内把 `lastModified` 报成 now 并写入剩余 `s-maxage`（供 `fixISRHeaders` 重算），真过期则原样交给 Next 的 SWR；构建期条目没有 `value.revalidate`，原样返回。**没有照搬 free-ai-api 的 tag 失效处理**：本项目不配 tag cache，将来接回时需在同一层补 `hasBeenRevalidated` 判定。

**Workers Cache（2026-10-03 已评估，不开）**：`workers/cache` 要求 `wrangler.jsonc` 配 `cache.enabled` + 响应带 `Cache-Control`，两边 Worker 都没配，是有意为之——app 全是带 `Authorization` 的 POST/SSE，按文档自动 BYPASS，命中率为零，开了只多交请求费；dashboard 的静态资源目前不经过 Worker、免费，开了反而开始计费，而 `force-dynamic` 页本来也不发可缓存的 `Cache-Control`。唯一可能受益的是博客 OG 图（`connection()` 动态、每次重算），但它是单 entrypoint 下的个例，不值得为它全局开缓存。

**兼容性边界**：Next 16.3 已弃用 `middleware.ts`，但 OpenNext 尚未明确支持 Node Runtime `proxy.ts`，因此暂时保留 middleware，等其兼容性明确后再迁移。Worker 的 Node API/type surface 以 wrangler 生成的 `cloudflare-env.d.ts` 为准；`@types/node` 已在 f6c3431 的全量升级中到 26.x，它只影响构建/脚本侧类型，不要据此推断 Worker 运行时能力（CI/build 仍使用 Node 24）。

### SEO 重定位与品牌拼写（消解 Material UI 歧义）

**背景**：GSC 显示 muirouter.com 曝光被 Material UI / MUI X 意图主导（`mui pricing`、`muix pricing`、`mui pro`），真正的 `ai router` 只排到 pos 47-87，CTR 0.66%。

**决策**：

- 品牌统一拼写为 **`MuiRouter`（一个词）**，不再用 `MUI Router`（空格 + 大写 MUI）。后者让每个页面标题带上独立的 `MUI` token，是 Material UI 曝光的头号来源；一个词且与域名一致，仍能命中 `mui router` 品牌词。改名覆盖 `lib/seo.ts` `SITE_NAME`、根 layout `title.template`、OG 图、JSON-LD、邮件等。
- 文案/metadata 显式打出 `AI API Router / LLM Router / OpenAI-compatible / MCP server` 意图词，并**按语种本地化关键词**（de→KI、es/pt→IA + 保留 "router"、zh→AI 路由、ja→AI ルーター），不要机械直译。
- 主题集群（pillar-spoke）：支柱页 `/ai-router` + 分簇页 `/llm-router`、`/openai-compatible-router`、`/mcp-router`，共用 `(marketing)/_components/router-landing.tsx`（内容全走 i18n namespace，8 语言；内联 FAQPage / BreadcrumbList 结构化数据）。新页 canonical/hreflang 由 `buildMetadata` 自动产出，sitemap 仅需在 `pages[]` 增条目并 bump `STATIC_PAGES_UPDATED_AT`。
- 营销文案不再硬编码：`/mcp` 页此前对全部语言硬编码中文，已抽到 `mcpPage` namespace 并补齐 8 语言（代码块/endpoint/curl 保持字面，动态值用 ICU 占位符 `{url}`/`{header}`/`{path}`）。

**度量**：上线后 28 天窗口在 GSC 看 `ai router`/`router ai` 排名上行、Material UI 式曝光下降、承载页 CTR 上升（按 `dimensions=query,page` 排查蚕食）。

### 无译文页面的 canonical 与 meta 文案约束（issue #15）

**背景**：Bing 判 muirouter.com「大量同文不同 URL」——同一 slug 在 7 个语言前缀下渲染同一份英文内容且各自自指 canonical；法律页（about/privacy/terms/contact）与模型目录只有 en+zh 文案，其余 6 语言同样自指。同时 Bing 报首页 title 过长、38 个页面描述 <120 字符。

**决策**：

- `buildMetadata` 新增 `translations`（该 path 真正有译文的语言集合）。无译文的语言页**保持 200 可访问**（正文照旧回退 + 提示条），但 canonical / `og:url` / `og:locale` 收敛到**原文语言版本**（`getPrimaryLocale`：按 `config.locales` 顺序取第一个，en 优先，中文先行文章落到 zh），hreflang 只列有译文的语言，`x-default` 指向主语言。sitemap 同样只为有译文的语言收录 URL。
- 译文集合的来源：博客用 `LocalizedBlogPost.availableLocales`（由同 slug 文档分组推导），法律页用 `legal-content.ts` 的 `getLegalDocLocales()`（由 MDX loader 表推导，加了 ja 译本就自动生效），contact / models 用 `BILINGUAL_CONTENT_LOCALES`。
- **新增语言内容时**：`about`/`contacts` 等只有中英两套的页面，文案放在 `src/lib/page-meta.ts`（页面与测试共用一份来源），并把该语言加进对应常量；否则它会继续通过 canonical 指向英文版。
- **文案硬约束**（`src/lib/meta-copy.test.ts` 会拦）：描述 ≥120 字符（Bing 判过短的阈值，CJK 也按字符数算；写入目标 120–160）、标题含 layout 模板 ` | MuiRouter` 后显示宽度 ≤65（CJK 按 2 计）、标题不再自带 `- MuiRouter`（品牌重复）。测试按命名约定自动发现 meta 面：顶层 `metadata` + 各 namespace 的 `metaTitle`/`metaDescription` 或 `.metadata.{title,description}`——新页面照这个约定写就自动被覆盖。
- 博客标题与描述有两套文案，别再混用：`title` / `summary` 是读者可见的 H1 与摘要，`seoTitle` / `seoDescription` 只进 `<title>` 与 meta description（`cms-blog-client.ts` 读取，缺失才回退）。**`seoTitle` 不带品牌后缀**（`title.template` 会追加 ` | MuiRouter`，代码里也有 `stripBrandSuffix` 兜底），且「seoTitle + ` | MuiRouter`」显示宽度 ≤65（CJK 计 2）；`seoDescription` 120–160 字符。2026-10-15 已按此规则把 126 篇文档的 114 条 seoTitle 与 23 条 seoDescription 全部改写入库（muicv D1 `articles`，回滚脚本当时留在 /tmp），发新文章时按 `.agents/skills/model-pricing-and-announcement/SKILL.md` 第五步的约束直接写对。
- 改 CMS 文案只能走 Payload 后台或 D1：`articles` 集合没有对外写接口，MCP 工具只覆盖 `posts`。急用时可直接 `wrangler d1 execute muicv --remote --file=...`（表 `articles`，列 `seo_title` / `seo_description`，站点过滤 `site='muirouter'`；注意 `versions.drafts` 会另存 `_articles_v`，直改主表不会留下版本记录）。改完站点侧要等下一次构建或 24h ISR 过期才可见。

### IndexNow 手动提交脚本（Bing 重新发现，issue #4）

**背景**：Bing Webmaster 显示 muirouter.com 曝光极低，Bing Sitemaps 只发现 3 个 URL、最后抓取停留在很久之前，而实际 sitemap 早已扩展为多语言全量 URL（见上一节）。Bing 官方建议里包含"Set up IndexNow"——一个由 Bing/Yandex/Seznam/Naver 等共同支持的协议，站点主动推送 URL 而不是等搜索引擎自然重新抓取。

**决策**：

- Key 文件 `packages/dashboard/public/{key}.txt` 直接把 key 当作可公开访问的静态文件提交，**不当作 secret/env var 处理**——IndexNow 协议的验证机制本身就要求 key 文件公开可访问，加密/隐藏它没有安全收益，只会增加不必要的部署配置。`public/` 下的文件由 OpenNext 原样打包进 `.open-next/assets`，部署后由 Cloudflare Workers 在站点根路径直接提供服务，不需要额外路由。
- 提交端点选用通用的 `https://api.indexnow.org/indexnow` 而非 Bing 专属端点：提交一次即可同时通知所有参与该协议的搜索引擎。
- 只做**手动脚本**（`pnpm --dir packages/dashboard run submit:indexnow -- --dry-run`），不接入 GitHub Actions 定时任务或 Cloudflare Worker cron——仓库目前没有任何 schedule 类型的自动化先例，而这次的直接需求只是"推动一次重新发现"，人工控制发布节奏足够；`scripts/indexnow.ts` 已经把 URL 提取逻辑拆成纯函数，后续如果要接自动化触发点很容易。
- `submit-indexnow.ts` 从线上 `sitemap.xml` 现抓 URL（而不是在构建期直接调用 `sitemap()` 函数），因为后者依赖 Next.js runtime 上下文（CMS 客户端 / `getPublishedBlogSitemapPosts()`），脚本用纯 node 执行没有这个上下文。

**踩过的坑：`packages/dashboard/tsconfig.json` 缺少 `allowImportingTsExtensions`**。Node 24 原生执行 `.ts` 文件不解析 tsconfig 的 `@/*` 路径别名，只支持标准 ESM 相对路径且必须带显式 `.ts` 扩展名（如 `import { x } from './indexnow.ts'`）——这是 `packages/app/scripts/print-seed-sql.ts` 早就验证过的写法。但 dashboard 的 `tsconfig.json` `include` 是 `**/*.ts`，会把 `scripts/` 下的新文件也纳入 typecheck，而 TypeScript 默认不允许 import 路径带 `.ts` 扩展名（`TS5097`）。修复：给 `compilerOptions` 加 `"allowImportingTsExtensions": true`（前提 `noEmit`/`emitDeclarationOnly` 二选一为 true，本项目已满足）。**后续任何人在 `packages/dashboard` 下新增"要被纯 node 执行的脚本"，都会撞到同一个坑**，且 CI 目前不跑 `pnpm run typecheck`（见 TESTING.md），这个坑不会被 CI 挡住，只会在本地手动 typecheck 时暴露。

**顺手修复的 CI bug**：`.github/workflows/ci.yml` 的 `dashboard-e2e` job 一直用 `pnpm --filter dashboard`，但 `packages/dashboard/package.json` 的真实包名是 `mui-api-dashboard`——这个过滤器自建库以来从未匹配到任何包，`pnpm --filter dashboard ...` 会静默跳过并以 exit code 0 退出，导致 `dashboard-e2e` job 从未真正执行过 `packages/dashboard/e2e/` 下的任何用例（包括早就存在的 `seo.test.ts`/`auth.test.ts`/`dashboard.test.ts`/`marketing.test.ts`），但 CI 一直显示绿色。已改为 `pnpm --filter mui-api-dashboard`。**这个修复本身会让该 job 从"从未真正跑过"变成"第一次真正执行"，如果既有用例里有跟这次改动无关的失败，会在这次改动之后第一次暴露出来**，需要单独排查，不代表是这次改动引入的回归。

**测试与执行环境约束**：`packages/dashboard/scripts/indexnow.ts` 现改为纯转发 `../src/lib/indexnow.ts`（零 `@/` 别名与外部包依赖，`SITE_URL` 直接硬编码，与 `robots.ts` 硬编码 sitemap URL 是同样的取舍），既能被 `submit-indexnow.ts` 用纯 node 执行，也能被 Next.js Worker 运行时和 vitest 直接 import；`vitest.config.ts` 的 `test.include` 因此扩展为同时覆盖 `src/**/*.test.ts` 和 `scripts/**/*.test.ts`。

**发布链路自动化与 NOINDEX 修复（issue #31，2026-12-16）**：

- **发布/刷新自动增量推送**：将 IndexNow 核心逻辑抽至 `packages/dashboard/src/lib/indexnow.ts`（优先 `api.indexnow.org/indexnow`，非 200/202 或网络异常时自动回退 `yandex.com/indexnow`，失败仅 `console.warn` 不阻断页面渲染）。`loadCmsBlogDocuments()` 在非构建期的生产环境中通过 `ctx.waitUntil()` 异步执行 `syncNewBlogUrlsToIndexNow()`，对比 KV `indexnow:known-blog-urls` 基线，首次只建基线，后续仅推送新增的文章语言 URL，推送成功才更新 KV。
- **单篇精准补推 CLI**：`submit-indexnow.ts` 新增 `--slug <slug>`（支持多次或逗号分隔）与 `--locales <l1,l2,...>` 参数，可在 CMS 发布后不等待全站 sitemap 即刻定向推送单篇文章的 8 语言 URL。
- **清理 sitemap 中的 noindex 页面**：`register/layout.tsx` 已设 `noindex: true`，但 `sitemap.ts` 仍残留 `/register` 条目，导致 Bing 持续报 NOINDEX 警告；已从 `sitemap.ts` 移除 `/register`（保留 `login` 与 `register` 页面的 `noindex: true`）。

### SEO 对比/alternative 内容页（issue #7）

**背景**：GSC 数据显示 "ai router"/"llm gateway" 等词群有搜索但排名太靠后，首页 SEO 基建已经不错，缺的是内容页承接词群，尤其是对比/alternative 类内容搜索量最集中。方案：给现有的 `RouterLanding` 模板（`_components/router-landing.tsx`）加 `variant` 分发（`features`/`comparisonTable`/后续 `toolList`），而不是新建整页模板——hero/FAQ/related/CTA 四段结构不变，只有中段主内容区形态不同。

**URL 命名**：provider 落地页（`/claude-api-gateway` 等）特意用 `-gateway` 后缀而非站内既有的 `-router` 后缀——`-router` 讲的是"多 provider 间路由切换"，`-gateway` 讲的是"单一 provider 的一站式访问入口"，两种搜索意图 GSC 数据里本就区分。

**对比表数据结构的下标对齐风险**：`comparisonRows: { label, values[] }[]` 里 `values` 按 `comparisonColumns`（页面里的字面量，如 `['MuiRouter', 'OpenRouter']`，专有名词不进 i18n）下标对齐，8 语言翻译时如果某行 `values` 顺序被打乱、或漏翻某一列，类型系统和 `messages-parity.test.ts` 都测不出语义错位（`messages-parity.test.ts` 只测数组长度/结构一致，测不出顺序）——只能人工核对。`comparisonColumns`/`toolEntries` 这类字面量数据不进 i18n 的原则同样适用于 `mcp/page.tsx` 的 `TOOL_NAMES`。

**竞品事实核验**：写 `muirouter-vs-openrouter` 前用 WebFetch 直接查了 OpenRouter 官方文档（`openrouter.ai/docs/faq`、`/docs/api-reference/overview`），不采信搜到的一堆 "OpenRouter Pricing 2026" 第三方汇总博客（这类文章本身就是本任务想做的同类内容农场产物，可信度有限）。核实到的关键事实：OpenRouter 对 token 不加价、信用卡充值收 5.5%（加密货币 5%，$0.80 起）、BYOK 每月前 100 万次请求免费之后收 5%、有限速免费模型。对比页刻意保持双向诚实（如实写 OpenRouter 模型覆盖更广、有免费模型），而不是把 MuiRouter 写成全方位碾压——单边吹嘘的对比页在这个内容品类里可信度最低、也最容易被读者/搜索引擎判定为 misleading。

**`.highlight` 高亮文字是 `white-space: nowrap`**（globals.css 用于实现底色高亮的 skew 效果），`titleHighlight` 太长时在移动端会被 hero 区块的 `overflow-hidden` 裁切掉，且不会产生页面级横向滚动条（因此不会被"有没有横向滚动"这类粗粒度视觉检查发现，需要专门在移动端截图检查 hero 标题）。已踩坑：`muirouter-vs-openrouter` 最初的 `titleHighlight`（"an honest comparison" 及各语言等价文案）在 375px 视口下被裁切，改成更短的 "head-to-head"/"正面对比"/"徹底比較" 等解决。**后续新增落地页的 `titleHighlight` 字段应参照既有页面的长度级别（如 "one API"/"every provider"，不超过约 14 个西文字符或等效宽度），不要假设长句能安全换行。**

**listicle 页刻意做角度差异化，避免关键词自相蚕食**：`openrouter-alternatives` 和 `best-llm-gateway` 的工具榜单高度重叠（MuiRouter/LiteLLM/Portkey/Cloudflare AI Gateway 都在两页出现），如果角度雷同就是自己的两个页面互相抢同一批词的排名。处理方式：前者锚定 OpenRouter 的具体痛点逐条对比、**不收录 OpenRouter 自己**（"alternatives to X" 收录 X 本身会显得奇怪）；后者是不锚定单一竞品的全品类综述，按"托管 vs 自建""独立开发者 vs 企业团队"维度组织，**收录 OpenRouter** 作为普通条目之一，FAQ 也换了三个不同的问题。`best-llm-gateway` 的 URL 不带年份（避免每年 301 链），但 metaTitle **和**可见 H1/eyebrow 都带 2026，年份本身作为 `titleHighlight`（短，安全），每年年初需要人工把 8 语言的年份字符串批量改一遍。

**messages.json 本轮膨胀到 ~1480 行、决定不拆分**：这批内容页（4 provider 页 + 4 对比/榜单页）让 8 个 locale 文件从 891-900 行涨到 ~1480 行。评估过按 namespace 拆成独立文件（如 `messages/{locale}/seo.json` 再在 `i18n/request.ts` 合并），但决定本轮不做：拆分要改全站唯一的消息加载入口 `i18n/request.ts`，爆炸半径覆盖所有页面（含 dashboard/admin 等无关部分），且目前 8 个文件从无分片先例，第一次引入分片逻辑应该单独验证、不该和内容改动混在一批交付。**如果以后再加一批内容页，届时再做一次性整体迁移**，不要每次加内容都重新纠结这个决策。

**明确排除本轮、留作后续独立任务**（避免以后重新讨论）：

- Provider 落地页加真实代码示例 slot（`codeSample` prop）——有说服力但会让文案工作量翻倍，可做 fast-follow
- `ctaPrimary`/`ctaSecondary`/`ctaButton` 在 12 个 router/gateway/comparison namespace 里高度重复（"Start free"/"View pricing" 等），理论上可挪进 `common` namespace 去重，但要动全部已上线 namespace、回归面不小于收益，值得单独一个小任务处理
- 根 layout 的 `NextIntlClientProvider` 未按需 `pick()` 消息子集，导致客户端 hydration payload 包含当前 locale 全部 messages（含无关的 dashboard/admin 内容）——这是本任务开始前就存在的架构特征，本次新增内容只是进一步放大它，不是本次引入的问题，真要收紧需要评估对 ThemeToggle/LanguageSwitcher 等客户端组件的影响，风险跟这批内容页改动不对等

### 结构化数据按页型选用（issue #25）

**背景**：Ahrefs 报 Machine readability 6、"Article missing 81/213"，抽查 `/pricing` 完全没有 JSON-LD；博客文章模板只写 `BlogPosting`。Ahrefs 未导出具体 URL 清单，按站内页型对号入座：只有博客文章是真正的文章页，对比/榜单/落地页继续用 FAQPage / ItemList / Breadcrumb。

**决策**：

- 文章实体统一由 `packages/dashboard/src/lib/json-ld.ts` 的 `buildArticleEntity` 生成（详情页与列表页共用），`@type: ['Article', 'BlogPosting']` 并列——`BlogPosting` 是 `Article` 的子类型，语义等价；部分审计/抓取工具按 `@type` 字面匹配 `Article`，只写子类型会被判缺失。**不要给列表页或营销落地页套 Article**。
- 定价页用 `Product` + `AggregateOffer`，区间由页面实际展示的单价汇总（`summarizeModelOffers`）：low 取最低输入价（起步价），high 取最高输出价，缓存命中价是条件折扣、不计入起步价；单位与页面一致（USD / 1M tokens），`offerCount` = 展示模型数。
- **不要用 `SoftwareApplication`/`WebApplication` 承载定价**：Google 要求它必须带 `aggregateRating` 或 `review`，没有真实评分体系时就是逼人伪造（#12 的教训）；`Product` 只需 `name` + `offers` 即可成立，缺评分只会让 Rich Results 给提示、不会要求造假。
- 任何 `aggregateRating`/`review` 字段都必须有真实来源；没有就整段不输出。

### MCP server 双 era 升级（2026-07-28 规范）

**背景**：自研 MCP server（`packages/app/src/routes/mcp.ts`）原实现 2025-06-18 协议。2026-07-28 规范是破坏性重写：移除 initialize 握手、完全无状态（版本/capability 走每请求 `_meta` + 头）、新增 `server/discover`、必填头校验、结果带 `resultType`。规范刚发布 10 天，主流第三方客户端（Cursor/Cline 等）大概率还未跟进，纯 2026-07-28 会让现有用户全部断开。

**决策**：双 era 服务器（规范 Versioning and Compatibility 明确支持的形态）：

- **modern（2026-07-28）**：请求带 `MCP-Protocol-Version` / `Mcp-Method` / `Mcp-Name` 头 + body `_meta`。实现 `server/discover`、`tools/list`（+`ttlMs`/`cacheScope`）、`tools/call`（+`resultType: "complete"`、`_meta.serverInfo`）；未知方法 → HTTP 404 + `-32601`；不支持版本 → 400 + `-32022`（带 supported 列表）；头不匹配 → 400 + `-32020`；notification → 202；GET/DELETE → 405。
- **legacy（2025-11-25 / 2025-06-18）**：`initialize` 握手路径，版本协商回客户端请求版本（在支持列表内），否则回最高 legacy 版本 2025-11-25；响应形状保持旧式（不加 resultType/ttlMs，避免旧客户端困惑）。
- era 检测：有版本头或 body `_meta` 带 protocolVersion → modern；`initialize` 及无头请求 → legacy。
- 顺手补了规范 MUST 的 Origin 校验（DNS rebinding 防护）：非法 Origin → 403。

**实现分层**：纯协议逻辑（常量、era 检测、头校验、base64 sentinel 解码、结果构造）抽到 `services/mcp-protocol.ts`（零 Hono 依赖、可单测），`routes/mcp.ts` 只留 Hono 传输层 + 工具定义（双 era 共用同一 `tools` 数组与 handler）。`callToolLegacy`/`callToolModern` 的差异只有结果包装。

**维护注意**：

- 新增协议版本时：`SUPPORTED_VERSIONS` / `LEGACY_VERSIONS` 加版本字符串，`/mcp` 与 `/mcp-server` 页的 protocolNote/supportItems 文案要同步改（8 语言）。
- `Mcp-Name` 支持 Base64 sentinel（`=?base64?...?=`）编码，校验时先解码再与 body 比对。
- modern 下 `ping`、`logging/setLevel`、`notifications/initialized` 已从规范移除，一律按未知方法 404 处理；`notifications/cancelled` 仅在 stdio 用，streamable-HTTP 下取消靠断开 SSE 响应流。
- 部署后验证清单：curl modern `server/discover`（带头 + `_meta`）、legacy `initialize`、GET /mcp 应 405。

### better-auth 统一用户体系

**决策**：Dashboard 使用 better-auth 管理用户认证，`user` 表同时作为业务用户表。

**要点**：

- `getAuth()` 需要异步获取 Cloudflare context 来访问 D1 binding
- 启用了 email/password 认证（最小密码长度 8）
- Cookie 通过 `nextCookies()` 插件管理
- App 端通过 API Key hash 认证，与 better-auth 无关

### Stripe 充值使用 Checkout + webhook 幂等入账

**决策**：用户自助充值采用 Stripe Checkout Session，一次性支付固定档位 `$10 / $20 / $50`，到账以 webhook 为准，不依赖前端回跳。

**原因**：

- Stripe Checkout 适合固定金额的一次性支付，落地快，减少自行处理支付表单和 SCA 的复杂度
- 回跳页不可靠，用户可能关闭页面或使用异步支付方式，必须以 webhook 作为最终入账触发点
- 通过 `recharge_logs(source, source_id)` 唯一标识和 `stripe_topup_sessions` 状态表做幂等，可以避免重复加余额
- 复用 KV 中的 `stripeCustomerId`，能保留 Stripe Customer 关联，减少重复建档

**踩过的坑：`URLSearchParams` 编码 `{CHECKOUT_SESSION_ID}` 导致 Stripe 不替换回跳占位符**（issue #26）。`buildReturnUrl` 用 `url.searchParams.set('session_id', '{CHECKOUT_SESSION_ID}')` 会把 `{}` 编码为 `%7B%7D`，Stripe `success_url` 仅识别未编码字面量 `{CHECKOUT_SESSION_ID}`，导致用户回跳带着字面量占位符且轮询/清理失效。修复：`buildReturnUrl` 仅定点将 `%7BCHECKOUT_SESSION_ID%7D` 还原为字面量（其余参数保持正常编码），同时在 `GET /api/user/top-up/session` 与前端 `useTopUpReturn` 中拦截 `{...}` / `%7B...` 占位符——前端跳过会话查询与 `topup_returned_success` 埋点，改走「充值处理中」+ 余额短轮询并清理 URL query。

### Waffo Pancake 充值与 Stripe 并存（2026-12-10）

**决策**：Waffo Pancake（MoR）作为第二个充值渠道，和 Stripe 并存而不是替换；两者共用 `recharge_logs(source, source_id)` 唯一索引做入账幂等（Waffo 用 `source='waffo_pancake'`、`source_id=paymentId`）。Stripe 流程代码未改动。

**设计要点**：

- **自有会话 ID**：Waffo 的 checkout session ID 也以 `cs_` 开头，和 Stripe 同格式，无法靠前缀区分。所以创建结账前先写 `waffo_topup_sessions`（id 是我们生成的 UUID），同时作为 `orderMerchantExternalId` 传给 Waffo，webhook 靠它找回本地会话；回跳 URL 和会话查询接口都带 `provider=waffo`（缺省 `stripe`，兼容旧链接）。
- **入账金额取自本地行**：Waffo 是 MoR，可能在商品价格之外加税，webhook 里的金额不可作为入账依据。webhook 只用来校验：小计或含税总额之一等于档位金额即通过（兼容税另加与含税两种定价）。
- **webhook 验签公钥是平台级共用的**：同一 Waffo 平台所有店铺共用一对 test / prod 公钥，任何店铺都能发出「签名有效」的事件。因此除了验签，必须再核对 `storeId === WAFFO_STORE_ID` 和 `mode === WAFFO_ENV`，并要求 `merchantProvidedBuyerIdentity` 与会话行用户一致。
- **状态码语义**：验签/店铺/环境不符 400；入账出错 500、同一会话正被处理 503（让 Waffo 重投）；已付款但校验不通过的订单返回 200 并把会话标记 `failed` + `last_error`（重试不会好转，只记录等人工核对）。
- **没有 cancelUrl**：Waffo 结账不支持取消回跳，用户中途关页只会留下一条 `created` 记录，不会出现「支付已取消」提示。
- **配置灰度**：`WAFFO_PRODUCT_IDS` 三档不全 / 密钥或环境缺失时，`GET /api/user` 不返回 `waffo`，前端自动只展示 Stripe。
- **已知窗口（与 Stripe 流程相同）**：`addWalletBalance` 成功后、写 `recharge_logs` 前崩溃，会话标记 `failed` 后被重投会重复加余额。WalletDO 的 `/add` 目前没有幂等键，彻底消除需要在 WalletDO 增加按 `source_id` 去重。
- **2026-12-16 生产漏配复盘与回跳主动查单兜底**：上线时只配置了 Waffo TEST 模式 Webhook，漏配生产模式（LIVE）Webhook，导致首笔线上 Alipay $10 充值未自动入账（人工补单后已将对应 `waffo_topup_sessions` 封口为 `credited`）。除补齐生产 Webhook 外，同步将入账逻辑收敛为共享的 `creditWaffoTopUpSession`，并在 `getWaffoTopUpSessionStatus` 中新增 Waffo GraphQL（`onetimeOrders` + `payments` 按 `orderMerchantExternalId` 查询）主动查单兜底（`waffo-reconcile.ts`），与 Webhook 共用 D1 原子 claim 与 `recharge_logs(source, source_id)` 去重，形成双保险。

**测试方式**：入账逻辑的单测用 `node:sqlite` 的真实 SQLite 执行仓库里的 migration（`src/test/sqlite-d1.ts`），而不是 mock 调用，这样原子 claim、唯一索引、并发投递这些依赖真实 SQL 语义的行为才被如实验证。

### 用量统计增加用户维度、新增用户详情页

**决策**：新增 `/admin/users/[userId]` 详情页，聚合展示指定用户的信息卡、充值记录、用量记录、按天用量统计（趋势图 + 明细表），并从用户管理、用量统计、统计分析三处提供跳转入口；`RechargeLogTable` / `UsageLogTable` / `lib/date-ranges.ts` 抽出供多处复用。充值/用量列表页同时支持 URL 参数 `userId` 预填筛选，配合详情页"查看全部"链接跳转定位。

**顺带修复的两个 bug（因无 UI 调用、一直未被发现）**：

- `GET /api/admin/user` 缺失 `rateMultiplier` 字段
- `GET /api/admin/statistics` 按 `userId` 筛选聚合数据时，模型分布未生效过滤条件

**教训**：这两个 bug 能存在这么久，是因为在这次新增详情页之前，`stats-aggregation-core.ts` 里已有的按用户维度聚合能力（`e2e/cron-aggregation.test.ts` 早就验证过聚合结果本身正确）从未真正接了前端 UI，契约层的字段缺失和过滤条件错误没有任何调用方能触发。2026-07-18 维护轮次为 `admin/users/[userId]` 补了组件测试 + 一条登录态 e2e（覆盖渲染与真实 D1 契约），就是为了避免同类"数据正确但契约层没人验证"的问题再次潜伏。

### Chat 请求体按 provider 归一化 + Gemini OpenAI 兼容翻译层（2026-07-21）

**背景**：opencode 连接本服务报 400 `Unsupported parameter: 'max_tokens'`。排查确认是本服务的问题：`/v1/chat/completions` 原样透传参数，而各上游对标准 OpenAI 参数支持不一。playground 没触发只是因为它不发 `max_tokens`。

**决策**：

- 转发前经 `lib/chat-body-normalize.ts` 归一化：openai `max_tokens`→`max_completion_tokens`（gpt-5 系列拒收旧参数，全部现役模型接受新参数）；grok strip `stop`/`presence_penalty`/`frequency_penalty`（grok-4 系推理模型发这三个会报错，xAI 文档明确）。
- google-ai-studio 经 `services/gemini-compat.ts` 做双向翻译（messages→contents / 响应与 SSE 翻译回 chat.completion 形）。此前 `callGemini` 只读 `body.contents`，任何 OpenAI 客户端（含 playground）都不可用；且路由本身强制要求 `messages`，"原生 Gemini shape 调用方"这条路径从来不存在。翻译后 usage 为 OpenAI 形，计费与 anthropic compat 一样按 `billingProvider = 'openai'` 解析；completion_tokens 含 thinking token（`thoughtsTokenCount`），比旧的 gemini 解析（只算 candidatesTokenCount）更接近上游真实计费。
- 上游错误经 `lib/errors.ts#upstreamError`：4xx（除 401/403）原状态码透传，客户端能分辨是自己的请求问题；401/403 是本服务与上游的凭证问题、连同 5xx 维持 502。

**已核实但暂不处理的兼容性差异**（有人报问题再说）：

- Moonshot temperature 范围 [0,1]（OpenAI 为 [0,2]），越界会被上游拒
- Workers AI `max_tokens` 默认 256，客户端不传会静默截断
- Gemini 翻译层暂不支持 tools / tool_choice / 图片 content，命中返回 400 说明

## Claude prompt cache

**背景**：2026-09 有用户调 Claude 缓存零命中、烧钱快，Anthropic 发邮件提醒。排查（2026-09-03）确认三条入口对缓存的支持结构性不同：

- `/v1/messages`（原生）：body 仅改写 model 字段，`cache_control` 完整透传，能否命中取决于客户端写法
- `/v1/chat/completions` → CF 网关 compat 端点：**OpenAI 格式没有 `cache_control` 的位置，结构性无法用缓存**（OpenAI 是自动缓存、Anthropic 必须显式断点，从 OpenAI SDK 迁来的客户必踩）；需引导客户迁到 `/v1/messages`（原 `docs/claude-prompt-cache-guide.md` 已随 docs/ 目录清理删除，结论保留在本节）
- `/providers/anthropic/*`（裸透传）：完全透传

**决策与修复**：

- `/v1/messages` 现透传客户端 `anthropic-beta` 头（SDK 默认丢弃，extended-cache-ttl 1h TTL 依赖它）；入站日志带 `cache_control=N` 计数，是排查零命中的关键信号
- CF AI Gateway 的"缓存"是**响应级**缓存（按请求体精确匹配），对多轮对话基本永远 miss，替代不了 Anthropic 的 prompt cache；且若精确重试命中，上游免费但平台仍按原 usage 扣客户费，存在重复计费隐患——是否对 chat 流量关闭该缓存待定
- Anthropic 真实 key 在 CF 后台 Stored Keys（代码外隐藏状态，多 key 轮换会打散 org 级缓存），排查时需人工核对后台只配了一个 key
- 判定数据在 `usage_logs.cached_input_tokens / cache_write_tokens`（后台用量表已展示），一键诊断用 `node scripts/diagnose-claude-cache.ts --user <id>`

## 关键模式

### Claim Token（一次性密钥查看）

支付成功后生成 claim token（15 分钟有效），用户通过链接领取 API Key。明文 key 存储在 D1 的 `tempRawKey` 字段，领取后立即清空。避免密钥在邮件中长期暴露。

### 并发控制

- 权威状态在 `ConcurrencyLimiterDO`，按 `userId` 管理 lease
- 默认 lease TTL 为 90 秒，每 30 秒心跳续租
- `user:{userId}.concurrency` 仅为 dashboard 展示镜像，不参与准入判断
- lease 在 response body 的 EOF / cancel / error 时释放，而不是在 middleware `finally` 中提前释放

### 花费限额与告警

- 全局告警：超过每日/每月上限时暂停整个服务
- 用户告警：24 小时冷却期防止重复通知
- 自动暂停：同时更新 KV 和 D1 状态

### API Key 有效但用户数据缺失

API Key 验证通过但 KV 中无用户数据时，自动初始化（余额=0），返回 402 而非 401。避免数据不一致导致误判为未授权。

### 营销页注册 CTA 预取与预渲染（issue #24）

**背景**：Clarity 回放显示移动端用户点「Start free」后 8 秒流失；冷缓存下 `/register` 的 TTFB 1.4s + chunk 瀑布到 domComplete 8.6s。

**决策**：

- 全站 Link 默认 `prefetch={false}` 省带宽，**唯一例外**是指向 `/register` 的营销 CTA（hero、CtaSection、RouterLanding 顶部/底部、tool list、blog 列表与详情）。
- 只靠 prefetch 不够：Next 16 的 Link prefetch 只预取 RSC payload 和 CSS，**不会预取目标路由的 JS chunk**（`next/dist/client/components/segment-cache` 没有 chunk 预加载逻辑），点击后的 chunk 瀑布仍在。
- 因此 `src/components/marketing/auth-prerender-hints.tsx` 在 marketing 布局注入 Speculation Rules：桌面 `eagerness: moderate`（悬停 200ms），移动端无 hover 改为驻留 2s 后 `eager`；`navigator.connection.saveData` 为 true 时跳过；**仅生产启用**——`next dev` 会对预渲染目标做按需编译，首次数秒，会拖慢开发并让 e2e 超时（Next 自己的 Link prefetch 也只在生产启用）。
- `/login` 不纳入 prerender：它是 `force-dynamic` 且响应带 Set-Cookie，预渲染可能被丢弃并有 cookie 副作用；header 的登录入口本来就走 Next 默认 prefetch。
- **分析脚本必须保留 prerender 守卫与生产域名门禁**：prerender 会执行页面 JS，若 GA/Clarity 在隐藏态挂载会虚增 page_view / 回放；非生产环境与预览域加载生产统计 ID 也会污染数据（issue #30）。`app/[locale]/layout.tsx` 仅在 `NODE_ENV === 'production'` 渲染 `DeferredGoogleAnalytics` 与 `DeferredClarity`，两者共用的 `use-analytics-ready.ts` 还要求 `canEnableAnalytics(window.location.hostname)`（`NODE_ENV === 'production'` 且域名属于 `muirouter.com` 及其子域）、`document.readyState === 'complete'` 且 `document.prerendering !== true`（等 `prerenderingchange` 后才放行），以同时拦住 `next dev`、`pnpm preview`（`localhost`）、E2E 与 `*.workers.dev` 预览域。改动这两个组件的挂载逻辑时不要绕开该 hook。

**验证（2026-12-14 复查）**：部署后 3 天窗口（Clarity `URL=/register` 过滤，机器人已排除）未再出现「点 Start free → 退回」形态；13 条 quick back 会话里 9 条转化为 `/keys`、`/app`、`/playground`，两条营销页出口会话均为 19 页/11 页的重度探索。注意 **Clarity 对 prerender 页面的 LCP 会报伪值**（`/register` 出现 460s：页面在隐藏上下文已绘制，激活时间未从 LCP 扣除）；读 `/register` 性能时要排除 prerender 激活会话，或改用 CrUX/PSI。

**遗留**：直接访问 `/register` 的 TTFB 冷启动与 #22 同源（2026-12-14 复查仍 2.5–3s），本轮未动基础设施（CF Cache Rule / Smart Placement），见 TODO.md。

### 客户端导航静默失败兜底（issue #27）

**背景**：移动端用户在中国网络下连点首页「查看全部模型 →」9 次毫无反应。链接本身、遮挡、stale chunk 都已排除；怀疑是 bfcache 恢复后路由队列卡死，或该链接（`prefetch={false}`）点击后 RSC 请求挂起 + 营销页没有 loading UI。

**机制（改动前务必理解）**：

- `next/link` 的点击是「先 `e.preventDefault()`，再调 `navigate()`」（`next/dist/client/app-dir/link.js` `linkClicked`）。`navigate()` 抛错或卡住时，这次点击被吞掉，**浏览器不会回落到原生跳转**——这是「点了没反应」而非「跳到错误页」的根因形态。
- Next 16 自带 `experimental.appNavFailHandling`（`next.config.ts` 已开启）：导航期间出现未捕获错误/坏 chunk 时自动 `location.href` 硬跳；它会维护 `window.next.__pendingUrl`（`navigate()` 同步置位、路由 commit 后由 `HistoryUpdater` 清除），这是判断「导航是否真的启动」的唯一现成信号。
- `src/components/navigation/client-nav-fallback.tsx` 挂在**营销页布局**（不含控制台）：旁路监听 document 点击，被 Link 接管但 `FALLBACK_DELAY_MS`（4s）内 URL 未变就 `location.assign` 硬跳。只挂营销页是因为控制台请求时页面本身可能 >4s（冷启动 + D1），同一阈值会误伤。
- 埋点口径：`client_nav_fallback` 的 `navState` 为 `pending`（请求已发出但卡住）/`idle`（路由没启动）/`unknown`（无 Next 运行时）；另有 `nav_fallback`、`bfcache_restored` 两个 Clarity 会话标签，可直接筛会话。`data-track-event` 属性的链接由守卫统一 `trackEvent`，不需要为埋点再套客户端组件。
- 关键链接的 pending 态用 `useLinkStatus()`（Next 15.3+ 公开 API），**必须由 Link 的子孙组件调用**才有正确 context（next-intl 的 `BaseLink` 直接渲染 `next/link` 并透传 children，所以可行）。见 `_components/view-all-models-link.tsx`。
- e2e `e2e/nav-fallback.test.ts` 用「捕获阶段 preventDefault」真实制造死点击，并靠 `html[data-nav-fallback-guard="ready"]` 等守卫挂载；改这个属性名要同步改测试。

**不要做的事**：不要给公开页加 `loading.tsx`/Suspense 来补反馈（soft 404/200 skeleton，见上方「Cache Components」一节）；不要为了「更快」把 `FALLBACK_DELAY_MS` 调到 1s 级——弱网下正常软导航会被误判成一次整页加载。

### 前端埋点统一走 analytics.ts（issue #23）

- 入口只有 `packages/dashboard/src/lib/analytics.ts` 的 `trackEvent(name, props?)`（Clarity 事件 + GA4 带参）与 `setCustomTag(key, value)`（Clarity 会话标签），不要直接调 `window.clarity` / `gtag`。
- 关键坑：Clarity 由 DeferredClarity 推迟到 `window.load` 才注入，而 hydration 阶段触发的事件（如 Stripe 回跳的 `topup_cancelled`）先于脚本就绪。analytics.ts 内置待发队列，`DeferredClarity` 的 `<Script onReady>` 调 `flushAnalyticsQueue()` 补发。如果日后拆分或替换 Clarity 挂载逻辑，必须保留这个 flush 时机。
- GA4 用官方 gtag stub 模式（`dataLayer.push(arguments)`），gtag.js 加载后自动重放历史消息，无需 flush。
- 新增埋点事件名保持 `topup_*` 前缀语义（漏斗：`topup_checkout_started → topup_returned_success → topup_completed`，旁路 `topup_cancelled / topup_checkout_failed`），Clarity 漏斗按事件名建。

## 环境配置

### 必需的 Secrets

**具体清单以 [DEPLOYMENT.md](./DEPLOYMENT.md) 为单一权威来源**（含必需/可选划分、默认值、配置命令），不在此处重复维护第二份清单——两份独立清单曾经出现过其中一份漏更新新增 provider 的情况（见下方「SEO 重定位」一节 README 漏加 Grok 的同类教训）。

这里只记录清单本身解释不到的决策性说明：

- `CF_TOKEN` 只在 Claude Unified Billing（原生 `/v1/messages` 透传）代付时使用，`byok` 模式下不应再配置，否则会被当作 Anthropic key 触发 401（见上方「只有 Claude 走 Unified Billing / BYOK」一节）。
- `MOONSHOT_API_KEY` / `MIMO_API_KEY` 对应的请求都不经过 CF AI Gateway，因此不会出现在 Gateway 日志里，排查问题时不要去 Gateway 后台找。

### Cloudflare Bindings

两个 package 共享同一个 D1 数据库和 KV namespace。wrangler.jsonc 中的 binding name 必须保持一致。

共享 D1 的 schema、migration 和迁移脚本统一由 `packages/shared-db` 维护。`packages/app` 和 `packages/dashboard` 只保留各自的运行时 binding，避免多个子项目各自产生一份 SQL 历史或各自维护迁移入口。

本地开发时，`packages/shared-db db:migrate:local`、`packages/app dev` 与 `packages/dashboard dev` 都应指向仓库根目录下同一份 `.wrangler/state/v3`。同时显式关闭 remote bindings，避免本地代码误连远程 D1 / KV，导致“看起来在本地调试，实际上在修改远程数据”。

## 客户端模型自动发现

### 两条互不相通的发现路径

客户端拿到模型列表的方式分两派，接入新客户端前先确认它属于哪一派：

- **调 `GET /v1/models`**：Cherry Studio、LobeChat、Cline、Roo Code、Continue、Chatbox。响应由 `packages/app/src/lib/model-public-view.ts` 组装，字段命名跟随 OpenRouter 的事实标准（`context_length` / `pricing.prompt`），识别率最高。
- **读 [models.dev](https://models.dev)**：opencode 等基于 Vercel AI SDK 的客户端。它们**不会**调 provider 的 `/v1/models`（[issue #6231](https://github.com/anomalyco/opencode/issues/6231) 至今未实现），内置 provider 的模型列表全部来自 models.dev 这个开源 TOML 数据库；自定义 provider 则必须由用户在配置里手写模型清单。

所以「让客户端只填 endpoint + key」这件事，对第二派**只能靠进 models.dev**，改我们自己的接口没有任何用。

### models.dev 收录与维护

- 提交材料由 `packages/app/scripts/gen-models-dev-toml.ts` 生成，产物在 `packages/app/dist/models-dev/`，需人工提 PR 到 [sst/models.dev](https://github.com/sst/models.dev)。
- provider 身份 `id=muirouter` / `env=MUIROUTER_API_KEY`，**合并后改不了**。
- TOML 里的 `[cost]` 是乘过 `markupRate` 的用户实付价，与 `/v1/models` 的 `pricing` 同源。这意味着我们的价格公开可见——所有同类 router（requesty / fastrouter / orcarouter）都是如此，是这个生态的常态。
- **每次加模型或调价后要重跑生成器并再提一次 PR**。models.dev 是静态 TOML + PR，没有让 provider 自助同步的机制，这是它的固有成本。
- 本机没有 bun 跑不了上游的 `script/validate.ts`；替代校验是用 python `tomllib` 解析全部产物 + 比对已合并条目的字段集合。

### 模型元数据从哪来与更新脚本规范

`models` 表的 `display_name` / `context_length` / `max_output_tokens` / `metadata_json` 由 `packages/app/scripts/fetch-model-metadata.ts` 从 models.dev 的 `api.json` 回填——我们转售的模型在那边基本都有第一方条目，抄元数据、价格用自己的，比手写靠谱。

几个容易踩的点：

- 匹配索引要**同时按完整 key 和裸名建**：workers-ai 的 `upstreamModelId` 是 `@cf/qwen/qwen3-30b-a3b-fp8` 这种完整名，只按裸名会漏。
- 必须**优先取第一方 provider 的条目**。同一模型名在几十个转售商下都有条目，但只有原厂的能力标记和上下文长度可信。
- **更新模型的脚本跑完即删，不入仓库**：数据回填或调价生成的 SQL 脚本（如 `temp-*.sql`）执行完成后直接删除，不作为 migration 也不提交进 git 仓库。
- **只有 seed 保留完整记录**：全量模型的结构、定价与元数据完整保存在 `seed-models.sql`、`packages/dashboard/seed-models.sql` 以及 `packages/app/src/db/seed.ts` 中，便于将来新建项目或本地恢复全量数据。2026-11-22 维护轮次起 `seed.ts` 已拆分为 `src/db/seed/` 目录（helpers.ts + 按 provider 分文件：openai / google / anthropic / grok / workers-ai / moonshot / xiaomi-mimo / others），`seed.ts` 只做聚合与 `generateSeedSQL()`；接入新模型时改对应 provider 文件。**注意**：这些文件会被 `scripts/print-seed-sql.ts` 用纯 Node 执行，相互导入必须带 `.ts` 扩展名（值导入），type-only import 不受限。

### 博客缓存控制机制

前台博客列表与详情页的 `unstable_cache` 预渲染缓存**统一只由 `BLOG_CACHE_VERSION` 一个变量控制**，不引入多余变量与不可控的自动时间戳：

1. **配置文件**：修改 `packages/dashboard/wrangler.jsonc` 中的 `vars.BLOG_CACHE_VERSION`（如升级至 `"v5"`）。
2. **线上环境变量**：在 Cloudflare Dashboard Worker 环境变量中覆盖 `BLOG_CACHE_VERSION`。
   发布新博文后若需即时刷新前台缓存，只需更新该变量重新部署即可，无需修改任何 TypeScript 代码。

### models.dev 提交的两个硬约束（首次 PR 踩过）

**1. wrapper provider 必须用 `base_model`，不要复制元数据。** MuiRouter 这种路由/转售 provider，
README 的「Reuse Model Metadata with `base_model`」一节明确要求引用顶层 `models/<vendor>/<id>.toml`，
只覆写自己的 `[cost]`；requesty 等同类 provider 已全部改用这个写法。好处是上游修正 context 长度、
能力标记时我们自动跟上。生成器需要一份 models.dev 的本地 checkout 来建索引：

```bash
node packages/app/scripts/gen-models-dev-toml.ts --remote --models-dev <models.dev 路径>
```

顶层 `models/` 没收录的模型（写这段时是 `gpt-5.6`、`qwen3-30b`）才退回完整写法。
注意 `mergeDeep` 是深合并——覆写 `[cost]` 时必须给全所有档位，否则 base 的残留字段会漏进来
（目前顶层 `models/` 条目不带 cost，所以暂时无此风险，但改动生成器时要留意）。

**2. `reasoning = true` 就必须给 `reasoning_options`，`false` 则不许给。** 这是 schema 的跨字段
refinement，只查必填项的校验发现不了——首次 PR 的 CI 就栽在这。该字段描述「本 provider 怎么暴露
推理控制」，不从 base_model 继承。

我们的取值规则：chat body 原样透传给上游（`normalizeChatBody` 只动 `max_tokens` 与 grok 的三个
不支持参数），所以照抄上游第一方在 models.dev 上的声明。**唯一例外是 gemini**——
`gemini-compat.ts` 的 `translateChatRequest` 只转发 systemInstruction / maxOutputTokens /
temperature / topP / stopSequences，推理参数根本到不了模型，因此声明为空数组
（`anyapi` 对它的 Google 模型也是这么写的）。若日后给 gemini 补上 thinkingConfig 透传，
记得同步改这里。

**本机跑不了上游的 `bun run validate`**（bun-only，且 extensionless import 让 node 解析不了）。
替代方案是用 python `tomllib` 模拟 `generateModels` + `mergeBaseModel`，除必填项外**务必把上面
两条 refinement 也一起校验**。
