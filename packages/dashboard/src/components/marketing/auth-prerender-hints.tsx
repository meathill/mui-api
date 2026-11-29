'use client';

import { useEffect } from 'react';
import { getPathname, usePathname } from '@/i18n/navigation';

/** 移动端驻留多久后才预渲染注册页：避开快速 bounce 访客，Clarity 回放里真实注册用户停留 11s+ */
const MOBILE_PRERENDER_DELAY_MS = 2000;

type NetworkInformation = { saveData?: boolean };

function supportsSpeculationRules(): boolean {
  return typeof HTMLScriptElement.supports === 'function' && HTMLScriptElement.supports('speculationrules');
}

function prefersReducedData(): boolean {
  const connection = (navigator as Navigator & { connection?: NetworkInformation }).connection;
  return connection?.saveData === true;
}

function isCoarsePointer(): boolean {
  return !window.matchMedia('(hover: hover)').matches;
}

/**
 * 为注册页注入 Speculation Rules 预渲染（issue #24）。
 *
 * Next 的 Link prefetch 只预取 RSC payload，不预取目标路由的 JS chunk，移动端冷缓存下
 * 点击后仍要经历 chunk 瀑布。Chrome/Edge 的 prerender 会在隐藏上下文里把 HTML、chunk、
 * hydration 全部跑完，点击时直接激活（或只差一个已被唤醒 Worker 的 RSC 请求）。
 *
 * - 桌面：悬停 200ms 后触发（moderate），不打扰未交互访客
 * - 移动端：没有 hover，改为驻留 2s 后 eager
 * - 用户开启 saveData 时完全跳过，遵守省流量偏好
 */
export function AuthPrerenderHints({ locale }: { locale: string }) {
  const pathname = usePathname();

  useEffect(() => {
    // next dev 会对预渲染目标做按需编译（Turbopack 首次要数秒），既拖慢开发也干扰 e2e；
    // Next 自己的 Link prefetch 同样只在生产启用，这里保持一致。
    if (process.env.NODE_ENV !== 'production') return;
    if (!supportsSpeculationRules()) return;
    if (prefersReducedData()) return;
    // 注册页自己不需要再预渲染自己
    if (pathname === '/register') return;

    const registerUrl = getPathname({ href: '/register', locale });
    const useDwellDelay = isCoarsePointer();
    let script: HTMLScriptElement | null = null;
    let timer: number | undefined;

    function inject() {
      script = document.createElement('script');
      script.type = 'speculationrules';
      script.textContent = JSON.stringify({
        prerender: [{ urls: [registerUrl], eagerness: useDwellDelay ? 'eager' : 'moderate' }],
      });
      document.head.appendChild(script);
    }

    if (useDwellDelay) {
      timer = window.setTimeout(inject, MOBILE_PRERENDER_DELAY_MS);
    } else {
      inject();
    }

    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      script?.remove();
    };
  }, [locale, pathname]);

  return null;
}
