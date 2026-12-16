import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SITEMAP_URL } from './indexnow.ts';
import { collectUrlList, parseArgs, resolveUrlList } from './submit-indexnow.ts';

describe('submit-indexnow CLI 参数解析', () => {
  it('默认读取线上 sitemap 且不开启 dryRun', () => {
    expect(parseArgs([])).toEqual({
      sitemapUrl: DEFAULT_SITEMAP_URL,
      dryRun: false,
      slugs: [],
      locales: undefined,
    });
  });

  it('支持 -- 与 --dry-run、--sitemap-url 组合', () => {
    expect(parseArgs(['--', '--dry-run', '--sitemap-url', 'http://localhost:3035/sitemap.xml'])).toEqual({
      sitemapUrl: 'http://localhost:3035/sitemap.xml',
      dryRun: true,
      slugs: [],
      locales: undefined,
    });
  });

  it('支持多次 --slug 与逗号分隔，以及 --locales 去重', () => {
    expect(
      parseArgs(['--slug', 'post-a, post-b', '--slug', 'post-a', '--slug', 'post-c', '--locales', 'zh,en,zh']),
    ).toEqual({
      sitemapUrl: DEFAULT_SITEMAP_URL,
      dryRun: false,
      slugs: ['post-a', 'post-b', 'post-c'],
      locales: ['zh', 'en'],
    });
  });

  it('缺少参数值或遇到未知参数时抛错', () => {
    expect(() => parseArgs(['--sitemap-url'])).toThrow('参数缺少值: --sitemap-url');
    expect(() => parseArgs(['--slug'])).toThrow('参数缺少值: --slug');
    expect(() => parseArgs(['--locales', ','])).toThrow('--locales 不能为空');
    expect(() => parseArgs(['--unknown'])).toThrow('不支持的参数: --unknown');
    expect(() => parseArgs(['--sitemap-url', 'not-a-url'])).toThrow('--sitemap-url 不是合法的 URL');
  });
});

describe('collectUrlList & resolveUrlList', () => {
  it('从 sitemap XML 提取并过滤同 host URL', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const xml = [
        '<urlset>',
        '<url><loc>https://muirouter.com/</loc></url>',
        '<url><loc>https://other.example.com/skip</loc></url>',
        '<url><loc>https://muirouter.com/zh</loc></url>',
        '</urlset>',
      ].join('\n');
      expect(collectUrlList(xml)).toEqual(['https://muirouter.com/', 'https://muirouter.com/zh']);
      expect(warnSpy).toHaveBeenCalledTimes(1);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('sitemap 无可用 URL 时抛错', () => {
    expect(() => collectUrlList('<urlset></urlset>')).toThrow('sitemap 中没有解析到任何 <loc> URL');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(() => collectUrlList('<urlset><url><loc>https://other.com/a</loc></url></urlset>')).toThrow(
        '过滤 host 后没有剩余 URL 可提交',
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('指定 --slug 时直接构造 8 语言 URL，不请求 sitemap', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const resolved = await resolveUrlList(parseArgs(['--slug', 'gpt-6-3-astra-release-and-pricing']), fetchMock);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(resolved.urlList).toHaveLength(8);
    expect(resolved.urlList[0]).toBe('https://muirouter.com/blog/gpt-6-3-astra-release-and-pricing');
    expect(resolved.urlList[1]).toBe('https://muirouter.com/zh/blog/gpt-6-3-astra-release-and-pricing');
  });

  it('指定 --slug 与 --locales 时仅构造指定语言 URL', async () => {
    const resolved = await resolveUrlList(
      parseArgs(['--slug', 'gpt-6-3-astra-release-and-pricing', '--locales', 'zh']),
    );
    expect(resolved.urlList).toEqual(['https://muirouter.com/zh/blog/gpt-6-3-astra-release-and-pricing']);
  });
});
