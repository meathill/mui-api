import { describe, expect, it, vi } from 'vitest';
import { locales } from '@/i18n/config';
import {
  buildBlogArticleUrl,
  buildBlogArticleUrls,
  buildBlogUrlsFromDocuments,
  diffNewIndexNowUrls,
  extractUrlsFromSitemap,
  filterIndexNowUrls,
  INDEXNOW_ENDPOINT,
  INDEXNOW_FALLBACK_ENDPOINT,
  INDEXNOW_HOST,
  INDEXNOW_KEY_LOCATION,
  INDEXNOW_LOCALES,
  INDEXNOW_MAX_URLS_PER_REQUEST,
  notifyBlogArticleIndexNow,
  SITE_URL,
  submitIndexNowUrls,
} from './indexnow.ts';

describe('extractUrlsFromSitemap', () => {
  it('空字符串返回空数组', () => {
    expect(extractUrlsFromSitemap('')).toEqual([]);
  });

  it('sitemap 没有 url 条目时返回空数组', () => {
    const xml =
      '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>\n';
    expect(extractUrlsFromSitemap(xml)).toEqual([]);
  });

  it('按文档顺序提取多个 loc', () => {
    const xml = [
      '<urlset>',
      '<url><loc>https://muirouter.com/</loc></url>',
      '<url><loc>https://muirouter.com/blog/gpt-5-6</loc></url>',
      '<url><loc>https://muirouter.com/zh/blog/gpt-5-6</loc></url>',
      '</urlset>',
    ].join('\n');
    expect(extractUrlsFromSitemap(xml)).toEqual([
      'https://muirouter.com/',
      'https://muirouter.com/blog/gpt-5-6',
      'https://muirouter.com/zh/blog/gpt-5-6',
    ]);
  });

  it('不会把 hreflang alternate 的 href 属性误抓成 URL', () => {
    const xml = [
      '<urlset xmlns:xhtml="http://www.w3.org/1999/xhtml">',
      '<url>',
      '<loc>https://muirouter.com/blog/gpt-5-6</loc>',
      '<xhtml:link rel="alternate" hreflang="x-default" href="https://muirouter.com/blog/gpt-5-6" />',
      '<xhtml:link rel="alternate" hreflang="zh" href="https://muirouter.com/zh/blog/gpt-5-6" />',
      '</url>',
      '</urlset>',
    ].join('\n');
    expect(extractUrlsFromSitemap(xml)).toEqual(['https://muirouter.com/blog/gpt-5-6']);
  });
});

describe('IndexNow 常量与 URL 构造', () => {
  it('host 与 keyLocation 均从 SITE_URL 派生', () => {
    expect(INDEXNOW_HOST).toBe('muirouter.com');
    expect(INDEXNOW_KEY_LOCATION).toBe(`${SITE_URL}/016b4167fcb47ccc6332fc9ab8a242ab.txt`);
  });

  it('INDEXNOW_LOCALES 与站点 i18n 配置完全一致', () => {
    expect(INDEXNOW_LOCALES).toEqual(locales);
  });

  it('filterIndexNowUrls 会去重保序并跳过非法和跨 host URL', () => {
    const result = filterIndexNowUrls([
      'https://muirouter.com/',
      'https://muirouter.com/',
      'https://example.com/other',
      'not-a-url',
      '  ',
      'https://muirouter.com/zh/blog/gpt-6-3',
    ]);
    expect(result).toEqual({
      matched: ['https://muirouter.com/', 'https://muirouter.com/zh/blog/gpt-6-3'],
      skipped: ['https://example.com/other', 'not-a-url'],
    });
  });

  it('buildBlogArticleUrl 清理斜杠并对默认英文省略前缀', () => {
    expect(buildBlogArticleUrl('/gpt-6-3/', 'en')).toBe('https://muirouter.com/blog/gpt-6-3');
    expect(buildBlogArticleUrl('gpt-6-3', 'zh')).toBe('https://muirouter.com/zh/blog/gpt-6-3');
    expect(() => buildBlogArticleUrl(' / ', 'en')).toThrow('文章 slug 不能为空');
  });

  it('buildBlogArticleUrls 默认返回 8 语言 URL，支持自定义语言与去重', () => {
    expect(buildBlogArticleUrls('gpt-6-3')).toEqual([
      'https://muirouter.com/blog/gpt-6-3',
      'https://muirouter.com/zh/blog/gpt-6-3',
      'https://muirouter.com/fr/blog/gpt-6-3',
      'https://muirouter.com/es/blog/gpt-6-3',
      'https://muirouter.com/pt/blog/gpt-6-3',
      'https://muirouter.com/de/blog/gpt-6-3',
      'https://muirouter.com/th/blog/gpt-6-3',
      'https://muirouter.com/ja/blog/gpt-6-3',
    ]);
    expect(buildBlogArticleUrls('gpt-6-3', ['zh', 'en', 'zh', ''])).toEqual([
      'https://muirouter.com/zh/blog/gpt-6-3',
      'https://muirouter.com/blog/gpt-6-3',
    ]);
  });

  it('buildBlogUrlsFromDocuments 与 diffNewIndexNowUrls 去重并计算增量', () => {
    const urls = buildBlogUrlsFromDocuments([
      { slug: 'b', locale: 'zh' },
      { slug: 'a', locale: 'en' },
      { slug: 'a', locale: 'en' },
    ]);
    expect(urls).toEqual(['https://muirouter.com/blog/a', 'https://muirouter.com/zh/blog/b']);
    expect(diffNewIndexNowUrls(['https://muirouter.com/blog/a', 'https://muirouter.com/blog/c'], urls)).toEqual([
      'https://muirouter.com/blog/c',
    ]);
  });
});

describe('submitIndexNowUrls & notifyBlogArticleIndexNow', () => {
  it('空列表直接返回成功且不发请求', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const result = await submitIndexNowUrls(['https://other.com/x'], { fetchImpl: fetchMock });
    expect(result).toEqual({ ok: true, status: null, endpoint: null, submittedCount: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('超过单次上限时返回失败并 warn，不发请求', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const warnMock = vi.fn();
    const oversized = Array.from(
      { length: INDEXNOW_MAX_URLS_PER_REQUEST + 1 },
      (_, index) => `https://muirouter.com/blog/post-${index}`,
    );

    const result = await submitIndexNowUrls(oversized, { fetchImpl: fetchMock, warn: warnMock });
    expect(result.ok).toBe(false);
    expect(result.submittedCount).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(warnMock).toHaveBeenCalledTimes(1);
  });

  it('主端点返回 200 或 202 时直接成功，不再请求回退端点', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 202 }));
    const result = await submitIndexNowUrls(['https://muirouter.com/blog/gpt-6-3'], { fetchImpl: fetchMock });

    expect(result).toEqual({
      ok: true,
      status: 202,
      endpoint: INDEXNOW_ENDPOINT,
      submittedCount: 1,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('主端点非 200 或抛错时自动回退到第二个端点', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('forbidden', { status: 403 }))
      .mockResolvedValueOnce(new Response('', { status: 200 }));

    const result = await notifyBlogArticleIndexNow('gpt-6-3', {
      fetchImpl: fetchMock,
      locales: ['en', 'zh'],
    });

    expect(result).toEqual({
      ok: true,
      status: 200,
      endpoint: INDEXNOW_FALLBACK_ENDPOINT,
      submittedCount: 2,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(INDEXNOW_ENDPOINT);
    expect(fetchMock.mock.calls[1]?.[0]).toBe(INDEXNOW_FALLBACK_ENDPOINT);
  });

  it('全部端点失败时调用 warn 且不抛错', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce(new Response('rate limited', { status: 429 }));
    const warnMock = vi.fn();

    const result = await submitIndexNowUrls(['https://muirouter.com/blog/gpt-6-3'], {
      fetchImpl: fetchMock,
      warn: warnMock,
    });

    expect(result.ok).toBe(false);
    expect(result.status).toBe(429);
    expect(result.endpoint).toBe(INDEXNOW_FALLBACK_ENDPOINT);
    expect(warnMock).toHaveBeenCalledTimes(1);
  });
});
