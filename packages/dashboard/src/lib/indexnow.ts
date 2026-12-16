/**
 * IndexNow 提交所需的常量、URL 构造与提交函数。
 *
 * 本文件保持零 `@/` 与零外部包导入，以便：
 * 1. Next.js / OpenNext Worker 在发布与缓存刷新链路中直接导入；
 * 2. `packages/dashboard/scripts/submit-indexnow.ts` 通过 `scripts/indexnow.ts`
 *    用纯 Node 24 直接执行（Node 原生运行 .ts 不解析 tsconfig 的 `@/*` 别名）。
 */

export const SITE_URL = 'https://muirouter.com';
export const INDEXNOW_KEY = '016b4167fcb47ccc6332fc9ab8a242ab';
export const INDEXNOW_HOST = new URL(SITE_URL).hostname;
export const INDEXNOW_KEY_LOCATION = `${SITE_URL}/${INDEXNOW_KEY}.txt`;
export const DEFAULT_SITEMAP_URL = `${SITE_URL}/sitemap.xml`;
export const INDEXNOW_ENDPOINT = 'https://api.indexnow.org/indexnow';
export const INDEXNOW_FALLBACK_ENDPOINT = 'https://yandex.com/indexnow';
export const INDEXNOW_ENDPOINTS = [INDEXNOW_ENDPOINT, INDEXNOW_FALLBACK_ENDPOINT] as const;
export const INDEXNOW_MAX_URLS_PER_REQUEST = 10_000;
export const INDEXNOW_DEFAULT_LOCALE = 'en';
export const INDEXNOW_LOCALES = ['en', 'zh', 'fr', 'es', 'pt', 'de', 'th', 'ja'] as const;

export interface IndexNowSubmitResult {
  ok: boolean;
  status: number | null;
  endpoint: string | null;
  submittedCount: number;
  error?: string;
}

export interface SubmitIndexNowOptions {
  fetchImpl?: typeof fetch;
  endpoints?: readonly string[];
  warn?: (message: string) => void;
}

export function extractUrlsFromSitemap(xml: string): string[] {
  return Array.from(xml.matchAll(/<loc>([^<]+)<\/loc>/g), (match) => match[1].trim());
}

/**
 * 过滤并去重 IndexNow 待提交 URL：仅保留同 host 且合法的 URL，保持原顺序。
 */
export function filterIndexNowUrls(urls: readonly string[]): { matched: string[]; skipped: string[] } {
  const matched: string[] = [];
  const skipped: string[] = [];
  const seenMatched = new Set<string>();

  for (const rawUrl of urls) {
    const trimmed = rawUrl.trim();
    if (!trimmed) {
      continue;
    }

    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      skipped.push(rawUrl);
      continue;
    }

    if (parsed.hostname === INDEXNOW_HOST) {
      const normalized = parsed.toString();
      if (!seenMatched.has(normalized)) {
        seenMatched.add(normalized);
        matched.push(normalized);
      }
    } else {
      skipped.push(rawUrl);
    }
  }

  return { matched, skipped };
}

/**
 * 根据文章 slug 与站点 locale 构造对应的规范文章 URL。
 */
export function buildBlogArticleUrl(slug: string, locale: string): string {
  const cleanSlug = slug.trim().replace(/^\/+|\/+$/g, '');
  if (!cleanSlug) {
    throw new Error('文章 slug 不能为空');
  }
  const cleanLocale = locale.trim();
  if (!cleanLocale || cleanLocale === INDEXNOW_DEFAULT_LOCALE) {
    return `${SITE_URL}/blog/${cleanSlug}`;
  }
  return `${SITE_URL}/${cleanLocale}/blog/${cleanSlug}`;
}

/**
 * 构造单篇博客文章在指定语言集合下的完整 URL 列表（去重并保持顺序）。
 */
export function buildBlogArticleUrls(slug: string, locales: readonly string[] = INDEXNOW_LOCALES): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();

  for (const locale of locales) {
    const cleanLocale = locale.trim();
    if (!cleanLocale) {
      continue;
    }
    const url = buildBlogArticleUrl(slug, cleanLocale);
    if (!seen.has(url)) {
      seen.add(url);
      urls.push(url);
    }
  }

  return urls;
}

/**
 * 从 CMS 已发布文章列表中推导全量博客 URL（去重并按字典序排序）。
 */
export function buildBlogUrlsFromDocuments(documents: ReadonlyArray<{ slug: string; locale: string }>): string[] {
  const urls = new Set<string>();

  for (const document of documents) {
    const cleanSlug = document.slug.trim().replace(/^\/+|\/+$/g, '');
    const cleanLocale = document.locale.trim();
    if (!cleanSlug || !cleanLocale) {
      continue;
    }
    urls.add(buildBlogArticleUrl(cleanSlug, cleanLocale));
  }

  return Array.from(urls).sort();
}

/**
 * 计算当前 URL 集合相对于已知基线的新增 URL（去重并保持顺序）。
 */
export function diffNewIndexNowUrls(currentUrls: readonly string[], knownUrls: readonly string[]): string[] {
  const knownSet = new Set(knownUrls);
  const diff: string[] = [];
  const seen = new Set<string>();

  for (const url of currentUrls) {
    if (!knownSet.has(url) && !seen.has(url)) {
      seen.add(url);
      diff.push(url);
    }
  }

  return diff;
}

/**
 * 向 IndexNow 提交 URL 列表：默认优先请求 api.indexnow.org，失败时自动回退到 yandex.com/indexnow。
 * 绝不抛出异常，全部失败时调用 warn 并返回 `{ ok: false, ... }`。
 */
export async function submitIndexNowUrls(
  urlList: readonly string[],
  options: SubmitIndexNowOptions = {},
): Promise<IndexNowSubmitResult> {
  const { matched } = filterIndexNowUrls(urlList);
  if (matched.length === 0) {
    return { ok: true, status: null, endpoint: null, submittedCount: 0 };
  }

  if (matched.length > INDEXNOW_MAX_URLS_PER_REQUEST) {
    const message = `URL 数量 ${matched.length} 超过 IndexNow 单次请求上限 ${INDEXNOW_MAX_URLS_PER_REQUEST}`;
    options.warn?.(`[indexnow] ${message}`);
    return { ok: false, status: null, endpoint: null, submittedCount: 0, error: message };
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const endpoints = options.endpoints ?? INDEXNOW_ENDPOINTS;
  const payload = JSON.stringify({
    host: INDEXNOW_HOST,
    key: INDEXNOW_KEY,
    keyLocation: INDEXNOW_KEY_LOCATION,
    urlList: matched,
  });

  let lastStatus: number | null = null;
  let lastEndpoint: string | null = null;
  const errors: string[] = [];

  for (const endpoint of endpoints) {
    lastEndpoint = endpoint;
    try {
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: payload,
      });
      lastStatus = response.status;

      if (response.status === 200 || response.status === 202) {
        return {
          ok: true,
          status: response.status,
          endpoint,
          submittedCount: matched.length,
        };
      }

      const bodyText = await response.text().catch(() => '');
      errors.push(`${endpoint} -> HTTP ${response.status}${bodyText ? `: ${bodyText}` : ''}`);
    } catch (error) {
      lastStatus = null;
      const reason = error instanceof Error ? error.message : String(error);
      errors.push(`${endpoint} -> ${reason}`);
    }
  }

  const errorMessage = errors.join('; ') || '未配置可用的 IndexNow 端点';
  options.warn?.(`[indexnow] 提交失败 (${matched.length} 条 URL): ${errorMessage}`);
  return {
    ok: false,
    status: lastStatus,
    endpoint: lastEndpoint,
    submittedCount: 0,
    error: errorMessage,
  };
}

/**
 * 通知 IndexNow 抓取单篇博客文章的多语言 URL；失败仅 warn，不阻断调用方。
 */
export async function notifyBlogArticleIndexNow(
  slug: string,
  options: SubmitIndexNowOptions & { locales?: readonly string[] } = {},
): Promise<IndexNowSubmitResult> {
  const warn = options.warn ?? console.warn;
  const urls = buildBlogArticleUrls(slug, options.locales);
  return submitIndexNowUrls(urls, {
    fetchImpl: options.fetchImpl,
    endpoints: options.endpoints,
    warn,
  });
}
