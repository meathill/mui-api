'use client';

import Script from 'next/script';
import { flushAnalyticsQueue } from '@/lib/analytics';
import { useAnalyticsReady } from './use-analytics-ready';

/**
 * 把 Microsoft Clarity 推迟到 window.load 之后再挂载，与 DeferredGoogleAnalytics
 * 保持同一策略：营销页 LCP 是瓶颈，分析脚本不该和首屏 CSS / 字体争抢优先级。
 *
 * 脚本就绪后立即 flush analytics.ts 的待发队列：hydration 阶段触发的事件
 * （如从 Stripe 返回的 topup_cancelled）会先暂存，不能因为延迟加载而丢失。
 *
 * 注册页被 Speculation Rules 预渲染时（issue #24），useAnalyticsReady 保证
 * Clarity 等页面被真正激活后才加载，避免产生隐藏态回放。
 */
export function DeferredClarity({ clarityId }: { clarityId: string }) {
  const isReady = useAnalyticsReady();

  if (!isReady) return null;
  return (
    <Script
      id="ms-clarity"
      strategy="afterInteractive"
      onReady={() => {
        // snippet 同步执行完毕后 window.clarity 已可用，此时补发暂存事件
        flushAnalyticsQueue();
      }}
    >
      {`(function(c,l,a,r,i,t,y){c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);})(window,document,"clarity","script","${clarityId}");`}
    </Script>
  );
}
