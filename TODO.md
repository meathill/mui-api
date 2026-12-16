# TODO

长期待办，按发现时间倒序排列；开工前先读，避免与已评估过的事项重复盘点。

## GA4 localhost 会话归零观察（2026-12-16 处理 issue #30 时登记）

- **部署后 1–2 周复核 GA4 按 `hostName` 维度数据**：确认 `localhost` 会话是否降为 0 或接近 0。如需同步清理后台分析视图，可在 GA4 管理 → 数据收集和修改 → 数据过滤器中配置排除 `hostName = localhost` 的流量。

## 营销页死点击观察（2026-11-30 处理 issue #28 时发现）

- **观察 Clarity 2–3 天**：确认 `/models`（价格链接、页头/计数）与首页 hero 的 dead/rage click 是否下降。若价格已变成链接仍被记为 dead click，说明 Clarity 对「点击后软导航」的识别也有延迟，下一次考虑点击弹浮层展示价格明细，而不是继续加 `select-none`。
- **价格链接的 Tab 顺序**：`/models` 每个非空价格都是链接，全量模型表约 200+ 个 Tab 停留点。若可访问性反馈变差，改为「每行一个详情链接 + 价格文本」或给价格链接加 `tabIndex={-1}`（前提是页头保留单一「查看完整定价」入口）。
- **原生 select 的 dead click**：Clarity 看不到 OS 级下拉菜单，可能持续把「All Providers」点击记为 dead click。除非产品决定换成自定义 Select，否则不要按该指标改架构。

## 客户端导航兜底（2026-11-30 处理 issue #27 时发现）

- **控制台侧没有同类兜底**：`ClientNavFallback` 只挂营销页，因为控制台页面本身可能要 1s+ 冷启动 + D1 查询，4s 阈值会误伤。若控制台也出现死点击，需要单独放宽阈值（8s 左右）或按路由类型区分。
- **`router.push/replace` 调用不受守卫覆盖**：守卫只监听 `<a>` 点击，语言切换、Stripe 回跳清理 query 等直接调用 router 的路径若卡住没有兜底。要覆盖需要在调用点加超时或在 router 层包一层。
- **兜底阈值与统治口径待数据校准**：部署后看 `client_nav_fallback` 的 `navState`。若 `pending` 占多数，说明是 RSC 取数/预取策略问题，考虑给模型区出口恢复 prefetch 或加路由级预取；若 `idle` 占多数，回到 bfcache 恢复后 router 状态的深挖（可试 `pageshow` persisted 时 `router.refresh()`）。

## 注册页性能（2026-11-29 处理 issue #24 时发现）

- **直接访问 `/register` 的 TTFB 1.4s（Worker 冷启动，与 issue #22 同源）**：本轮只把「营销页点击 → 注册页」链路用 Speculation Rules 预渲染藏了起来，直接落地页仍要过冷启动（2026-12-14 复查 TTFB 2.5–3s）。候选方案：给静态 HTML 加 CF Cache Rule（需评估 locale 重定向/Set-Cookie 污染与部署后清理）、评估 dashboard 去掉 `placement.smart`。先用 `wrangler tail` 拿线上 isolate 位置与耗时分布再决策。
- **`NextIntlClientProvider` 全量 messages 注入**：`app/[locale]/layout.tsx` 未传 `messages`，next-intl 会把当前 locale 的整包文案序列化进每个页面（en ~90KB、th ~154KB，注册页 HTML 里能搜到 landing page 的 key）。注册页自身很轻，主要重量在整包 messages + marketing header/footer 客户端组件。评估按 layout 分片提供 messages（根 layout 只给通用 namespace，营销/控制台各自补齐），属于跨全站改动。

## 控制台性能（2026-11-21 排查 issue #22 时发现）

- **`listUserApiKeys` 全量 KV list**（`packages/dashboard/src/lib/kv.ts`）：实现是 `kv.list({ prefix: 'apikey:' })` 列出全命名空间再按 userId 过滤，API Key 总量上千后会拖慢首屏 `GET /api/user/keys`。届时改为按 userId 维护 key 索引（如 `user:{userId}:keys` 前缀集合或 D1 索引表），避免全量遍历。

## 计费与模型目录（2026-09-05 接入 GPT-6 Astra 时发现）

- ~~`service_tier` fast/priority 未参与计费~~：已于同日修复——计费按上游回显的 `service_tier` 应用倍率（fast/priority 2×、flex 0.5×），usage_logs.tier 扩展 fast/flex 变体。
- **`gpt-6` 路由别名（备选）**：官方仅发布 `gpt-6-astra`（无短别名），平台暂不加；如用户反馈需要，可加一条 `upstreamModelId` 指向 astra 的别名条目，未来 OpenAI 发新变体时再调整映射。

## 测试覆盖缺口（2026-07-18 维护轮次盘点，已确认是真实缺口，暂不处理）

排查方法见仓库记忆 `mui-api-e2e-service-coverage`：必须同时查 `src` 与 `e2e` 两个目录，避免漏数已有覆盖。以下均已按此方法核实为真实缺口。

> 2026-09-05 维护轮次已覆盖：`routes/oauth.ts` 路由层（token/revoke 全分支单测）、dashboard `lib/kv.ts`（内存 KV 假实现全函数覆盖），已从下列清单移除。
>
> 2026-11-22 维护轮次已覆盖：`routes/admin/spending.ts`（7 端点全分支单测）、`routes/admin/users.ts`（list/user/set-concurrency/sync-wallet-mirror 单测）、`routes/admin/models.ts`（CRUD 全分支单测），已从下列清单移除。

### packages/app 路由层

- `routes/providers.ts`：`/providers/:provider/*` 原生透传代理路由层无测试（底层 credential 注入、usage 解析各自有单测，但路由自身的流式/非流式分支、计费胶水代码无测试）
- `routes/webhooks.ts`：`POST /webhooks/stripe` 路由层薄封装无测试（业务逻辑 `handleStripeWebhook` 本身在 `stripe-service.test.ts` 覆盖良好，风险较低）

### packages/dashboard

- 全部 15 个 `/api/admin/**` route.ts 无测试：`global-config`、`models/[id]`、`models`、`recharge-logs`、`recharge`、`set-concurrency`、`set-rate-multiplier`、`set-spending-limit`、`spending-stats`、`statistics`、`unsuspend-user`、`usage-summary`、`usage`、`user`、`users`
- `lib/wallet-do.ts`、`lib/top-up-service/{index,db,types,utils}.ts`（4 文件）无测试
- `lib/admin.ts`、`api.ts`、`auth.ts`、`auth-client.ts`、`email.ts`、`session.ts`、`stripe.ts`、`utils.ts` 无测试（`api.ts` 304 行相对值得优先关注；`blog-content.ts` 已随博客迁移 muicv CMS 删除，其替代 `lib/cms-blog-client.ts` 有单测）

### 脚本

- `scripts/submit-indexnow.ts` 的 CLI 编排函数（`parseArgs`/`fetchSitemapText`/`collectUrlList`/`submitToIndexNow`/`main`）无测试，且均未 `export`，要测需要先重构成可导出（纯函数部分 `scripts/indexnow.ts` 已有覆盖）

## 已知的次要缺口（2026-07-18 顺手发现，非阻塞）

- `playground-media-results.ts` 的 `toImageResult`/`downloadImage`/`downloadAudio`/`downloadVideo` 从未有测试（本轮拆分 `playground-utils.ts` 时原样保留，未新增覆盖）
- `UserDailyStatsSection` 无组件测试（依赖 `next/dynamic` 懒加载的 recharts 图表，本轮 admin/users/[userId] 测试基建范围只覆盖了 `UserProfileCard` + `UserRechargeSection`）
- `e2e/admin-users.test.ts` 只覆盖管理员 happy path，非管理员访问 `/admin/users/[userId]` 应被拒绝的场景未覆盖（需要第二个非管理员测试账号）
