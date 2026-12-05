import { expect, test } from '@playwright/test';
import { defaultMessages } from './test-messages';

test.describe('营销页面', () => {
  const registerLink = { name: defaultMessages.header.register, exact: true } as const;
  const signInLink = { name: defaultMessages.header.signIn, exact: true } as const;
  const blogLink = { name: defaultMessages.header.blog, exact: true } as const;
  const pricingLink = { name: defaultMessages.header.pricing, exact: true } as const;

  test.beforeEach(async ({ page }) => {
    await page.route('**/api/user', async (route) => {
      await route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"Unauthorized"}' });
    });
  });

  test('首页可访问且包含标题', async ({ page }) => {
    await page.goto('/');
    const title = page.locator('h1');
    await expect(title).toContainText(defaultMessages.hero.title);
    await expect(title).toContainText(defaultMessages.hero.titleHighlight);
  });

  test('首页模型区展示主流 Provider 卡片，整卡可点击深链到 models 页', async ({ page }) => {
    // 预热 /models 的 Turbopack 按需编译，避免把 dev 编译时间算进软导航断言
    await page.request.get('/models?provider=openai');
    await page.goto('/');
    // 等守卫就绪后再点击，避免落到「Link 已接管但兜底还没挂载」的空窗
    await page.waitForFunction(() => document.documentElement.dataset.navFallbackGuard === 'ready', undefined, {
      timeout: 30_000,
    });

    const modelsSection = page.locator('section').filter({
      has: page.getByRole('heading', { level: 2, name: defaultMessages.models.title }),
    });
    await expect(modelsSection).toBeVisible();

    // Issue #17：卡片是真实链接，点击直达 /models?provider=<id>
    const providerCards = modelsSection.locator('.grid > a');
    await expect(providerCards).toHaveCount(10);
    await expect(providerCards.first()).toHaveAttribute('href', /\/models\?provider=/);
    await expect(modelsSection.getByRole('link', { name: defaultMessages.models.viewAll })).toBeVisible();

    await modelsSection.getByRole('link', { name: /OpenAI/ }).click();
    await expect(page).toHaveURL(/\/models\?provider=openai/);
    await expect(page.locator('select').first()).toHaveValue('openai');
    // 模型 ID 与上游 ID 两列同文本，strict 模式下取 first
    await expect(page.getByRole('cell', { name: 'e2e-openai-chat', exact: true }).first()).toBeVisible();
  });

  test('models 页 ?provider= 深链预选厂商筛选，未知值回落全部', async ({ page }) => {
    await page.goto('/models?provider=moonshot');
    await expect(page.locator('select').first()).toHaveValue('moonshot');
    await expect(page.getByRole('cell', { name: 'kimi-k3', exact: true }).first()).toBeVisible();
    await expect(page.getByRole('cell', { name: 'e2e-openai-chat', exact: true })).toHaveCount(0);

    await page.goto('/models?provider=not-a-provider');
    await expect(page.locator('select').first()).toHaveValue('all');
    await expect(page.getByRole('cell', { name: 'e2e-openai-chat', exact: true }).first()).toBeVisible();
  });

  test('models 页价格链到定价页厂商锚点，信息文案不可选中', async ({ page }) => {
    test.setTimeout(60_000);
    // 首次访问 /pricing 会触发 Turbopack 按需编译；先预热，避免把编译时间算进点击断言
    await page.request.get('/pricing');
    await page.goto('/models');
    await page.waitForFunction(() => document.documentElement.dataset.navFallbackGuard === 'ready', undefined, {
      timeout: 30_000,
    });

    const heading = page.getByRole('heading', { level: 1, name: 'All Models' });
    await expect(heading).toBeVisible();
    // select-none 加在 h1 的父容器上，断言容器而非 h1（user-select 在子元素上的 computed 值不可靠）
    await expect(heading.locator('xpath=..')).toHaveCSS('user-select', 'none');

    const kimiRow = page.getByRole('row').filter({ hasText: 'kimi-k3' });
    const priceLink = kimiRow.getByRole('link', { name: '$3.00', exact: true });
    await expect(priceLink).toHaveAttribute('href', '/pricing#moonshot');

    await priceLink.click();
    await expect(page).toHaveURL(/\/pricing#moonshot$/);
    await expect(page.locator('#moonshot')).toBeVisible();
  });

  test('首页 hero 文案不可选中', async ({ page }) => {
    await page.goto('/');
    const heading = page.locator('h1').first();
    await expect(heading).toBeVisible();
    await expect(heading.locator('xpath=..')).toHaveCSS('user-select', 'none');
  });

  test('首页 Header 按指定顺序展示入口', async ({ page }) => {
    await page.goto('/');
    const logo = page.getByRole('link', { name: 'MuiRouter', exact: true });
    const navigation = page.getByRole('navigation');
    const pricing = navigation.getByRole('link', pricingLink);
    const blog = navigation.getByRole('link', blogLink);
    const language = page.getByRole('combobox');
    const signIn = navigation.getByRole('link', signInLink);

    await expect(logo).toBeVisible();
    await expect(pricing).toBeVisible();
    await expect(blog).toBeVisible();
    await expect(language).toBeVisible();
    await expect(signIn).toBeVisible();
    await expect(navigation.getByRole('link', registerLink)).toHaveCount(0);

    const [logoBox, pricingBox, blogBox, signInBox] = await Promise.all([
      logo.boundingBox(),
      pricing.boundingBox(),
      blog.boundingBox(),
      signIn.boundingBox(),
    ]);

    if (!logoBox || !pricingBox || !blogBox || !signInBox) {
      throw new Error('Header items must be visible before checking order.');
    }

    expect(logoBox.x).toBeLessThan(pricingBox.x);
    expect(pricingBox.x).toBeLessThan(blogBox.x);
    expect(blogBox.x).toBeLessThan(signInBox.x);
    // 语言切换已移至 footer，通过 footer 定位校验可见性，不再参与 header 排序
    await expect(page.locator('footer').getByRole('combobox')).toBeVisible();
  });

  test('点击首页主 CTA 跳转到注册页', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('link', { name: defaultMessages.hero.ctaPrimary, exact: true }).first().click();
    await expect(page).toHaveURL('/register');
  });

  test('点击登录链接跳转到登录页', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('navigation').getByRole('link', signInLink).click();
    await expect(page).toHaveURL('/login');
  });

  test('首页导航包含价格页入口并可跳转', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('navigation').getByRole('link', pricingLink).click();
    await expect(page).toHaveURL('/pricing');
    await expect(page.getByRole('heading', { level: 1, name: defaultMessages.pricing.title })).toBeVisible();
  });

  test('首页导航包含博客入口并可跳转', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('navigation').getByRole('link', blogLink).click();
    await expect(page).toHaveURL('/blog');
    await expect(page.getByRole('heading', { level: 1, name: defaultMessages.blog.title })).toBeVisible();
  });

  test('点击查看定价按钮跳转到价格页', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('link', { name: defaultMessages.hero.ctaSecondary, exact: true }).click();
    await expect(page).toHaveURL('/pricing');
  });

  test('价格页展示 OpenAI、Gemini 和 Moonshot 的主要价格', async ({ page }) => {
    await page.goto('/pricing');
    await expect(page.getByRole('heading', { level: 1, name: defaultMessages.pricing.title })).toBeVisible();
    await expect(page.getByText('OpenAI').first()).toBeVisible();
    await expect(page.getByText('Gemini').first()).toBeVisible();
    await expect(page.getByText('Moonshot AI').first()).toBeVisible();
    await expect(page.getByRole('cell', { name: 'e2e-openai-chat', exact: true }).first()).toBeVisible();
    await expect(page.getByRole('cell', { name: 'e2e-gemini-chat', exact: true }).first()).toBeVisible();
    await expect(page.getByRole('cell', { name: 'kimi-k3', exact: true }).first()).toBeVisible();
  });

  test('博客列表展示 Kimi K3 文章并可进入详情', async ({ page }) => {
    await page.goto('/blog');
    await expect(page.getByRole('heading', { level: 2, name: /Kimi K3 Is Here/ })).toBeVisible();

    const kimiCard = page.locator('article').filter({
      has: page.getByRole('heading', { level: 2, name: /Kimi K3 Is Here/ }),
    });
    await kimiCard.getByRole('link', { name: defaultMessages.blog.readArticle, exact: true }).click();
    await expect(page).toHaveURL('/blog/kimi-k3', { timeout: 15_000 });
    await expect(page.getByRole('heading', { level: 1, name: /Kimi K3 Is Here/ })).toBeVisible({ timeout: 15_000 });
  });

  test('Kimi K3 文章展示官方来源与 API 价格', async ({ page }) => {
    await page.goto('/blog/kimi-k3');

    await expect(page.getByRole('heading', { level: 1, name: /Kimi K3 Is Here/ })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: defaultMessages.blog.sourcesTitle })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Official Kimi K3 release', exact: true })).toBeVisible();
    await expect(page.getByText('Cache-hit input', { exact: true })).toBeVisible();
    await expect(page.getByText('$0.30', { exact: true })).toBeVisible();
  });

  test('GPT-5.6 文章展示官方来源与三档定价说明', async ({ page }) => {
    await page.goto('/blog/gpt-5-6');

    await expect(page.getByRole('heading', { level: 1, name: /GPT-5\.6 Is Here/ })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: defaultMessages.blog.sourcesTitle })).toBeVisible();
    await expect(page.getByRole('link', { name: 'OpenAI GPT-5.6 announcement' })).toBeVisible();
    await expect(page.getByText('gpt-5.6-sol')).toBeVisible();
    await expect(page.getByText('cost to finish a task', { exact: false })).toBeVisible();
  });

  test('GPT-5.6 文章注册 CTA 跳转注册页', async ({ page }) => {
    await page.goto('/blog/gpt-5-6');
    await page.getByRole('link', { name: defaultMessages.blog.ctaButton, exact: true }).last().click();
    await expect(page).toHaveURL('/register');
  });

  test('非英文路径展示本地化博客正文', async ({ page }) => {
    await page.goto('/zh/blog');
    await expect(page.getByRole('heading', { level: 2, name: /Kimi K3 发布/ })).toBeVisible();

    await page.goto('/zh/blog/kimi-k3');
    await expect(page.getByRole('heading', { level: 1, name: /Kimi K3 发布/ })).toBeVisible();
    await expect(page.getByText('2026 年 7 月 17 日，Kimi 发布了新旗舰 Kimi K3')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Kimi K3 官方发布文章' }).last()).toBeVisible();
  });

  test.describe('移动端 375px', () => {
    test.use({ viewport: { width: 375, height: 812 } });

    test('models 价格链接可点，首页 hero 文案不可选中', async ({ page }) => {
      // 同上：预热 /pricing 的按需编译
      await page.request.get('/pricing');
      await page.goto('/models?provider=moonshot');
      await page.waitForFunction(() => document.documentElement.dataset.navFallbackGuard === 'ready', undefined, {
        timeout: 30_000,
      });
      const priceLink = page
        .getByRole('row')
        .filter({ hasText: 'kimi-k3' })
        .getByRole('link', { name: '$3.00', exact: true });
      await expect(priceLink).toBeVisible();

      await priceLink.click();
      await expect(page).toHaveURL(/\/pricing#moonshot$/);
      await expect(page.locator('#moonshot')).toBeVisible();

      await page.goto('/');
      const heading = page.locator('h1').first();
      await expect(heading.locator('xpath=..')).toHaveCSS('user-select', 'none');
    });
  });
});
