'use client';

import { useMemo, useState } from 'react';
import type { Model } from '@/db/app-schema';
import { Link } from '@/i18n/navigation';

interface ProviderSection {
  provider: string;
  models: Model[];
}

const providerLabels: Record<string, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  deepseek: 'DeepSeek',
  moonshot: 'Moonshot AI',
  grok: 'xAI Grok',
  zai: 'Zhipu GLM',
  qwen: 'Qwen',
  minimax: 'MiniMax',
  meta: 'Meta',
  longcat: 'LongCat',
  hy: 'HY',
  'google-ai-studio': 'Gemini',
  'xiaomi-mimo': 'Xiaomi MiMo',
  'workers-ai': 'Workers AI',
};

const priceFmt = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 3,
});

function formatPrice(v: number | null): string {
  if (v == null) return '-';
  return priceFmt.format(v);
}

/**
 * 价格链到定价页对应厂商锚点（issue #28）：用户点击价格时必须有真实反馈，
 * 不能停留在纯文本上被 Clarity 记为 dead click。
 */
function PriceLink({ provider, value }: { provider: string; value: number | null }) {
  if (value == null) return <span className="text-muted-foreground">-</span>;
  return (
    <Link
      prefetch={false}
      href={`/pricing#${provider}`}
      className="select-none rounded-sm underline-offset-4 transition-colors hover:text-foreground hover:underline focus-visible:text-foreground focus-visible:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {formatPrice(value)}
    </Link>
  );
}

function getModelUpdateDate(model: Model): string {
  if (model.metadataJson) {
    try {
      const parsed = JSON.parse(model.metadataJson);
      if (typeof parsed?.lastUpdated === 'string') return parsed.lastUpdated;
      if (typeof parsed?.releaseDate === 'string') return parsed.releaseDate;
    } catch {
      // 忽略非法 JSON
    }
  }
  return '';
}

export function ModelsCatalog({
  sections,
  locale = 'zh',
  initialProvider = 'all',
}: {
  sections: ProviderSection[];
  locale?: string;
  /** 由页面 searchParams 校验后传入，首页卡片深链进来时预选厂商筛选 */
  initialProvider?: string;
}) {
  const [query, setQuery] = useState('');
  const [providerFilter, setProviderFilter] = useState<string>(initialProvider);
  const isZh = locale === 'zh';

  const providers = useMemo(() => sections.map((s) => s.provider), [sections]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sections
      .filter((s) => providerFilter === 'all' || s.provider === providerFilter)
      .map((s) => ({
        ...s,
        models: s.models.filter((m) => {
          if (!q) return true;
          return (
            m.id.toLowerCase().includes(q) ||
            m.provider.toLowerCase().includes(q) ||
            (m.displayName ?? '').toLowerCase().includes(q) ||
            (m.upstreamModelId ?? '').toLowerCase().includes(q)
          );
        }),
      }))
      .filter((s) => s.models.length > 0);
  }, [sections, query, providerFilter]);

  const total = filtered.reduce((a, s) => a + s.models.length, 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex gap-2">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={isZh ? '搜索模型 ID / 名称 / 厂商' : 'Search Model ID / Name / Provider'}
            className="h-9 w-64 rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring"
          />
          <select
            value={providerFilter}
            onChange={(e) => setProviderFilter(e.target.value)}
            className="h-9 cursor-pointer rounded-md border border-input bg-background px-3 text-sm"
          >
            <option value="all">{isZh ? '全部厂商' : 'All Providers'}</option>
            {providers.map((p) => (
              <option key={p} value={p}>
                {providerLabels[p] ?? p}
              </option>
            ))}
          </select>
        </div>
        <p className="select-none text-sm text-muted-foreground">
          {isZh ? `筛选结果：${total} 个模型` : `Found: ${total} models`}
        </p>
      </div>

      <div className="space-y-8">
        {filtered.map((section) => (
          <div key={section.provider} className="rounded-xl border border-border bg-card">
            <div className="border-b border-border px-4 py-3 flex items-center justify-between">
              <h2 className="select-none font-semibold">
                {providerLabels[section.provider] ?? section.provider}
                <span className="ml-2 text-sm font-normal text-muted-foreground">
                  {section.models.length} models · {section.provider}
                </span>
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-muted-foreground">
                  <tr className="border-b border-border">
                    <th className="px-4 py-2 font-medium">{isZh ? '模型 ID / 名称' : 'Model ID / Name'}</th>
                    <th className="px-4 py-2 font-medium">{isZh ? '更新时间' : 'Updated'}</th>
                    <th className="px-4 py-2 font-medium text-right">{isZh ? '输入 / 1M' : 'Input / 1M'}</th>
                    <th className="px-4 py-2 font-medium text-right">{isZh ? '缓存输入' : 'Cached Input'}</th>
                    <th className="px-4 py-2 font-medium text-right">{isZh ? '输出 / 1M' : 'Output / 1M'}</th>
                    <th className="px-4 py-2 font-medium">{isZh ? '上游 ID' : 'Upstream ID'}</th>
                  </tr>
                </thead>
                <tbody>
                  {section.models.map((m) => {
                    const updateDate = getModelUpdateDate(m);
                    return (
                      <tr key={m.id} className="border-b border-border/60 last:border-0 hover:bg-muted/40">
                        <td className="px-4 py-2">
                          {m.displayName ? (
                            <div className="flex flex-col">
                              <span className="font-medium text-xs text-foreground">{m.displayName}</span>
                              <span className="font-mono text-[11px] text-muted-foreground">{m.id}</span>
                            </div>
                          ) : (
                            <span className="font-mono text-xs">{m.id}</span>
                          )}
                        </td>
                        <td className="px-4 py-2 font-mono text-xs text-muted-foreground whitespace-nowrap">
                          {updateDate || '-'}
                        </td>
                        <td className="px-4 py-2 text-right">
                          <PriceLink provider={section.provider} value={m.inputPrice} />
                        </td>
                        <td className="px-4 py-2 text-right">
                          <PriceLink provider={section.provider} value={m.cachedInputPrice} />
                        </td>
                        <td className="px-4 py-2 text-right">
                          <PriceLink provider={section.provider} value={m.outputPrice} />
                        </td>
                        <td className="px-4 py-2 font-mono text-xs text-muted-foreground">
                          {m.upstreamModelId ?? '-'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
