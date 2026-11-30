/**
 * e2e 里解析 JSON-LD 的公共工具。
 *
 * `@type` 既可能是字符串也可能是数组（文章页现在同时声明 Article 与 BlogPosting，issue #25），
 * 直接 `===` 比较会漏判，所以统一走 hasJsonLdType。
 */

export interface JsonLdEntity {
  '@type'?: string | string[];
  '@graph'?: JsonLdEntity[];
  [key: string]: unknown;
}

/** 把页面上所有 ld+json script 展开成一维实体列表（@graph 会被摊平）。 */
export function parseJsonLdEntities(contents: string[]): JsonLdEntity[] {
  return contents.map((content) => JSON.parse(content) as JsonLdEntity).flatMap((entry) => entry['@graph'] ?? [entry]);
}

export function hasJsonLdType(entity: JsonLdEntity, type: string): boolean {
  const types = entity['@type'];
  return Array.isArray(types) ? types.includes(type) : types === type;
}
