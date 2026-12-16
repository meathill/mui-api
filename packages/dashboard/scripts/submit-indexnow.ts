/**
 * 把 sitemap.xml 或指定博客文章 slug 的 URL 提交给 IndexNow（同时通知 Bing / Yandex /
 * Seznam / Naver 等参与该协议的搜索引擎），用于推动搜索引擎及时发现最新页面。
 *
 * 用法:
 *   node scripts/submit-indexnow.ts [--dry-run] [--sitemap-url https://muirouter.com/sitemap.xml]
 *   node scripts/submit-indexnow.ts [--dry-run] --slug <slug> [--locales en,zh,...]
 *
 * --dry-run 只打印将要提交的 host / keyLocation / URL 数量与列表，不发起真实 POST。
 * --sitemap-url 默认读取线上 https://muirouter.com/sitemap.xml，可覆盖为本地 dev server 地址联调。
 * --slug 提交指定博客文章的语言 URL（支持多次传入或逗号分隔），不依赖读取 sitemap。
 * --locales 配合 --slug 指定语言列表（默认全部 8 种语言）。
 *
 * 注意：不带 --dry-run 直接运行会向 IndexNow 端点发起真实提交，
 * 请确认站点已部署、key 文件与目标页面已可公开访问后再执行。
 */

import {
  buildBlogArticleUrls,
  DEFAULT_SITEMAP_URL,
  extractUrlsFromSitemap,
  filterIndexNowUrls,
  INDEXNOW_ENDPOINT,
  INDEXNOW_HOST,
  INDEXNOW_KEY_LOCATION,
  INDEXNOW_LOCALES,
  INDEXNOW_MAX_URLS_PER_REQUEST,
  submitIndexNowUrls,
} from './indexnow.ts';

export interface CliOptions {
  sitemapUrl: string;
  dryRun: boolean;
  slugs: string[];
  locales?: string[];
}

function splitCommaItems(raw: string): string[] {
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export function parseArgs(argv: string[]): CliOptions {
  let sitemapUrl = DEFAULT_SITEMAP_URL;
  let dryRun = false;
  const slugs: string[] = [];
  let locales: string[] | undefined;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--') {
      continue;
    }
    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }

    if (arg === '--sitemap-url') {
      const next = argv[index + 1];
      if (!next) {
        throw new Error('参数缺少值: --sitemap-url');
      }
      sitemapUrl = next;
      index += 1;
      continue;
    }

    if (arg === '--slug') {
      const next = argv[index + 1];
      if (!next) {
        throw new Error('参数缺少值: --slug');
      }
      const parsedSlugs = splitCommaItems(next);
      if (parsedSlugs.length === 0) {
        throw new Error('--slug 不能为空');
      }
      for (const slug of parsedSlugs) {
        if (!slugs.includes(slug)) {
          slugs.push(slug);
        }
      }
      index += 1;
      continue;
    }

    if (arg === '--locales') {
      const next = argv[index + 1];
      if (!next) {
        throw new Error('参数缺少值: --locales');
      }
      const parsedLocales = splitCommaItems(next);
      if (parsedLocales.length === 0) {
        throw new Error('--locales 不能为空');
      }
      locales = Array.from(new Set([...(locales ?? []), ...parsedLocales]));
      index += 1;
      continue;
    }

    throw new Error(`不支持的参数: ${arg}`);
  }

  try {
    new URL(sitemapUrl);
  } catch {
    throw new Error(`--sitemap-url 不是合法的 URL: ${sitemapUrl}`);
  }

  return { sitemapUrl, dryRun, slugs, locales };
}

export async function fetchSitemapText(sitemapUrl: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const response = await fetchImpl(sitemapUrl);
  if (!response.ok) {
    throw new Error(`获取 sitemap 失败 (${response.status}): ${sitemapUrl}`);
  }
  return response.text();
}

export function collectUrlList(xml: string): string[] {
  const urls = extractUrlsFromSitemap(xml);
  if (urls.length === 0) {
    throw new Error('sitemap 中没有解析到任何 <loc> URL，中止提交');
  }

  const { matched, skipped } = filterIndexNowUrls(urls);
  if (skipped.length > 0) {
    console.warn(`跳过 ${skipped.length} 个非 ${INDEXNOW_HOST} 或非法 URL：`, skipped);
  }

  if (matched.length === 0) {
    throw new Error(`过滤 host 后没有剩余 URL 可提交（期望 host: ${INDEXNOW_HOST}）`);
  }

  if (matched.length > INDEXNOW_MAX_URLS_PER_REQUEST) {
    throw new Error(
      `URL 数量 ${matched.length} 超过 IndexNow 单次请求上限 ${INDEXNOW_MAX_URLS_PER_REQUEST}，需要先实现分批提交`,
    );
  }

  return matched;
}

export async function resolveUrlList(
  options: CliOptions,
  fetchImpl: typeof fetch = fetch,
): Promise<{ sourceLabel: string; urlList: string[] }> {
  if (options.slugs.length > 0) {
    const targetLocales = options.locales ?? INDEXNOW_LOCALES;
    const urls: string[] = [];
    const seen = new Set<string>();
    for (const slug of options.slugs) {
      for (const url of buildBlogArticleUrls(slug, targetLocales)) {
        if (!seen.has(url)) {
          seen.add(url);
          urls.push(url);
        }
      }
    }
    return {
      sourceLabel: `文章 slug (${options.slugs.join(', ')})`,
      urlList: urls,
    };
  }

  const xml = await fetchSitemapText(options.sitemapUrl, fetchImpl);
  return {
    sourceLabel: `sitemap (${options.sitemapUrl})`,
    urlList: collectUrlList(xml),
  };
}

function printUsage(): void {
  console.log('用法:');
  console.log('  node scripts/submit-indexnow.ts [--dry-run] [--sitemap-url <url>]');
  console.log('  node scripts/submit-indexnow.ts [--dry-run] --slug <slug> [--locales en,zh,...]');
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  try {
    if (argv.includes('--help')) {
      printUsage();
      return;
    }

    const options = parseArgs(argv);
    const { sourceLabel, urlList } = await resolveUrlList(options);
    console.log(`读取 ${sourceLabel}`);

    if (options.dryRun) {
      console.log('[dry-run] 不会真正发起提交，仅打印统计信息：');
      console.log(`[dry-run] host: ${INDEXNOW_HOST}`);
      console.log(`[dry-run] keyLocation: ${INDEXNOW_KEY_LOCATION}`);
      console.log(`[dry-run] endpoint: ${INDEXNOW_ENDPOINT}`);
      console.log(`[dry-run] URL 数量: ${urlList.length}`);
      for (const url of urlList.slice(0, 20)) {
        console.log(`[dry-run]   ${url}`);
      }
      if (urlList.length > 20) {
        console.log(`[dry-run]   ...(共 ${urlList.length} 条)`);
      }
      return;
    }

    const result = await submitIndexNowUrls(urlList, { warn: console.warn });
    if (!result.ok) {
      throw new Error(`IndexNow 提交失败: ${result.error ?? '未知错误'}`);
    }

    console.log(
      `IndexNow 提交成功（${result.endpoint}），状态码 ${result.status}，共提交 ${result.submittedCount} 条 URL。`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    console.log();
    printUsage();
    process.exitCode = 1;
  }
}

if (process.argv[1]?.endsWith('submit-indexnow.ts')) {
  void main();
}
