'use client';

import { useEffect } from 'react';
import { setCustomTag, trackEvent } from '@/lib/analytics';

/**
 * 客户端导航兜底（issue #27）。
 *
 * next/link 的点击流程是「先 preventDefault，再把 intent 交给 router.navigate」。
 * 只要 navigate 抛错或卡住（bfcache 恢复后路由队列卡死、路由 RSC 请求挂起等），
 * 这次点击就被吞掉，浏览器也不会回落到原生跳转。营销页又没有 loading.tsx
 * （DEV_NOTE 明确禁止给公开页套 Suspense），用户看到的就是「点了没反应」。
 *
 * 这里在 document 上旁路监听点击：若点击确实被 Link 接管、但 FALLBACK_DELAY_MS
 * 内 URL 没变化，就直接 location.assign 硬跳。阈值放宽是为了不误伤弱网下正常的
 * 软导航——营销页都是静态路由，正常软导航远快于此。
 */

const FALLBACK_DELAY_MS = 4000;

type NavState = 'pending' | 'idle' | 'unknown';

type ClientNavFallbackProps = {
  /** 便于单测替换；生产环境走浏览器原生导航 */
  navigateHard?: (url: string) => void;
};

declare global {
  interface Window {
    /** Next.js 客户端运行时；__pendingUrl 由 experimental.appNavFailHandling 维护 */
    next?: { __pendingUrl?: string };
  }
}

function navigateHardByBrowser(url: string) {
  window.location.assign(url);
}

/** 只读诊断：区分「导航请求已发出但卡住」与「路由压根没启动」 */
function readNavState(): NavState {
  if (!window.next) {
    return 'unknown';
  }
  return window.next.__pendingUrl ? 'pending' : 'idle';
}

function isPrimaryClick(event: MouseEvent) {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

/** 找出这次点击真正会导航到的站内链接；其余情况一律不介入 */
function findNavigableAnchor(event: MouseEvent): HTMLAnchorElement | null {
  if (!isPrimaryClick(event)) {
    return null;
  }

  const target = event.target;
  if (!(target instanceof Element)) {
    return null;
  }

  const anchor = target.closest<HTMLAnchorElement>('a[href]');
  if (!anchor) {
    return null;
  }

  // 新窗口 / 下载 / 外站都不该被兜底接管
  const domTarget = anchor.getAttribute('target');
  if (domTarget && domTarget !== '_self') {
    return null;
  }
  if (anchor.hasAttribute('download')) {
    return null;
  }

  const url = new URL(anchor.href, window.location.href);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return null;
  }
  if (url.origin !== window.location.origin) {
    return null;
  }

  return anchor;
}

/** 同路径同 query 视为同页（含仅 hash 变化的锚点链接） */
function isSamePage(url: URL) {
  const current = new URL(window.location.href);
  return url.pathname === current.pathname && url.search === current.search;
}

export function ClientNavFallback({ navigateHard = navigateHardByBrowser }: ClientNavFallbackProps) {
  useEffect(() => {
    const timers = new Set<number>();
    let hasFallenBack = false;
    let restoredFromBfcache = false;

    // e2e 靠这个标记等待守卫挂载完成，避免在 hydration 前制造死点击
    document.documentElement.dataset.navFallbackGuard = 'ready';

    function clearTimers() {
      for (const timer of timers) {
        window.clearTimeout(timer);
      }
      timers.clear();
    }

    function handleClick(event: MouseEvent) {
      const anchor = findNavigableAnchor(event);
      if (!anchor) {
        return;
      }

      const targetUrl = new URL(anchor.href, window.location.href);
      const trackEventName = anchor.dataset.trackEvent;
      if (trackEventName) {
        trackEvent(trackEventName, { to: targetUrl.pathname });
      }

      if (isSamePage(targetUrl)) {
        return;
      }

      const startHref = window.location.href;

      // 捕获阶段读不到 Link 的 preventDefault，等本轮事件分发结束再判定
      const checkTimer = window.setTimeout(() => {
        timers.delete(checkTimer);
        if (!event.defaultPrevented || hasFallenBack) {
          return;
        }
        if (window.location.href !== startHref) {
          return;
        }

        const navState = readNavState();
        const fallbackTimer = window.setTimeout(() => {
          timers.delete(fallbackTimer);
          if (hasFallenBack || window.location.href !== startHref) {
            return;
          }

          hasFallenBack = true;
          trackEvent('client_nav_fallback', {
            from: new URL(startHref).pathname,
            to: targetUrl.pathname,
            navState,
            restored: restoredFromBfcache,
          });
          setCustomTag('nav_fallback', targetUrl.pathname);
          navigateHard(targetUrl.href);
        }, FALLBACK_DELAY_MS);
        timers.add(fallbackTimer);
      }, 0);
      timers.add(checkTimer);
    }

    function handlePageShow(event: PageTransitionEvent) {
      if (!event.persisted) {
        return;
      }
      restoredFromBfcache = true;
      setCustomTag('bfcache_restored', 'true');
    }

    document.addEventListener('click', handleClick, { capture: true, passive: true });
    window.addEventListener('pageshow', handlePageShow);

    return () => {
      clearTimers();
      document.removeEventListener('click', handleClick, { capture: true });
      window.removeEventListener('pageshow', handlePageShow);
      delete document.documentElement.dataset.navFallbackGuard;
    };
  }, [navigateHard]);

  return null;
}
