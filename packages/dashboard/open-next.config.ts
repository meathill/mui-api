import { defineCloudflareConfig } from '@opennextjs/cloudflare';
import r2IncrementalCache from '@opennextjs/cloudflare/overrides/incremental-cache/r2-incremental-cache';
import { withRegionalCache } from '@opennextjs/cloudflare/overrides/incremental-cache/regional-cache';
import doQueue from '@opennextjs/cloudflare/overrides/queue/do-queue';
import { withStoredRevalidate } from './src/lib/isr-freshness-cache';

// 不配 tagCache：公共内容全部走 unstable_cache 的时间式 revalidate，
// 代码里没有任何 revalidateTag/revalidatePath 调用。配上反而给每次缓存查找多一次 D1 往返。
// 将来真要做「后台一键刷新缓存」，需要同时加回 NEXT_TAG_CACHE_D1 绑定并建好 revalidations 表。
export default defineCloudflareConfig({
  // issue #14：dummy 期间预渲染 HTML 不从边缘出，每次请求都在 Worker 里重渲染
  // （实测 TTFB 2–3s、x-nextjs-cache 恒为 MISS），/mcp-router 移动端 LCP 因此崩到 5s。
  // 接回 R2（site-cache）+ 区域缓存后由 Cache API / R2 直接吐预渲染产物。
  // 外层 withStoredRevalidate 修长尾 ISR 页「1 秒过期」问题（见 src/lib/isr-freshness-cache.ts）。
  incrementalCache: withStoredRevalidate(withRegionalCache(r2IncrementalCache, { mode: 'long-lived' })),
  queue: doQueue,
});
