import { expect, test } from '@playwright/test';
import { defaultMessages } from './test-messages';

test.describe('客户端导航兜底（issue #27）', () => {
  test('Link 点击被吞掉时，守卫在阈值后硬跳转到目标页', async ({ page }) => {
    // 首次导航可能赶上 Turbopack 冷启动编译 + hydration，给足时间
    test.setTimeout(60_000);
    await page.goto('/');
    // 守卫在 effect 里挂载，等它就绪再制造死点击
    await page.waitForFunction(() => document.documentElement.dataset.navFallbackGuard === 'ready', undefined, {
      timeout: 45_000,
    });

    // 捕获阶段 preventDefault：next/link 看到 defaultPrevented 直接 return，
    // 浏览器也不会走原生跳转——这与线上「点了 9 次没反应」的形态一致
    await page.evaluate(() => {
      document.addEventListener('click', (event) => event.preventDefault(), true);
    });

    await page.getByRole('link', { name: defaultMessages.models.viewAll }).click();

    await expect(page).toHaveURL(/\/models$/, { timeout: 20_000 });
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 20_000 });
  });
});
