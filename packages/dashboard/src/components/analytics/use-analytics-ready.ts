'use client';

import { useEffect, useState } from 'react';

type PrerenderingDocument = Document & { readonly prerendering?: boolean };

function isPrerendering(): boolean {
  return (document as PrerenderingDocument).prerendering === true;
}

/**
 * 分析脚本的就绪信号：页面 load 完成，且不处于 prerender 隐藏态。
 *
 * Speculation Rules 预渲染（issue #24）会执行页面 JS；若在 prerender 阶段挂载
 * GA/Clarity，会记录并不存在的访问与回放。`document.prerendering` 只在 Chrome
 * 的 prerender 上下文里为 true，页面被激活时会派发 `prerenderingchange`，届时再放行。
 */
export function useAnalyticsReady(): boolean {
  const [isReady, setIsReady] = useState(false);

  useEffect(() => {
    if (isReady) return;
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
