// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import enMessages from '../../messages/en.json';
import zhMessages from '../../messages/zh.json';
import { SocialLoginButtons } from './social-login-buttons';

const signInSocialMock = vi.fn();

vi.mock('@/lib/auth-client', () => ({
  signIn: {
    social: (args: unknown) => signInSocialMock(args),
  },
}));

const MUICV_OAUTH_NEXT =
  '/oauth/authorize?client_id=muicv&redirect_uri=https%3A%2F%2Fmuicv.com%2Fapi%2Fmuirouter%2Foauth%2Fcallback&state=abc&scope=balance%2Cllm';

function renderButtons(locale: 'en' | 'zh', nextPath?: string | null) {
  const messages = locale === 'zh' ? zhMessages : enMessages;
  return render(
    <NextIntlClientProvider locale={locale} messages={messages}>
      <SocialLoginButtons nextPath={nextPath} />
    </NextIntlClientProvider>,
  );
}

describe('SocialLoginButtons', () => {
  beforeEach(() => {
    signInSocialMock.mockReset();
    signInSocialMock.mockResolvedValue({ data: null, error: null });
  });

  it('无 next 参数时英文跳 /app、中文跳 /zh/app', () => {
    const { unmount } = renderButtons('en');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with GitHub' }));
    expect(signInSocialMock).toHaveBeenLastCalledWith({
      provider: 'github',
      callbackURL: '/app',
    });
    unmount();

    renderButtons('zh');
    fireEvent.click(screen.getByRole('button', { name: '使用 Google 登录' }));
    expect(signInSocialMock).toHaveBeenLastCalledWith({
      provider: 'google',
      callbackURL: '/zh/app',
    });
  });

  it('携带合法 OAuth next 参数时保留完整 query 并按当前语言补前缀', () => {
    const { unmount } = renderButtons('en', MUICV_OAUTH_NEXT);
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with GitHub' }));
    expect(signInSocialMock).toHaveBeenLastCalledWith({
      provider: 'github',
      callbackURL: MUICV_OAUTH_NEXT,
    });
    unmount();

    renderButtons('zh', MUICV_OAUTH_NEXT);
    fireEvent.click(screen.getByRole('button', { name: '使用 GitHub 登录' }));
    expect(signInSocialMock).toHaveBeenLastCalledWith({
      provider: 'github',
      callbackURL: `/zh${MUICV_OAUTH_NEXT}`,
    });
  });

  it('next 已含 locale 前缀时不重复拼接，恶意 next 回落默认控制台路径', () => {
    const { unmount } = renderButtons('zh', `/zh${MUICV_OAUTH_NEXT}`);
    fireEvent.click(screen.getByRole('button', { name: '使用 GitHub 登录' }));
    expect(signInSocialMock).toHaveBeenLastCalledWith({
      provider: 'github',
      callbackURL: `/zh${MUICV_OAUTH_NEXT}`,
    });
    unmount();

    const { unmount: unmountEvil } = renderButtons('en', 'https://evil.com');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with GitHub' }));
    expect(signInSocialMock).toHaveBeenLastCalledWith({
      provider: 'github',
      callbackURL: '/app',
    });
    unmountEvil();

    renderButtons('zh', '//evil.com');
    fireEvent.click(screen.getByRole('button', { name: '使用 GitHub 登录' }));
    expect(signInSocialMock).toHaveBeenLastCalledWith({
      provider: 'github',
      callbackURL: '/zh/app',
    });
  });
});
