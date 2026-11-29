// @vitest-environment jsdom
import { screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '@/test/render-with-intl';
import { HeroSection } from './hero-section';

vi.mock('@/i18n/navigation', () => ({
  Link: ({ children, prefetch: _prefetch, ...rest }: { children: ReactNode; prefetch?: boolean }) => (
    <a {...rest}>{children}</a>
  ),
}));

vi.mock('@phosphor-icons/react/ssr', () => ({
  ArrowRight: () => <span data-testid="arrow-right" />,
}));

describe('HeroSection 静态文案（issue #28）', () => {
  it('hero 文案容器禁止选中，避免三连击被记为 rage click', () => {
    renderWithIntl(<HeroSection />);

    const heading = screen.getByRole('heading', { level: 1 });
    expect(heading.parentElement).toHaveClass('select-none');
  });
});
