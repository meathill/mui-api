'use client';

import { useEffect, useState } from 'react';

type PrerenderingDocument = Document & { readonly prerendering?: boolean };

const PRODUCTION_ANALYTICS_DOMAIN = 'muirouter.com';

// 仅允许正式站点域名（muirouter.com 及其子域）加载分析脚本，排除 localhost、IP 与 *.workers.dev 预览域
export function isProductionAnalyticsHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/\.$/, '');
  return normalized === PRODUCTION_ANALYTICS_DOMAIN || normalized.endsWith(`.${PRODUCTION_ANALYTICS_DOMAIN}`);
}

// 分析脚本总门禁：必须在生产构建且运行在正式域名下才允许加载
export function canEnableAnalytics(hostname: string): boolean {
  return process.env.NODE_ENV === 'production' && isProductionAnalyticsHost(hostname);
}

function isPrerendering(): boolean {
  return (document as PrerenderingDocument).prerendering === true;
}

/**
 * 分析脚本的就绪信号：处于生产环境且域名为 muirouter.com（含子域）、页面 load 完成，且不处于 prerender 隐藏态。
 *
 * - 非生产环境与非正式域名阻断（issue #30）：防止本地开发、pnpm preview、E2E 与 *.workers.dev 预览向生产属性上报。
 * - Speculation Rules 预渲染（issue #24）会执行页面 JS；若在 prerender 阶段挂载
 *   GA/Clarity，会记录并不存在的访问与回放。`document.prerendering` 只在 Chrome
 *   的 prerender 上下文里为 true，页面被激活时会派发 `prerenderingchange`，届时再放行。
 */
export function useAnalyticsReady(): boolean {
  const [isReady, setIsReady] = useState(false);

  useEffect(() => {
    if (isReady) return;
    if (!canEnableAnalytics(window.location.hostname)) return;
    let cancelled = false;
    let timeoutId: number | undefined;

    function enable() {
      if (cancelled || timeoutId !== undefined) return;
      // 让出一帧，避免和 hydration 抢主线程
      timeoutId = window.setTimeout(() => setIsReady(true), 0);
    }

    function checkReady() {
      if (isPrerendering()) return;
      if (document.readyState === 'complete') {
        enable();
      }
    }

    if (document.readyState === 'complete') {
      checkReady();
    } else {
      window.addEventListener('load', checkReady, { once: true });
    }
    document.addEventListener('prerenderingchange', checkReady);

    return () => {
      cancelled = true;
      if (timeoutId !== undefined) window.clearTimeout(timeoutId);
      window.removeEventListener('load', checkReady);
      document.removeEventListener('prerenderingchange', checkReady);
    };
  }, [isReady]);

  return isReady;
}
