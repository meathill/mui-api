// @vitest-environment jsdom
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeferredGoogleAnalytics } from './deferred-google-analytics';

vi.mock('@next/third-parties/google', () => ({
  GoogleAnalytics: ({ gaId }: { gaId: string }) => <div data-testid="ga-stub" data-ga-id={gaId} />,
}));

const originalLocation = window.location;

function setMockHostname(hostname: string) {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      ...originalLocation,
      hostname,
    },
  });
}

describe('DeferredGoogleAnalytics', () => {
  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'production');
    setMockHostname('muirouter.com');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
    Reflect.deleteProperty(document, 'prerendering');
  });

  it('生产环境且正式域名下加载 GA 组件', async () => {
    render(<DeferredGoogleAnalytics gaId="G-JLM9L0BTTV" />);

    await waitFor(() => {
      expect(screen.getByTestId('ga-stub')).toHaveAttribute('data-ga-id', 'G-JLM9L0BTTV');
    });
  });

  it('开发环境不加载 GA 组件', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    render(<DeferredGoogleAnalytics gaId="G-JLM9L0BTTV" />);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(screen.queryByTestId('ga-stub')).not.toBeInTheDocument();
  });

  it('localhost 预览不加载 GA 组件', async () => {
    setMockHostname('localhost');
    render(<DeferredGoogleAnalytics gaId="G-JLM9L0BTTV" />);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(screen.queryByTestId('ga-stub')).not.toBeInTheDocument();
  });

  it('prerender 阶段不加载，激活后才加载', async () => {
    Object.defineProperty(document, 'prerendering', { configurable: true, value: true });
    render(<DeferredGoogleAnalytics gaId="G-JLM9L0BTTV" />);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(screen.queryByTestId('ga-stub')).not.toBeInTheDocument();

    Object.defineProperty(document, 'prerendering', { configurable: true, value: false });
    act(() => {
      document.dispatchEvent(new Event('prerenderingchange'));
    });

    await waitFor(() => {
      expect(screen.getByTestId('ga-stub')).toHaveAttribute('data-ga-id', 'G-JLM9L0BTTV');
    });
  });
});
