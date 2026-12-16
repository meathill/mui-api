import { INDEXNOW_KNOWN_BLOG_URLS_KEY } from '@muirouter/shared-db/kv-keys';
import { getCloudflareContext } from '@opennextjs/cloudflare';
import { unstable_cache } from 'next/cache';
import { defaultLocale, type Locale, locales } from '@/i18n/config';
import { buildBlogUrlsFromDocuments, diffNewIndexNowUrls, SITE_URL, submitIndexNowUrls } from '@/lib/indexnow';
import { BLOG_CONTENT_TAG, PUBLIC_CONTENT_REVALIDATE_SECONDS } from '@/lib/public-cache';
import { isBuildTime, listPublishedCmsBlogDocuments, type CmsBlogDocument } from './cms-blog-client';

// 旧导入入口：路径/hreflang 的真实实现已迁到 lib/seo.ts，这里只做转发。
export { getLanguageAlternates, getLocalizedPath, getResolvedLocale } from '@/lib/seo';

export type BlogSource = {
  label: string;
  url: string;
};

export type LocalizedBlogPost = {
  slug: string;
  href: string;
  /** 实际命中文档的语言：回退时与请求 locale 不同，详情页据此显示「原文语言」提示条。 */
  documentLocale: Locale;
  /** 该 slug 真正有译文的语言，按 i18n 配置顺序。metadata 据此收敛 canonical / hreflang。 */
  availableLocales: readonly Locale[];
  title: string;
  description: string;
  /** 搜索引擎专用文案；为空时 metadata 回退到 title / description。 */
  seoTitle: string | null;
  seoDescription: string | null;
  publishedAt: string;
  sourcePublishedAt: string;
  readingMinutes: number;
  tags: readonly string[];
  sources: readonly BlogSource[];
};

export type BlogSitemapPost = {
  slug: string;
  href: string;
  publishedAt: string;
  /** 该 slug 真正有译文的语言；sitemap 只为这些语言收录 URL。 */
  locales: readonly Locale[];
};

// CJK 按每分钟 350 字、拉丁词按每分钟 200 词粗估，仅用于 CMS 未填 readingMinutes 的文章。
function estimateReadingMinutes(markdown: string): number {
  const cjkChars = (markdown.match(/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) ?? []).length;
  const latinWords = (markdown.match(/[A-Za-z0-9][A-Za-z0-9'-]*/g) ?? []).length;
  return Math.max(1, Math.round(cjkChars / 350 + latinWords / 200));
}

/** 同一 slug 的多语言文档里做 locale 回退：请求 locale → en → 第一份可用文档。
 *  与旧 D1 pickTranslation 语义一致，保证 gpt-6-astra 这类「中文先行」文章
 *  在所有语言的列表/详情里仍然可见；回退命中的文档语言记录在 documentLocale，
 *  详情页据此显示「暂无当前语言译文」提示条。 */
export function pickDocumentForLocale(group: readonly CmsBlogDocument[], locale: Locale): CmsBlogDocument | null {
  return (
    group.find((doc) => doc.locale === locale) ?? group.find((doc) => doc.locale === defaultLocale) ?? group[0] ?? null
  );
}

/** 同一 slug 下实际存在的语言，按 i18n 配置顺序（en → zh → …）。
 *  用于 hreflang、canonical 落点与 sitemap 收录范围：没有译文的语言不该被声明成独立页面。 */
export function getDocumentLocales(group: readonly CmsBlogDocument[]): Locale[] {
  return locales.filter((locale) => group.some((document) => document.locale === locale));
}

export function toLocalizedBlogPost(
  document: CmsBlogDocument,
  availableLocales: readonly Locale[] = [document.locale],
): LocalizedBlogPost {
  return {
    slug: document.slug,
    href: `/blog/${document.slug}`,
    documentLocale: document.locale,
    availableLocales,
    title: document.title,
    description: document.description,
    seoTitle: document.seoTitle,
    seoDescription: document.seoDescription,
    publishedAt: document.publishedAt,
    sourcePublishedAt: document.sourcePublishedAt ?? document.publishedAt,
    readingMinutes: document.readingMinutes ?? estimateReadingMinutes(document.bodyMarkdown),
    tags: document.tags,
    sources: document.sources,
  };
}

const PUBLIC_CONTENT_CACHE_OPTIONS = {
  revalidate: PUBLIC_CONTENT_REVALIDATE_SECONDS,
  tags: [BLOG_CONTENT_TAG],
};

export type IndexNowKvStore = {
  get: <T = unknown>(key: string, type: 'json') => Promise<T | null>;
  put: (key: string, value: string) => Promise<void>;
};

export type BlogIndexNowSyncResult = {
  action: 'noop' | 'seeded' | 'submitted' | 'failed';
  urls: string[];
};

/**
 * 对比 KV 中已记录的博客 URL 基线，把新增的博客语言 URL 提交给 IndexNow。
 * - 首次运行（KV 无基线）：仅记录当前基线，不批量提交历史文章；
 * - 有新增 URL：仅提交新增部分，成功后再写回 KV；失败仅 warn 并保留旧基线以便下次重试。
 */
export async function syncNewBlogUrlsToIndexNow(
  documents: ReadonlyArray<{ slug: string; locale: string }>,
  options: {
    kv: IndexNowKvStore;
    fetchImpl?: typeof fetch;
    warn?: (message: string) => void;
  },
): Promise<BlogIndexNowSyncResult> {
  const warn = options.warn ?? console.warn;
  const currentUrls = buildBlogUrlsFromDocuments(documents);
  if (currentUrls.length === 0) {
    return { action: 'noop', urls: [] };
  }

  let rawKnown: unknown;
  try {
    rawKnown = await options.kv.get<string[]>(INDEXNOW_KNOWN_BLOG_URLS_KEY, 'json');
  } catch (error) {
    warn(`[indexnow] 读取博客 URL 基线失败: ${error instanceof Error ? error.message : String(error)}`);
    return { action: 'failed', urls: [] };
  }

  if (!Array.isArray(rawKnown)) {
    try {
      await options.kv.put(INDEXNOW_KNOWN_BLOG_URLS_KEY, JSON.stringify(currentUrls));
      return { action: 'seeded', urls: currentUrls };
    } catch (error) {
      warn(`[indexnow] 写入博客 URL 初始基线失败: ${error instanceof Error ? error.message : String(error)}`);
      return { action: 'failed', urls: [] };
    }
  }

  const knownUrls = rawKnown.filter((item): item is string => typeof item === 'string');
  const newUrls = diffNewIndexNowUrls(currentUrls, knownUrls);
  if (newUrls.length === 0) {
    if (knownUrls.length !== currentUrls.length) {
      try {
        await options.kv.put(INDEXNOW_KNOWN_BLOG_URLS_KEY, JSON.stringify(currentUrls));
      } catch (error) {
        warn(`[indexnow] 更新博客 URL 快照失败: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return { action: 'noop', urls: [] };
  }

  const result = await submitIndexNowUrls(newUrls, {
    fetchImpl: options.fetchImpl,
    warn,
  });
  if (!result.ok) {
    return { action: 'failed', urls: newUrls };
  }

  try {
    await options.kv.put(INDEXNOW_KNOWN_BLOG_URLS_KEY, JSON.stringify(currentUrls));
  } catch (error) {
    warn(`[indexnow] 推送成功但更新博客 URL 基线失败: ${error instanceof Error ? error.message : String(error)}`);
  }

  return { action: 'submitted', urls: newUrls };
}

async function scheduleBlogIndexNowSync(documents: readonly CmsBlogDocument[]): Promise<void> {
  if (isBuildTime() || process.env.NODE_ENV !== 'production' || documents.length === 0) {
    return;
  }

  try {
    const { env, ctx } = await getCloudflareContext({ async: true });
    if (env.NEXT_PUBLIC_SITE_URL !== SITE_URL || !env.KV) {
      return;
    }

    ctx.waitUntil(
      syncNewBlogUrlsToIndexNow(documents, { kv: env.KV }).catch((error) => {
        console.warn('[indexnow] 同步新增博客 URL 失败:', error);
      }),
    );
  } catch {
    // 非 Cloudflare Worker 运行时（如本地 Node 或单测环境）忽略
  }
}

async function loadCmsBlogDocuments(): Promise<CmsBlogDocument[]> {
  const documents = await listPublishedCmsBlogDocuments();
  // 运行期 CMS 返回空多半是故障：抛错让 unstable_cache 保留旧值，也避免把空结果缓存一整天。
  // 构建期允许为空（CMS 尚未 seed 时降级为按需 ISR，不阻断构建）。
  if (documents.length === 0 && !isBuildTime()) {
    throw new Error('muicv CMS 返回空文章列表，疑似故障，拒绝缓存空结果');
  }
  await scheduleBlogIndexNowSync(documents);
  return documents;
}

/**
 * 获取当前博文缓存版本。
 *
 * 全局统一使用 BLOG_CACHE_VERSION 一个变量控制：
 * 1. 运行时环境变量：在 Cloudflare Dashboard（Worker Settings -> Variables）中修改 BLOG_CACHE_VERSION，线上即时生效。
 * 2. 配置文件变量：修改 packages/dashboard/wrangler.jsonc 中的 vars.BLOG_CACHE_VERSION。
 * 3. 构建期环境变量：在 CI 或命令行指定 BLOG_CACHE_VERSION。
 */
export async function getBlogCacheVersion(): Promise<string> {
  if (!isBuildTime() && process.env.NODE_ENV !== 'development') {
    try {
      const { env } = await getCloudflareContext({ async: true });
      const runtimeVersion = env.BLOG_CACHE_VERSION;
      if (typeof runtimeVersion === 'string' && runtimeVersion.trim()) {
        return runtimeVersion.trim();
      }
    } catch {
      // 非 Cloudflare Worker 运行时（如本地测试或纯 Node 环境）忽略
    }
  }

  return process.env.BLOG_CACHE_VERSION?.trim() || 'v5';
}

async function getCmsBlogDocuments(): Promise<CmsBlogDocument[]> {
  const version = await getBlogCacheVersion();
  return unstable_cache(loadCmsBlogDocuments, [`cms-blog-documents-${version}`], PUBLIC_CONTENT_CACHE_OPTIONS)();
}

export async function getLocalizedBlogPosts(locale: Locale): Promise<LocalizedBlogPost[]> {
  const documents = await getCmsBlogDocuments();
  const groupsBySlug = new Map<string, CmsBlogDocument[]>();
  for (const document of documents) {
    const group = groupsBySlug.get(document.slug) ?? [];
    group.push(document);
    groupsBySlug.set(document.slug, group);
  }

  return [...groupsBySlug.values()]
    .map((group) => {
      const representative = pickDocumentForLocale(group, locale);
      return representative ? toLocalizedBlogPost(representative, getDocumentLocales(group)) : null;
    })
    .filter((post): post is LocalizedBlogPost => post !== null)
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || a.slug.localeCompare(b.slug));
}

async function findCmsBlogGroup(slug: string): Promise<CmsBlogDocument[]> {
  const documents = await getCmsBlogDocuments();
  return documents.filter((document) => document.slug === slug);
}

export async function getLocalizedBlogPost(slug: string, locale: Locale): Promise<LocalizedBlogPost | null> {
  const group = await findCmsBlogGroup(slug);
  const document = pickDocumentForLocale(group, locale);
  return document ? toLocalizedBlogPost(document, getDocumentLocales(group)) : null;
}

/** 详情页正文：返回该 locale（含回退）文章的 Markdown 原文。 */
export async function getBlogContent(slug: string, locale: Locale): Promise<string | null> {
  const document = pickDocumentForLocale(await findCmsBlogGroup(slug), locale);
  return document?.bodyMarkdown ?? null;
}

export async function getPublishedBlogSitemapPosts(): Promise<BlogSitemapPost[]> {
  const documents = await getCmsBlogDocuments();
  const groupsBySlug = new Map<string, CmsBlogDocument[]>();
  for (const document of documents) {
    const group = groupsBySlug.get(document.slug) ?? [];
    group.push(document);
    groupsBySlug.set(document.slug, group);
  }

  // documents 已按 publishedAt 倒序，分组首条即该 slug 的最新文档。
  return [...groupsBySlug.entries()].map(([slug, group]) => ({
    slug,
    href: `/blog/${slug}`,
    publishedAt: group[0].publishedAt,
    locales: getDocumentLocales(group),
  }));
}
