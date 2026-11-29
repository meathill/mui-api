import { getLocalizedPath, SITE_NAME, SITE_URL } from './seo';

export interface FaqEntry {
  question: string;
  answer: string;
}

export interface ItemListEntry {
  name: string;
  url?: string;
}

/** FAQPage 结构化数据实体，用于拼进页面的 @graph 数组 */
export function buildFaqEntity(faq: FaqEntry[]) {
  return {
    '@type': 'FAQPage',
    mainEntity: faq.map((item) => ({
      '@type': 'Question',
      name: item.question,
      acceptedAnswer: { '@type': 'Answer', text: item.answer },
    })),
  };
}

/** BreadcrumbList：Home → [middle →] 当前页，name 通常传该页 eyebrow 文案；
 *  层级多于两级时（如 博客首页 → 文章）用 middle 传入中间节点。 */
export function buildBreadcrumbEntity(
  path: string,
  locale: string,
  name: string,
  middle?: { name: string; path: string },
) {
  const normalizedName = name.trim();
  if (!normalizedName) {
    throw new Error('Breadcrumb name 不能为空');
  }

  const itemListElement: Array<{ '@type': string; position: number; name: string; item: string }> = [
    { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE_URL}${getLocalizedPath('/', locale)}` },
  ];
  if (middle?.name.trim()) {
    itemListElement.push({
      '@type': 'ListItem',
      position: 2,
      name: middle.name.trim(),
      item: `${SITE_URL}${getLocalizedPath(middle.path, locale)}`,
    });
  }
  itemListElement.push({
    '@type': 'ListItem',
    position: itemListElement.length + 1,
    name: normalizedName,
    item: `${SITE_URL}${getLocalizedPath(path, locale)}`,
  });

  return {
    '@type': 'BreadcrumbList',
    itemListElement,
  };
}

/** ItemList：listicle 页面的榜单条目，position 按数组下标 + 1 */
export function buildItemListEntity(items: ItemListEntry[]) {
  return {
    '@type': 'ItemList',
    itemListElement: items.map((item, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: item.name,
      ...(item.url ? { url: item.url } : {}),
    })),
  };
}

export interface ArticleEntry {
  headline: string;
  description: string;
  url: string;
  datePublished: string;
  /** 缺省时与 datePublished 相同（CMS 暂无独立修订时间） */
  dateModified?: string;
}

/** 文章实体：同时声明 Article 与 BlogPosting。
 *  BlogPosting 是 Article 的子类型，语义等价；两者并列是因为部分审计/抓取工具
 *  按 @type 字面匹配 Article，只写子类型会被误判为缺失（issue #25）。
 *  仅用于真正的文章页，列表页 / 营销落地页不要套用。 */
export function buildArticleEntity(article: ArticleEntry) {
  return {
    '@type': ['Article', 'BlogPosting'],
    headline: article.headline,
    description: article.description,
    datePublished: article.datePublished,
    dateModified: article.dateModified ?? article.datePublished,
    url: article.url,
    mainEntityOfPage: article.url,
    author: { '@type': 'Organization', name: SITE_NAME },
    publisher: {
      '@type': 'Organization',
      name: SITE_NAME,
      logo: { '@type': 'ImageObject', url: `${SITE_URL}/favicon.svg` },
    },
  };
}

export interface PricedModel {
  inputPrice: number | null;
  outputPrice: number | null;
}

export interface PricingOffers {
  priceCurrency: string;
  lowPrice: number;
  highPrice: number;
  offerCount: number;
}

/** 把定价页实际展示的模型单价汇总成 AggregateOffer 区间。
 *  low 取输入价最小值（起步价），high 取输出价最大值，单位与页面一致（USD / 1M tokens）；
 *  缓存命中价是条件折扣，不作为起步价计入。没有可展示单价时返回 null，调用方不输出定价实体。 */
export function summarizeModelOffers(models: PricedModel[], priceCurrency = 'USD'): PricingOffers | null {
  const inputPrices = models
    .map((model) => model.inputPrice)
    .filter((price): price is number => typeof price === 'number' && price > 0);
  const outputPrices = models
    .map((model) => model.outputPrice)
    .filter((price): price is number => typeof price === 'number' && price > 0);
  if (inputPrices.length === 0 && outputPrices.length === 0) {
    return null;
  }
  const allPrices = [...inputPrices, ...outputPrices];
  return {
    priceCurrency,
    lowPrice: Number(Math.min(...allPrices).toFixed(4)),
    highPrice: Number(Math.max(...allPrices).toFixed(4)),
    offerCount: models.length,
  };
}

/** 定价页实体：Product + AggregateOffer，价格全部来自页面展示的真实单价。
 *  不用 SoftwareApplication/WebApplication：Google 要求它必须有 aggregateRating 或 review，
 *  我们不能编造评分（issue #12），而 Product 只需 name + offers 即可（issue #25）。 */
export function buildPricingOffersEntity(opts: {
  name: string;
  description: string;
  url: string;
  offers: PricingOffers;
}) {
  return {
    '@type': 'Product',
    name: opts.name,
    description: opts.description,
    url: opts.url,
    brand: { '@type': 'Brand', name: SITE_NAME },
    offers: {
      '@type': 'AggregateOffer',
      priceCurrency: opts.offers.priceCurrency,
      lowPrice: opts.offers.lowPrice,
      highPrice: opts.offers.highPrice,
      offerCount: opts.offers.offerCount,
    },
  };
}
