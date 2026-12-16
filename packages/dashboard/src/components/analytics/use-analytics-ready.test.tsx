// @vitest-environment jsdom
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isProductionAnalyticsHost, useAnalyticsReady } from './use-analytics-ready';

function Probe() {
  const isReady = useAnalyticsReady();
  return <span>{isReady ? 'ready' : 'waiting'}</span>;
}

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

describe('isProductionAnalyticsHost', () => {
  it('放行主域名与子域名，并兼容大小写和末尾点', () => {
    expect(isProductionAnalyticsHost('muirouter.com')).toBe(true);
    expect(isProductionAnalyticsHost('www.muirouter.com')).toBe(true);
    expect(isProductionAnalyticsHost('app.muirouter.com')).toBe(true);
    expect(isProductionAnalyticsHost('MUIROUTER.COM')).toBe(true);
    expect(isProductionAnalyticsHost('muirouter.com.')).toBe(true);
  });

  it('拦截本地、预览与伪造后缀域名', () => {
    expect(isProductionAnalyticsHost('localhost')).toBe(false);
    expect(isProductionAnalyticsHost('127.0.0.1')).toBe(false);
    expect(isProductionAnalyticsHost('::1')).toBe(false);
    expect(isProductionAnalyticsHost('mui-api-dashboard.meathill.workers.dev')).toBe(false);
    expect(isProductionAnalyticsHost('evilmuirouter.com')).toBe(false);
    expect(isProductionAnalyticsHost('muirouter.com.localhost')).toBe(false);
    expect(isProductionAnalyticsHost('')).toBe(false);
  });
});

describe('useAnalyticsReady', () => {
  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'production');
    setMockHostname('muirouter.com');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
    Reflect.deleteProperty(document, 'prerendering');
  });

  it('生产环境且主域名在 load 完成后放行', async () => {
    render(<Probe />);

    await waitFor(() => expect(screen.getByText('ready')).toBeInTheDocument());
  });

  it('生产环境且子域名在 load 完成后放行', async () => {
    setMockHostname('www.muirouter.com');
    render(<Probe />);

    await waitFor(() => expect(screen.getByText('ready')).toBeInTheDocument());
  });

  it('生产构建但运行在 localhost（如 pnpm preview）时不放行', async () => {
    setMockHostname('localhost');
    render(<Probe />);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(screen.getByText('waiting')).toBeInTheDocument();
  });

  it('生产构建但运行在 workers.dev 预览域时不放行', async () => {
    setMockHostname('mui-api-dashboard.meathill.workers.dev');
    render(<Probe />);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(screen.getByText('waiting')).toBeInTheDocument();
  });

  it('非生产构建（development）即使域名匹配也不放行', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    render(<Probe />);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(screen.getByText('waiting')).toBeInTheDocument();
  });

  it('prerender 阶段不放行，页面被激活后才放行（issue #24）', async () => {
    Object.defineProperty(document, 'prerendering', { configurable: true, value: true });

    render(<Probe />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(screen.getByText('waiting')).toBeInTheDocument();

    Object.defineProperty(document, 'prerendering', { configurable: true, value: false });
    act(() => {
      document.dispatchEvent(new Event('prerenderingchange'));
    });

    await waitFor(() => expect(screen.getByText('ready')).toBeInTheDocument());
  });

  it('localhost 即使触发 prerenderingchange 激活也不放行', async () => {
    setMockHostname('localhost');
    Object.defineProperty(document, 'prerendering', { configurable: true, value: true });

    render(<Probe />);
    Object.defineProperty(document, 'prerendering', { configurable: true, value: false });
    act(() => {
      document.dispatchEvent(new Event('prerenderingchange'));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    expect(screen.getByText('waiting')).toBeInTheDocument();
  });
});
