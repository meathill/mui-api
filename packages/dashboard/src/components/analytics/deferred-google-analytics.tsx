'use client';

import { GoogleAnalytics } from '@next/third-parties/google';
import { useAnalyticsReady } from './use-analytics-ready';

/**
 * 把 @next/third-parties 的 GoogleAnalytics 推迟到 window.load 之后再挂载。
 * 营销页 LCP 元素是 hero 文案（文本），瓶颈是 Render Delay；GTM 脚本被标成 High
 * 优先级并在 <head> 里 preload，会和首屏 CSS / 字体争抢，阻塞 LCP。
 * load 后再注入对普通用户分析几乎无影响，却能显著缩短 /mcp-router 等页的 LCP。
 *
 * 注册页被 Speculation Rules 预渲染时（issue #24），页面 JS 会在隐藏上下文执行，
 * useAnalyticsReady 保证 GA 等页面被真正激活后才加载，避免虚增 page_view。
 */
export function DeferredGoogleAnalytics({ gaId }: { gaId: string }) {
  const isReady = useAnalyticsReady();

  if (!isReady) return null;
  return <GoogleAnalytics gaId={gaId} />;
}
