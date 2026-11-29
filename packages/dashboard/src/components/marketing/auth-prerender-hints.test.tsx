// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthPrerenderHints } from './auth-prerender-hints';

let pathname = '/ai-router';

vi.mock('@/i18n/navigation', () => ({
  usePathname: () => pathname,
  getPathname: ({ href, locale }: { href: string; locale: string }) => (locale === 'en' ? href : `/${locale}${href}`),
}));

const supportsSpeculationRules = vi.fn(() => true);

function mockMatchMedia(isHover: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: isHover,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

function getRulesScripts(): HTMLScriptElement[] {
  return Array.from(document.querySelectorAll<HTMLScriptElement>('script[type="speculationrules"]'));
}

function parseRules(script: HTMLScriptElement): { prerender: Array<{ urls: string[]; eagerness: string }> } {
  return JSON.parse(script.textContent ?? '{}');
}

describe('AuthPrerenderHints', () => {
  beforeEach(() => {
    pathname = '/ai-router';
    vi.stubEnv('NODE_ENV', 'production');
    supportsSpeculationRules.mockReturnValue(true);
    Object.defineProperty(HTMLScriptElement, 'supports', {
      configurable: true,
      value: supportsSpeculationRules,
    });
    mockMatchMedia(true);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    Reflect.deleteProperty(document, 'prerendering');
    Object.defineProperty(navigator, 'connection', { configurable: true, value: undefined });
  });

  it('桌面端立即注入 moderate 预渲染规则，指向本地化注册页', () => {
    render(<AuthPrerenderHints locale="zh" />);

    const scripts = getRulesScripts();
    expect(scripts).toHaveLength(1);
    expect(parseRules(scripts[0])).toEqual({
      prerender: [{ urls: ['/zh/register'], eagerness: 'moderate' }],
    });
  });

  it('默认语言不带 locale 前缀', () => {
    render(<AuthPrerenderHints locale="en" />);

    expect(parseRules(getRulesScripts()[0]).prerender[0].urls).toEqual(['/register']);
  });

  it('移动端（无 hover）驻留 2 秒后才注入 eager 规则', () => {
    vi.useFakeTimers();
    mockMatchMedia(false);

    render(<AuthPrerenderHints locale="zh" />);
    expect(getRulesScripts()).toHaveLength(0);

    vi.advanceTimersByTime(1999);
    expect(getRulesScripts()).toHaveLength(0);

    vi.advanceTimersByTime(1);
    expect(parseRules(getRulesScripts()[0]).prerender[0].eagerness).toBe('eager');
  });

  it('浏览器不支持 Speculation Rules 时不注入', () => {
    supportsSpeculationRules.mockReturnValue(false);

    render(<AuthPrerenderHints locale="zh" />);

    expect(getRulesScripts()).toHaveLength(0);
  });

  it('非生产环境跳过预渲染，避免 next dev 按需编译目标路由', () => {
    vi.stubEnv('NODE_ENV', 'development');

    render(<AuthPrerenderHints locale="zh" />);

    expect(getRulesScripts()).toHaveLength(0);
  });

  it('用户开启 saveData 时不注入', () => {
    Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true } });

    render(<AuthPrerenderHints locale="zh" />);

    expect(getRulesScripts()).toHaveLength(0);
  });

  it('已在注册页时不预渲染自身', () => {
    pathname = '/register';

    render(<AuthPrerenderHints locale="zh" />);

    expect(getRulesScripts()).toHaveLength(0);
  });

  it('卸载时移除已注入的规则脚本', () => {
    const { unmount } = render(<AuthPrerenderHints locale="zh" />);
    expect(getRulesScripts()).toHaveLength(1);

    unmount();

    expect(getRulesScripts()).toHaveLength(0);
  });
});
