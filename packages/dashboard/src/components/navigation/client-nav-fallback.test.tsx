// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClientNavFallback } from './client-nav-fallback';

const analytics = vi.hoisted(() => ({
  trackEvent: vi.fn(),
  setCustomTag: vi.fn(),
}));

vi.mock('@/lib/analytics', () => analytics);

type SetupOptions = {
  href?: string;
  /** 模拟被 next/link 接管：点击时 preventDefault，但导航没有完成 */
  swallowed?: boolean;
  attribute?: Record<string, string>;
};

function setup(options: SetupOptions = {}) {
  const { href = '/models', swallowed = false, attribute = {} } = options;
  const navigateHard = vi.fn();

  render(
    <div>
      {/* biome-ignore lint/a11y/useAnchorContent: 测试用锚点，文本由 children 提供 */}
      <a href={href} {...attribute}>
        查看全部模型
      </a>
      <ClientNavFallback navigateHard={navigateHard} />
    </div>,
  );

  const anchor = screen.getByText('查看全部模型');
  if (swallowed) {
    anchor.addEventListener('click', (event) => {
      event.preventDefault();
    });
  }

  return { navigateHard, anchor };
}

function targetHref(path: string) {
  return new URL(path, window.location.href).href;
}

beforeEach(() => {
  window.history.replaceState({}, '', '/');
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  // 清掉上一条用例注入的 Next 运行时
  window.next = undefined;
});

describe('ClientNavFallback 客户端导航兜底（issue #27）', () => {
  it('点击被 Link 吞掉且 URL 未变时，4s 后硬跳转到目标地址', () => {
    const { navigateHard, anchor } = setup({ swallowed: true });

    fireEvent.click(anchor);
    vi.advanceTimersByTime(0);
    expect(navigateHard).not.toHaveBeenCalled();

    vi.advanceTimersByTime(3999);
    expect(navigateHard).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(navigateHard).toHaveBeenCalledTimes(1);
    expect(navigateHard).toHaveBeenCalledWith(targetHref('/models'));
  });

  it('客户端导航成功（URL 已变化）时不介入', () => {
    const { navigateHard, anchor } = setup({ swallowed: true });

    fireEvent.click(anchor);
    window.history.pushState({}, '', '/models');
    vi.advanceTimersByTime(5000);

    expect(navigateHard).not.toHaveBeenCalled();
  });

  it('未被 Link 接管（原生跳转）时不介入', () => {
    const { navigateHard, anchor } = setup();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    fireEvent.click(anchor);
    vi.advanceTimersByTime(5000);

    expect(navigateHard).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it.each([
    ['外部域名', { href: 'https://example.com/pricing' }],
    ['新窗口打开', { href: '/models', attribute: { target: '_blank' } }],
    ['下载链接', { href: '/models', attribute: { download: '' } }],
  ])('%s 的链接不兜底', (_label, options) => {
    const { navigateHard, anchor } = setup({ ...options, swallowed: true });

    fireEvent.click(anchor);
    vi.advanceTimersByTime(5000);

    expect(navigateHard).not.toHaveBeenCalled();
  });

  it('带修饰键的点击不兜底', () => {
    const { navigateHard, anchor } = setup({ swallowed: true });

    fireEvent.click(anchor, { metaKey: true });
    vi.advanceTimersByTime(5000);

    expect(navigateHard).not.toHaveBeenCalled();
  });

  it('同页链接（含仅 hash 变化）不兜底', () => {
    const { navigateHard, anchor } = setup({ href: '#top', swallowed: true });

    fireEvent.click(anchor);
    vi.advanceTimersByTime(5000);

    expect(navigateHard).not.toHaveBeenCalled();
  });

  it('同一批连点只兜底一次', () => {
    const { navigateHard, anchor } = setup({ swallowed: true });

    fireEvent.click(anchor);
    fireEvent.click(anchor);
    fireEvent.click(anchor);
    vi.advanceTimersByTime(5000);

    expect(navigateHard).toHaveBeenCalledTimes(1);
  });

  it('data-track-event 链接点击即埋点，不管是否兜底', () => {
    const { anchor } = setup({ swallowed: true, attribute: { 'data-track-event': 'view_all_models_clicked' } });

    fireEvent.click(anchor);

    expect(analytics.trackEvent).toHaveBeenCalledWith('view_all_models_clicked', { to: '/models' });
  });

  it('兜底时上报 client_nav_fallback 与 nav_fallback 标签', () => {
    window.next = { __pendingUrl: 'http://localhost:3000/models' };
    const { anchor } = setup({ swallowed: true });

    fireEvent.click(anchor);
    vi.advanceTimersByTime(5000);

    expect(analytics.trackEvent).toHaveBeenCalledWith(
      'client_nav_fallback',
      expect.objectContaining({ from: '/', to: '/models', navState: 'pending', restored: false }),
    );
    expect(analytics.setCustomTag).toHaveBeenCalledWith('nav_fallback', '/models');
  });

  it('路由未启动时 navState 记为 idle', () => {
    window.next = {};
    const { anchor } = setup({ swallowed: true });

    fireEvent.click(anchor);
    vi.advanceTimersByTime(5000);

    expect(analytics.trackEvent).toHaveBeenCalledWith(
      'client_nav_fallback',
      expect.objectContaining({ navState: 'idle' }),
    );
  });

  it('没有 Next 运行时则记为 unknown', () => {
    const { anchor } = setup({ swallowed: true });

    fireEvent.click(anchor);
    vi.advanceTimersByTime(5000);

    expect(analytics.trackEvent).toHaveBeenCalledWith(
      'client_nav_fallback',
      expect.objectContaining({ navState: 'unknown' }),
    );
  });

  it('bfcache 恢复时打点，兜底事件里带上 restored', () => {
    const { anchor } = setup({ swallowed: true });
    const pageShow = new Event('pageshow');
    Object.defineProperty(pageShow, 'persisted', { value: true });
    window.dispatchEvent(pageShow);

    expect(analytics.setCustomTag).toHaveBeenCalledWith('bfcache_restored', 'true');

    fireEvent.click(anchor);
    vi.advanceTimersByTime(5000);

    expect(analytics.trackEvent).toHaveBeenCalledWith(
      'client_nav_fallback',
      expect.objectContaining({ restored: true }),
    );
  });

  it('挂载后标记守卫就绪，卸载后清除', () => {
    const { unmount } = render(<ClientNavFallback navigateHard={vi.fn()} />);

    expect(document.documentElement.dataset.navFallbackGuard).toBe('ready');

    unmount();
    expect(document.documentElement.dataset.navFallbackGuard).toBeUndefined();
  });
});
