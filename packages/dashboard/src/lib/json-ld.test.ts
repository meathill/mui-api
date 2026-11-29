import { describe, expect, it } from 'vitest';
import {
  buildArticleEntity,
  buildBreadcrumbEntity,
  buildFaqEntity,
  buildItemListEntity,
  buildPricingOffersEntity,
  summarizeModelOffers,
} from './json-ld';

describe('buildFaqEntity', () => {
  it('把 question/answer 数组转成 FAQPage mainEntity', () => {
    expect(buildFaqEntity([{ question: 'Q1', answer: 'A1' }])).toEqual({
      '@type': 'FAQPage',
      mainEntity: [{ '@type': 'Question', name: 'Q1', acceptedAnswer: { '@type': 'Answer', text: 'A1' } }],
    });
  });
});

describe('buildBreadcrumbEntity', () => {
  it('生成 Home → 当前页两级面包屑，非默认语言路径带前缀', () => {
    expect(buildBreadcrumbEntity('/ai-router', 'zh', 'AI Router')).toEqual({
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: 'https://muirouter.com/zh' },
        { '@type': 'ListItem', position: 2, name: 'AI Router', item: 'https://muirouter.com/zh/ai-router' },
      ],
    });
  });

  it('默认语言路径不带前缀', () => {
    const entity = buildBreadcrumbEntity('/ai-router', 'en', 'AI Router');
    expect(entity.itemListElement[1].item).toBe('https://muirouter.com/ai-router');
  });

  it('传入 middle 时生成 Home → 中间层 → 当前页三级面包屑', () => {
    expect(buildBreadcrumbEntity('/blog/some-post', 'en', 'Some Post', { name: 'Blog', path: '/blog' })).toEqual({
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: 'https://muirouter.com/' },
        { '@type': 'ListItem', position: 2, name: 'Blog', item: 'https://muirouter.com/blog' },
        { '@type': 'ListItem', position: 3, name: 'Some Post', item: 'https://muirouter.com/blog/some-post' },
      ],
    });
  });

  it('middle 名称为空白时忽略中间层，回退两级面包屑', () => {
    const entity = buildBreadcrumbEntity('/blog/some-post', 'en', 'Some Post', { name: '  ', path: '/blog' });
    expect(entity.itemListElement).toHaveLength(2);
    expect(entity.itemListElement[1].name).toBe('Some Post');
  });

  it('拒绝空白名称，防止搜索引擎显示未命名面包屑', () => {
    expect(() => buildBreadcrumbEntity('/openai-compatible-router', 'en', '   ')).toThrow('Breadcrumb name 不能为空');
  });
});

describe('buildItemListEntity', () => {
  it('按数组下标生成 position（从 1 开始），url 缺省时省略该字段', () => {
    expect(buildItemListEntity([{ name: 'MuiRouter', url: '/register' }, { name: 'LiteLLM' }])).toEqual({
      '@type': 'ItemList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'MuiRouter', url: '/register' },
        { '@type': 'ListItem', position: 2, name: 'LiteLLM' },
      ],
    });
  });
});

describe('buildArticleEntity', () => {
  const article = {
    headline: 'Some Post',
    description: 'Post summary',
    url: 'https://muirouter.com/blog/some-post',
    datePublished: '2026-11-01',
  };

  it('同时声明 Article 与 BlogPosting，且补齐 mainEntityOfPage / author / publisher', () => {
    expect(buildArticleEntity(article)).toEqual({
      '@type': ['Article', 'BlogPosting'],
      headline: 'Some Post',
      description: 'Post summary',
      datePublished: '2026-11-01',
      dateModified: '2026-11-01',
      url: 'https://muirouter.com/blog/some-post',
      mainEntityOfPage: 'https://muirouter.com/blog/some-post',
      author: { '@type': 'Organization', name: 'MuiRouter' },
      publisher: {
        '@type': 'Organization',
        name: 'MuiRouter',
        logo: { '@type': 'ImageObject', url: 'https://muirouter.com/favicon.svg' },
      },
    });
  });

  it('显式传入 dateModified 时优先使用', () => {
    expect(buildArticleEntity({ ...article, dateModified: '2026-11-20' }).dateModified).toBe('2026-11-20');
  });

  it('不输出任何评分字段，避免引入虚构 review', () => {
    const entity = buildArticleEntity(article) as Record<string, unknown>;
    expect(entity).not.toHaveProperty('aggregateRating');
    expect(entity).not.toHaveProperty('review');
  });
});

describe('summarizeModelOffers', () => {
  it('从输入 / 输出单价汇总 low/high 与模型数，忽略缓存命中价', () => {
    expect(
      summarizeModelOffers([
        { inputPrice: 2, outputPrice: 10 },
        { inputPrice: 0.1, outputPrice: 0.5 },
      ]),
    ).toEqual({ priceCurrency: 'USD', lowPrice: 0.1, highPrice: 10, offerCount: 2 });
  });

  it('忽略空值与 0，并把结果小数位收敛到 4 位', () => {
    expect(summarizeModelOffers([{ inputPrice: null, outputPrice: 0.00012 }])).toEqual({
      priceCurrency: 'USD',
      lowPrice: 0.0001,
      highPrice: 0.0001,
      offerCount: 1,
    });
    expect(summarizeModelOffers([{ inputPrice: 0, outputPrice: 0 }])).toBeNull();
  });

  it('没有模型时返回 null', () => {
    expect(summarizeModelOffers([])).toBeNull();
  });
});

describe('buildPricingOffersEntity', () => {
  it('输出 Product + AggregateOffer，价格字段来自传入的真实区间且无评分', () => {
    const entity = buildPricingOffersEntity({
      name: 'MuiRouter API',
      description: 'Per-token pricing',
      url: 'https://muirouter.com/pricing',
      offers: { priceCurrency: 'USD', lowPrice: 0.1, highPrice: 50, offerCount: 42 },
    });

    expect(entity).toEqual({
      '@type': 'Product',
      name: 'MuiRouter API',
      description: 'Per-token pricing',
      url: 'https://muirouter.com/pricing',
      brand: { '@type': 'Brand', name: 'MuiRouter' },
      offers: {
        '@type': 'AggregateOffer',
        priceCurrency: 'USD',
        lowPrice: 0.1,
        highPrice: 50,
        offerCount: 42,
      },
    });
    expect(entity).not.toHaveProperty('aggregateRating');
    expect(entity).not.toHaveProperty('review');
  });
});
