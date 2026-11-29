// @vitest-environment jsdom
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useAnalyticsReady } from './use-analytics-ready';

function Probe() {
  const isReady = useAnalyticsReady();
  return <span>{isReady ? 'ready' : 'waiting'}</span>;
}

describe('useAnalyticsReady', () => {
  afterEach(() => {
    Reflect.deleteProperty(document, 'prerendering');
  });

  it('普通页面在 load 完成后放行', async () => {
    render(<Probe />);

    await waitFor(() => expect(screen.getByText('ready')).toBeInTheDocument());
  });

  it('prerender 阶段不放行，页面被激活后才放行', async () => {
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
});
