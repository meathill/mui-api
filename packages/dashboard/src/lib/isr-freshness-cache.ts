import type { withRegionalCache } from '@opennextjs/cloudflare/overrides/incremental-cache/regional-cache';

// 参考 free-ai-api 的 isr-freshness-cache：长尾 ISR 页（不在 prerender-manifest 里的
// 动态路由路径，例如部署后新发布的博客文章、非默认 locale 的文章页）每次请求都是
// x-nextjs-cache: STALE（s-maxage=2），每次都触发后台重渲染。
//
// 根因：Next 16 的 IncrementalCache 判断页面条目是否过期时，revalidate 秒数只从
// SharedCacheControls 取——要么是 prerender-manifest.routes[具体路径]，要么是本进程
// 内存里 set() 时记下的值。运行时按需生成的路径不在 manifest 里，Workers isolate
// 又频繁更替、内存丢失，于是回退到「1 秒后过期」（calculateRevalidate 的默认值），
// 路由上 `export const revalidate = 86_400` 对这些路径实际无效。
//
// 修复：OpenNext 写入增量缓存时会把真实 revalidate 存进条目（value.revalidate）。
// 这里包一层增量缓存，按条目自带的 revalidate 判断时间新鲜度：
// - 仍在 TTL 内：把 lastModified 报成「现在」，让 Next 的 1 秒回退也判定为新鲜（HIT）；
//   同时往缓存头里写入剩余 TTL，保证 OpenNext fixISRHeaders 算出正确的 s-maxage。
// - 已超过 TTL：原样返回，Next 照常 stale-while-revalidate 后台重生成。
// - 构建期预渲染条目没有 value.revalidate（Next 从 manifest 取值，本来就正确）：原样返回。
//
// 本项目没有配 tag cache（见 open-next.config.ts），所以不处理 tag 失效；
// 将来若接回 tag cache，需要参考 free-ai-api 在同一层处理 hasBeenRevalidated。

type IncrementalCache = Parameters<typeof withRegionalCache>[0];
type CacheEntry = NonNullable<Awaited<ReturnType<IncrementalCache['get']>>>;

// 与 OpenNext fixISRHeaders 的 SWR 值保持一致（30 天）
const STALE_WHILE_REVALIDATE_SECONDS = 60 * 60 * 24 * 30;

type IsrValue = {
  revalidate?: number | false;
  meta?: { headers?: Record<string, unknown> } & Record<string, unknown>;
} & Record<string, unknown>;

function hasHeader(headers: Record<string, unknown>, name: string): boolean {
  const lower = name.toLowerCase();
  return Object.keys(headers).some((key) => key.toLowerCase() === lower);
}

/**
 * 纯函数：按条目自带的 revalidate 修正时间新鲜度。导出供单测。
 */
export function applyStoredRevalidate<T extends CacheEntry>(entry: T, now: number): T {
  const value = entry.value as IsrValue | undefined;
  if (!value || typeof value !== 'object') return entry;
  const { revalidate } = value;
  if (typeof revalidate !== 'number' || revalidate <= 0) return entry;
  const { lastModified } = entry;
  if (typeof lastModified !== 'number' || lastModified <= 0) return entry;

  const ageSeconds = (now - lastModified) / 1000;
  if (ageSeconds >= revalidate) return entry; // 真过期：交给 Next 走 SWR

  const remaining = Math.max(1, Math.floor(revalidate - ageSeconds));
  const headers = { ...(value.meta?.headers ?? {}) };
  // 路由处理器可能自带 Cache-Control（如目录 API），尊重业务设置
  if (!hasHeader(headers, 'cache-control')) {
    headers['cache-control'] = `s-maxage=${remaining}, stale-while-revalidate=${STALE_WHILE_REVALIDATE_SECONDS}`;
  }

  return {
    ...entry,
    lastModified: now,
    value: { ...value, meta: { ...(value.meta ?? {}), headers } },
  } as T;
}

/**
 * 包装增量缓存：只改读出的副本（lastModified / 头），写入与删除透传。
 * `name` 必须透传，populate-cache 按底层缓存名决定是否灌缓存。
 */
export function withStoredRevalidate(store: IncrementalCache): IncrementalCache {
  const wrapped: IncrementalCache = {
    name: store.name,
    get: (async (key: string, cacheType?: Parameters<IncrementalCache['get']>[1]) => {
      const entry = await store.get(key, cacheType);
      if (!entry) {
        return null;
      }
      // 只处理页面缓存；fetch / composable 缓存没有 ISR 语义
      if (cacheType !== undefined && cacheType !== 'cache') {
        return entry;
      }
      return applyStoredRevalidate(entry, Date.now());
    }) as IncrementalCache['get'],
    set: (async (key, value, cacheType) => store.set(key, value, cacheType)) as IncrementalCache['set'],
    delete: (key) => store.delete(key),
  };
  return wrapped;
}
