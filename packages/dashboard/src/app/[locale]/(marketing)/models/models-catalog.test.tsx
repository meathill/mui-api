// @vitest-environment jsdom
import { screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { Model } from '@/db/app-schema';
import { renderWithIntl } from '@/test/render-with-intl';
import { ModelsCatalog } from './models-catalog';

vi.mock('@/i18n/navigation', () => ({
  // prefetch 只对真实 Link 有意义，这里剥掉避免渲染成非法 DOM 属性
  Link: ({ children, prefetch: _prefetch, ...rest }: { children: ReactNode; prefetch?: boolean }) => (
    <a {...rest}>{children}</a>
  ),
}));

function makeModel(overrides: Partial<Model> & Pick<Model, 'id' | 'provider'>): Model {
  return {
    upstreamModelId: null,
    displayName: null,
    contextLength: null,
    maxOutputTokens: null,
    metadataJson: null,
    inputPrice: null,
    outputPrice: null,
    markupRate: 1.2,
    cachedInputPrice: null,
    cacheWritePrice: null,
    longContextThresholdTokens: null,
    longContextInputPrice: null,
    longContextCachedInputPrice: null,
    longContextCacheWritePrice: null,
    longContextOutputPrice: null,
    ...overrides,
  };
}

const sections = [
  {
    provider: 'openai',
    models: [
      makeModel({
        id: 'gpt-test',
        provider: 'openai',
        displayName: 'GPT Test',
        inputPrice: 1,
        outputPrice: 2,
      }),
    ],
  },
  {
    provider: 'moonshot',
    models: [
      makeModel({
        id: 'kimi-test',
        provider: 'moonshot',
        inputPrice: 3,
        cachedInputPrice: 0.3,
        outputPrice: 15,
      }),
    ],
  },
];

describe('ModelsCatalog 价格链接与静态文案（issue #28）', () => {
  it('非空价格是指向定价页锚点的链接，空价格保持纯文本', () => {
    renderWithIntl(<ModelsCatalog sections={sections} locale="en" />);

    const inputLink = screen.getByRole('link', { name: '$1.00' });
    expect(inputLink).toHaveAttribute('href', '/pricing#openai');
    expect(inputLink).toHaveClass('select-none');

    expect(screen.getByRole('link', { name: '$0.30' })).toHaveAttribute('href', '/pricing#moonshot');
    expect(screen.getByRole('link', { name: '$15.00' })).toHaveAttribute('href', '/pricing#moonshot');

    // openai 模型没有 cachedInputPrice：渲染 "-" 且不产生链接
    expect(screen.queryByRole('link', { name: '-' })).toBeNull();
    expect(screen.getAllByText('-').length).toBeGreaterThan(0);
  });

  it('筛选计数与厂商标题不可选中', () => {
    renderWithIntl(<ModelsCatalog sections={sections} locale="en" />);

    expect(screen.getByText('Found: 2 models')).toHaveClass('select-none');
    expect(screen.getByRole('heading', { level: 2, name: /OpenAI/ })).toHaveClass('select-none');
  });
});
