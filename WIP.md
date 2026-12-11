# WIP

进行中任务与近期规划。已完成任务的明细见 git log 与对应 GitHub issue 评论，不在此处保留归档。

## 进行中：Waffo Pancake 充值接入（2026-12-10，分支 feat/waffo-pancake-topup）

目标：Waffo Pancake 作为第二个充值渠道，与 Stripe 并存；先选金额再选支付方式，失败可换另一种。

- [x] SDK 接入、`WAFFO_*` 配置、migration 0033、创建结账、webhook 入账、接口 `provider` 参数、两步 UI、8 语言文案
- [x] 单测（dashboard 451 项）、typecheck、OpenNext build 通过；test 模式 API 真实调用通过
- [ ] test 环境真实付款 + webhook 投递验证（确认税费口径：小计/含税总额）
- [x] 生产配置：`WAFFO_PRIVATE_KEY`（生产 key）已写入线上 secret，`WAFFO_MERCHANT_ID` 与 `WAFFO_ENV=prod` 已写入 vars
- [ ] 合并前：migration 0033 → 商品 publish 到生产 → 注册生产 webhook → 生产小额验证（清单见 DEPLOYMENT.md）
- [ ] 更新 `terms.mdx` / `terms.zh.mdx` 中「Stripe 是唯一支付处理方」的表述
- [ ] 验收后清理本节，并考虑给 WalletDO `/add` 加幂等键（见 DEV_NOTE）

## 进行中：admin 用户管理操作优化（2026-12-09）

目标：用户列表操作列改为图标按钮，补齐禁用与调整余额入口，详情页复用并发数/倍率编辑弹窗。

- [x] 列表：删掉「详情」操作，邮箱改为详情页链接；编辑/禁用/调整余额改为图标 + tooltip
- [x] 列表：新增禁用端点 `/api/admin/suspend-user`（WalletDO `/suspend` + 同步 `spending_limits`），禁用前二次确认
- [x] 列表：调整余额复用 `UserBalanceAdjustDialog`；两个弹窗移到 `components/admin/` 共享
- [x] 详情页：右上角新增「编辑」按钮，复用自包含的 `UserEditDialog`（并发数 + 倍率）
- [x] `packages/app` 管理端补 `/suspend-user` 端点与单测，保持 API 对称
- [x] 8 种语言文案同步；更新 e2e 入口断言，新增 `user-table` 组件测试
- [x] 单测：dashboard 344 项、app 421 项通过；typecheck、两包 build 通过
- [ ] 待用户验收后清理本节

## 进行中：issue #28 模型页/首页静态文本死点击与 rage click（2026-11-30）

目标：消除 `/models` 价格/说明与首页 hero 文案的「看起来能点」暗示，让点击价格得到真实反馈。

- [x] `/models` 页头（h1 + 说明 + footnote）加 `select-none`，并增加「查看完整定价」入口
- [x] `ModelsCatalog` 价格改为 `/pricing#<provider>` 真实链接；筛选计数、厂商标题加 `select-none`；原生 select 加 `cursor-pointer`
- [x] 定价页 provider 卡片补 `id` + `scroll-mt-24` 锚点
- [x] 首页 hero 文案容器加 `select-none`
- [x] 单测：`models-catalog.test.tsx`、`hero-section.test.tsx`
- [x] e2e：`marketing.test.ts` 补桌面 + 375px 移动端价格链接与 select-none 断言（19 项通过）
- [x] 全量单测 341 项、typecheck、build（405 条静态路由检查通过）、format 通过
- [x] 已提交并推送（commit 35a3a98，Workers Builds 8f47b6b0，20:22→20:24 UTC 成功）。线上验收：`/models` 价格均为 `/pricing#<provider>` 链接、页头容器含 `select-none`；`/zh/models` 为 `/zh/pricing#...`；`/pricing` 厂商卡片含 `id="openai"` 等锚点与 `scroll-mt-24`；首页 hero 容器含 `select-none`；`/`、`/zh`、`/models`、`/zh/models`、`/pricing` 均 200
- [x] 关闭 issue #28（2026-11-30）；issue 评论已记录改动、测试、部署与线上验收，并说明「sticky header 遮挡」假设不成立。后续按 TODO 观察 Clarity 2–3 天

## 进行中：issue #27 客户端导航静默失败兜底（2026-11-29）

目标：营销页的关键出口链接（首个案例「查看全部模型 →」）即使客户端路由卡死或吞掉点击，也必须能到达目标页。

- [x] 单测先行：`ClientNavFallback`（15 项：兜底/过滤/埋点/bfcache/单次兜底）与 `ViewAllModelsLink`（pending 态切换）
- [x] `ClientNavFallback` 挂 marketing 布局：Link 接管点击但 4s 内 URL 未变 → `location.assign` 硬跳；埋 `client_nav_fallback`（含 `navState`）与 `nav_fallback` / `bfcache_restored` 标签
- [x] 「查看全部模型」改用客户端组件，`useLinkStatus` 展示 pending 态 + `data-track-event` 点击埋点
- [x] `experimental.appNavFailHandling: true`：导航期异常/坏 chunk 由 Next 直接硬跳（已确认生产 chunk 内含 fallback 代码）
- [x] e2e：捕获阶段拦截点击制造死点击，验证 4s 后硬跳 `/models`（冷启动场景放宽到 45s 等守卫挂载）
- [x] 全量 vitest 338 项、`pnpm typecheck`、`pnpm build`（405 条静态路由检查通过）、marketing + nav-fallback e2e 17 项通过
- [x] 已推送部署（commit 6f73b79，Workers Builds f702de9f，16:09→16:11 UTC 成功）。线上验收：`/zh` HTML 含 `data-track-event="view_all_models_clicked"`；客户端 chunk `1wics7-vq-kdx.js` 含 `client_nav_fallback` 且与本地构建逐字节一致；`1es4jk__dvgwt.js` 含 Next 硬跳兜底文案（`appNavFailHandling` 已生效）；`/`、`/models`、`/zh/models` 均 200
- [x] issue 已关闭（2026-11-30）。后续跟进：观察 2–3 天 `client_nav_fallback` 的 `navState` 分布，`pending` 为主查取数/预取、`idle` 为主查 bfcache 后 router 状态，有结论再开新 issue（已记 TODO）

## 进行中：issue #25 按页型补结构化数据（2026-11-29）

目标：博客文章能被识别为 Article，`/pricing` 有与页型相符且不造假的 JSON-LD。

- [x] `lib/json-ld.ts` 新增 `buildArticleEntity` / `buildPricingOffersEntity` / `summarizeModelOffers`，博客详情页与列表页统一输出 `['Article','BlogPosting']`
- [x] `/pricing` 注入 `Product` + `AggregateOffer`：价格区间取页面实际展示的输入/输出单价，无评分字段
- [x] 单测 14 项、全量 vitest 321 项、tsc、`pnpm build`（渲染模式检查 405 静态路由）通过；本地 dev 抽样 en/zh 定价页与博客页 JSON-LD 正确
- [x] 已推送部署（778b071）。线上抽样：`/pricing`、`/zh/pricing`、`/ja/pricing` 均为 BreadcrumbList + Product/AggregateOffer（low 0.017 / high 50 / 78 个模型，canonical 与 Product.url 一致、无评分字段）；博客详情为 `['Article','BlogPosting']`，列表 25 篇同类型；首页 Organization/WebSite/FAQPage 未受影响
- [x] Google Rich Results Test（2026-11-29）：`/pricing` 检出 2 项有效（产品摘要 + 路径），仅有 2 个非严重提示（未填 aggregateRating / review），无错误
- [x] issue 已关闭（2026-11-29）。后续跟进：下次 Ahrefs 抓取核对 Article missing 比例与 Machine readability，无改善再新开 issue

## 进行中：issue #24 注册页冷加载提速（2026-11-29）

目标：营销页 CTA → `/register` 的点击路径，把 chunk 瀑布藏到点击之前。

- [x] `AuthPrerenderHints`：marketing 布局注入 Speculation Rules，Chrome/Edge 预渲染 `/register`（桌面悬停 moderate，移动端驻留 2s 后 eager，尊重 saveData；仅生产启用，next dev 会按需编译目标路由）
- [x] 6 处注册 CTA 开 `prefetch`（非 Chrome 兜底）
- [x] `useAnalyticsReady`：GA/Clarity 在 prerender 激活后才加载，避免虚增 page_view
- [x] 单测（prerender hints / analytics hook）10 项；e2e 无法覆盖（dev 下预渲染关闭），改为部署后真机/生产测量
- [x] 部署前测线上基线，部署后对比「点击 → 可交互」：已部署（worker 34aee095 / commit 08bc727）。自动化 Chrome 不触发 prerender，点击路径 4.2s → 2.1–4.2s 主要体现 prefetch 兜底；真实 Chrome 的 prerender 效果需看线上会话
- [ ] 观察 Clarity 2–3 天：确认「点 Start free → 退回」模式消失后关闭 issue #24
- 遗留（已记 TODO）：直接访问 `/register` 的 TTFB 冷启动与边缘缓存；`NextIntlClientProvider` 全量 messages 注入

## 进行中：接入 MiniMax M4、下线 Gemini 4 Argon（2026-12-05）

目标：把上游新旗舰 MiniMax M4 接入模型目录，同时清理已被官方标记 deprecated 的 Gemini 4 Argon。

- [x] 定价核对：官方 Pay-as-you-go input $0.80 / output $3.10 / 缓存读 $0.05（1M 上下文，无长上下文档位）
- [x] `seed/others.ts` 新增 `minimax-m4`（`provider: minimax`，复用 Go 订阅链路，无新代码路径）
- [x] `seed/google.ts` 移除 `gemini-4-argon`，`helpers.ts` 同步修正 Gemini 缓存注释
- [x] 重新生成 `seed-models.sql` 与 `packages/dashboard/seed-models.sql`（dashboard 副本此前漏了 0031 别名行清理，一并对齐）
- [x] 单测：`seed.test.ts`（M4 定价 + Argon 已移除）、`model-catalog-service.test.ts`（M4 取回、Argon 断言清理）
- [x] e2e fixture：`packages/app/e2e/setup.ts` 换掉 Argon 插入行
- [x] 营销页：Google 卡片去掉 Argon，新增 MiniMax 卡片（复用已有 `minimaxDesc`），8 种语言文案同步
- [x] `DEV_NOTE.md` 记录接入决策与「seed 删行要单独 DELETE」的坑
- [x] 一次性 D1 脚本已执行（新增 M4 行 + 元数据、删除 Argon 行），KV `models:catalog` 已清理；线上 `/api/models` 验收 85 个模型、含 `minimax-m4`、无 `gemini-4-argon`，临时脚本已删除
- [ ] 中文解读博文（muicv CMS）本次不写

## 待办 / 后续规划

- **GPT-6.2 Astra 与 Sol 多语言博文翻译**：中文版已于 2026-11-18 首发上线（ID 219，`gpt-6-2-astra-sol-released`）。待用户审阅批准后，按规范跟进其余 7 种语言（en/ja/de/fr/es/pt/th）的母语级翻译发布。
- **Gemini 4 Carbon 多语言博文翻译**：中文版已于 2026-11-12 首发上线（ID 218，`gemini-4-carbon-released`）。待用户审阅批准后，按规范跟进其余 7 种语言（en/ja/de/fr/es/pt/th）的母语级翻译发布。
- **Claude Fable 5.2 多语言博文翻译**：中文版已于 2026-11-10 首发上线（ID 217，`claude-fable-5-2-released`）。待用户审阅批准后，按规范跟进其余 7 种语言（en/ja/de/fr/es/pt/th）的母语级翻译发布。
- **Kimi K3.1 Pro 多语言博文翻译**：中文版已于 2026-10-24 首发上线（ID 211，`kimi-k3-1-pro-released`）。待用户审阅批准后，按规范跟进其余 7 种语言（en/ja/de/fr/es/pt/th）的母语级翻译发布。
- **DeepSeek-V4.1-Flash-1017 多语言博文翻译**：中文版已于 2026-10-17 首发上线（ID 210，`deepseek-v4-1-flash-1017-released`）。待用户审阅批准后，按规范跟进其余 7 种语言（en/ja/de/fr/es/pt/th）的母语级翻译发布。
- **Gemini 4 Argon 与 3.8 Flash 多语言博文翻译**：中文版已于 2026-10-14 首发上线（ID 209，`gemini-4-argon-3-8-flash-released`）。待用户审阅批准后，按规范跟进其余 7 种语言（en/ja/de/fr/es/pt/th）的母语级翻译发布。
- **Claude Haiku 5.5 多语言博文翻译**：中文版已于 2026-10-08 首发上线（ID 208，`claude-haiku-5-5-released`）。待用户审阅批准后，按规范跟进其余 7 种语言（en/ja/de/fr/es/pt/th）的母语级翻译发布。
  - 注：以上篇目目前只有中文文档，其余语言页因 canonical 收敛到中文版而不再被重复收录（issue #15）；补齐译文后 canonical 会自动恢复自指（`getDocumentLocales` 由 CMS 文档推导，无需改代码）。

## 进行中（feat-union 分支，2026-09-05 已 rebase 到新 master）

- **GA4 关键事件（issue #13）**：代码已完成（feat-union 提交 2e0bbc3）。合入部署后按 `docs/ga4-key-events.md`（存在于 feat-union 分支）做 DebugView 验证与后台关键事件标记。
- **AI 自主接入控制面**：未完成（feat-union 提交 c97d996 + 919f347，任务清单见该分支 WIP.md）。注意：wip 自带 2 个既有失败（meter-only.test.ts 仍走扣款）与 1 个类型错误（MUIROUTER_CONTROL 绑定未注册），恢复开发时先处理。
- 迁移文件已改名 `0029_integration_control.sql`（wrangler 按文件名跟踪已应用迁移，双 0028 虽能按字典序先后应用，但编号唯一是规范要求）。博客 drop 迁移已避开该编号，使用 `0030`。
