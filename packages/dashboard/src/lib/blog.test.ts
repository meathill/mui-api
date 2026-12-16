import { describe, expect, it, vi } from 'vitest';
import type { CmsBlogDocument } from './cms-blog-client';
import {
  getBlogCacheVersion,
  getDocumentLocales,
  type IndexNowKvStore,
  pickDocumentForLocale,
  syncNewBlogUrlsToIndexNow,
  toLocalizedBlogPost,
} from './blog';

function makeDocument(overrides: Partial<CmsBlogDocument> = {}): CmsBlogDocument {
  return {
    slug: 'codex-context-drift',
    locale: 'en',
    title: 'Codex Getting Worse Is Not Magic',
    description: 'Reduce errors, then reset context.',
    seoTitle: 'Codex Getting Worse Is Not Magic',
    seoDescription:
      'Why Codex output drifts and how reducing errors, then resetting context, keeps long agent runs usable.',
    bodyMarkdown: 'Body text for the article.',
    tags: ['Codex', 'AI coding'],
    sources: [{ label: 'Linux.do', url: 'https://linux.do/t/topic/2490104' }],
    sourcePublishedAt: '2026-06-28',
    readingMinutes: 4,
    publishedAt: '2026-07-02',
    ...overrides,
  };
}

describe('blog metadata helpers', () => {
  it('converts a CMS document to a localized blog post', () => {
    const post = toLocalizedBlogPost(makeDocument());

    expect(post).toEqual({
      slug: 'codex-context-drift',
      href: '/blog/codex-context-drift',
      documentLocale: 'en',
      availableLocales: ['en'],
      title: 'Codex Getting Worse Is Not Magic',
      description: 'Reduce errors, then reset context.',
      seoTitle: 'Codex Getting Worse Is Not Magic',
      seoDescription:
        'Why Codex output drifts and how reducing errors, then resetting context, keeps long agent runs usable.',
      publishedAt: '2026-07-02',
      sourcePublishedAt: '2026-06-28',
      readingMinutes: 4,
      tags: ['Codex', 'AI coding'],
      sources: [{ label: 'Linux.do', url: 'https://linux.do/t/topic/2490104' }],
    });
  });

  it('availableLocales 记录真正有译文的语言，按 i18n 配置顺序排列', () => {
    const group = [makeDocument({ locale: 'ja' }), makeDocument({ locale: 'zh' }), makeDocument({ locale: 'en' })];

    expect(getDocumentLocales(group)).toEqual(['en', 'zh', 'ja']);
    expect(toLocalizedBlogPost(group[1], getDocumentLocales(group)).availableLocales).toEqual(['en', 'zh', 'ja']);
  });

  it('getDocumentLocales 去重同语言文档（CMS 可能有多稿）', () => {
    const group = [makeDocument({ locale: 'zh' }), makeDocument({ locale: 'zh' })];

    expect(getDocumentLocales(group)).toEqual(['zh']);
  });

  it('falls back to publishedAt and estimates reading minutes when CMS omits them', () => {
    const english = makeDocument({ sourcePublishedAt: null, readingMinutes: null });
    const chinese = makeDocument({
      sourcePublishedAt: null,
      readingMinutes: null,
      bodyMarkdown: '这是一段中文正文。'.repeat(80),
    });

    expect(toLocalizedBlogPost(english).sourcePublishedAt).toBe('2026-07-02');
    expect(toLocalizedBlogPost(english).readingMinutes).toBe(1);
    expect(toLocalizedBlogPost(chinese).readingMinutes).toBe(2);
  });

  it('picks the requested locale, then falls back to English, then to the first available', () => {
    const group = [makeDocument({ locale: 'zh' }), makeDocument({ locale: 'ja' })];

    expect(pickDocumentForLocale(group, 'zh')?.locale).toBe('zh');
    expect(pickDocumentForLocale(group, 'fr')?.locale).toBe('zh');
    expect(pickDocumentForLocale([makeDocument({ locale: 'ja' })], 'fr')?.locale).toBe('ja');
    expect(pickDocumentForLocale([], 'en')).toBeNull();
  });

  it('toLocalizedBlogPost 保留实际命中文档的语言，供详情页显示原文提示条', () => {
    const zhOnly = toLocalizedBlogPost(makeDocument({ locale: 'zh' }));
    expect(zhOnly.documentLocale).toBe('zh');
    // en 请求回退命中 zh 文档时，documentLocale 与请求 locale 不同 → 详情页提示「暂无译文」
    expect(pickDocumentForLocale([makeDocument({ locale: 'zh' })], 'en')?.locale).toBe('zh');
  });

  describe('getBlogCacheVersion', () => {
    it('优先从 process.env.BLOG_CACHE_VERSION 读取', async () => {
      const env = process.env as Record<string, string | undefined>;
      const original = env.BLOG_CACHE_VERSION;
      env.BLOG_CACHE_VERSION = 'v-custom-123';
      try {
        expect(await getBlogCacheVersion()).toBe('v-custom-123');
      } finally {
        env.BLOG_CACHE_VERSION = original;
      }
    });

    it('无自定义环境变量时回退到默认版本 v5', async () => {
      const originalBlog = process.env.BLOG_CACHE_VERSION;
      delete (process.env as Record<string, string | undefined>).BLOG_CACHE_VERSION;
      try {
        expect(await getBlogCacheVersion()).toBe('v5');
      } finally {
        (process.env as Record<string, string | undefined>).BLOG_CACHE_VERSION = originalBlog;
      }
    });
  });

  describe('syncNewBlogUrlsToIndexNow', () => {
    function createMemoryKv(initial?: Record<string, string>): {
      kv: IndexNowKvStore;
      store: Map<string, string>;
    } {
      const store = new Map<string, string>(Object.entries(initial ?? {}));
      return {
        store,
        kv: {
          async get<T = unknown>(key: string) {
            const raw = store.get(key);
            return raw === undefined ? null : (JSON.parse(raw) as T);
          },
          async put(key: string, value: string) {
            store.set(key, value);
          },
        },
      };
    }

    it('首次无 KV 基线时仅初始化基线，不批量推送历史文章', async () => {
      const { kv, store } = createMemoryKv();
      const fetchMock = vi.fn<typeof fetch>();
      const docs = [
        { slug: 'post-1', locale: 'en' },
        { slug: 'post-1', locale: 'zh' },
      ];

      const result = await syncNewBlogUrlsToIndexNow(docs, { kv, fetchImpl: fetchMock });

      expect(result).toEqual({
        action: 'seeded',
        urls: ['https://muirouter.com/blog/post-1', 'https://muirouter.com/zh/blog/post-1'],
      });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(JSON.parse(store.get('indexnow:known-blog-urls') ?? '[]')).toEqual(result.urls);
    });

    it('无新增 URL 时返回 noop；文章下线时同步更新基线快照', async () => {
      const { kv, store } = createMemoryKv({
        'indexnow:known-blog-urls': JSON.stringify([
          'https://muirouter.com/blog/post-1',
          'https://muirouter.com/zh/blog/post-1',
        ]),
      });
      const fetchMock = vi.fn<typeof fetch>();

      const result = await syncNewBlogUrlsToIndexNow([{ slug: 'post-1', locale: 'en' }], {
        kv,
        fetchImpl: fetchMock,
      });

      expect(result).toEqual({ action: 'noop', urls: [] });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(JSON.parse(store.get('indexnow:known-blog-urls') ?? '[]')).toEqual(['https://muirouter.com/blog/post-1']);
    });

    it('检测到新增文章时只提交新增语言 URL 并更新 KV 基线', async () => {
      const { kv, store } = createMemoryKv({
        'indexnow:known-blog-urls': JSON.stringify(['https://muirouter.com/blog/post-1']),
      });
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 200 }));
      const newLocales = ['en', 'zh', 'fr', 'es', 'pt', 'de', 'th', 'ja'] as const;
      const docs = [{ slug: 'post-1', locale: 'en' }, ...newLocales.map((locale) => ({ slug: 'new-model', locale }))];

      const result = await syncNewBlogUrlsToIndexNow(docs, { kv, fetchImpl: fetchMock });

      expect(result.action).toBe('submitted');
      expect(result.urls).toHaveLength(8);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const sentBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as { urlList: string[] };
      expect(sentBody.urlList).toHaveLength(8);
      expect(sentBody.urlList).not.toContain('https://muirouter.com/blog/post-1');
      expect(JSON.parse(store.get('indexnow:known-blog-urls') ?? '[]')).toHaveLength(9);
    });

    it('IndexNow 提交全部失败时 warn、不抛错且不更新 KV 以便下次重试', async () => {
      const initial = JSON.stringify(['https://muirouter.com/blog/post-1']);
      const { kv, store } = createMemoryKv({ 'indexnow:known-blog-urls': initial });
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response('fail', { status: 500 }));
      const warnMock = vi.fn();

      const result = await syncNewBlogUrlsToIndexNow(
        [
          { slug: 'post-1', locale: 'en' },
          { slug: 'post-2', locale: 'zh' },
        ],
        { kv, fetchImpl: fetchMock, warn: warnMock },
      );

      expect(result).toEqual({
        action: 'failed',
        urls: ['https://muirouter.com/zh/blog/post-2'],
      });
      expect(warnMock).toHaveBeenCalledTimes(1);
      expect(store.get('indexnow:known-blog-urls')).toBe(initial);
    });

    it('KV 读写异常时仅 warn 且不抛错', async () => {
      const warnMock = vi.fn();
      const brokenKv: IndexNowKvStore = {
        async get() {
          throw new Error('kv down');
        },
        async put() {
          throw new Error('kv down');
        },
      };

      const result = await syncNewBlogUrlsToIndexNow([{ slug: 'post-1', locale: 'en' }], {
        kv: brokenKv,
        warn: warnMock,
      });

      expect(result).toEqual({ action: 'failed', urls: [] });
      expect(warnMock).toHaveBeenCalledTimes(1);
    });
  });
});
