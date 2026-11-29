// @vitest-environment jsdom
import { renderWithIntl } from '@/test/render-with-intl';
import { screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ViewAllModelsLink } from './view-all-models-link';

const linkStatus = vi.hoisted(() => ({ pending: false }));

vi.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, ...rest }: { children: ReactNode }) => <a {...rest}>{children}</a>,
  useLinkStatus: () => ({ pending: linkStatus.pending }),
}));

vi.mock('@/i18n/navigation', () => ({
  // prefetch 只对真实 Link 有意义，这里剥掉避免渲染成非法 DOM 属性
  Link: ({ children, prefetch: _prefetch, ...rest }: { children: ReactNode; prefetch?: boolean }) => (
    <a {...rest}>{children}</a>
  ),
}));

afterEach(() => {
  linkStatus.pending = false;
});

describe('ViewAllModelsLink 查看全部模型出口（issue #27）', () => {
  it('渲染本地化文案与 /models 链接，并带点击埋点标记', () => {
    renderWithIntl(<ViewAllModelsLink />);

    const link = screen.getByRole('link', { name: /查看全部模型/ });
    expect(link).toHaveAttribute('href', '/models');
    expect(link).toHaveAttribute('data-track-event', 'view_all_models_clicked');
    expect(link.querySelector('.animate-spin')).toBeNull();
  });

  it('导航 pending 时展示加载图标，不再是箭头', () => {
    linkStatus.pending = true;
    renderWithIntl(<ViewAllModelsLink />);

    const link = screen.getByRole('link', { name: /查看全部模型/ });
    expect(link.querySelector('.animate-spin')).not.toBeNull();
  });
});
