// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import zhMessages from '../../../../../messages/zh.json';
import LoginPage from './page';

let currentSearchParams = new URLSearchParams();
const signInSocialMock = vi.fn();

vi.mock('next/navigation', () => ({
  useSearchParams: () => currentSearchParams,
}));

vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    refresh: vi.fn(),
  }),
  Link: ({ children, href, ...props }: { children: React.ReactNode; href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock('@/lib/auth-client', () => ({
  authClient: {
    emailOtp: { sendVerificationOtp: vi.fn() },
    signIn: { emailOtp: vi.fn() },
  },
  signIn: {
    social: (args: unknown) => signInSocialMock(args),
  },
}));

const MUICV_OAUTH_NEXT =
  '/oauth/authorize?client_id=muicv&redirect_uri=https%3A%2F%2Fmuicv.com%2Fapi%2Fmuirouter%2Foauth%2Fcallback&state=abc&scope=balance%2Cllm';

function renderLoginPage() {
  return render(
    <NextIntlClientProvider locale="zh" messages={zhMessages}>
      <LoginPage />
    </NextIntlClientProvider>,
  );
}

describe('LoginPage', () => {
  beforeEach(() => {
    currentSearchParams = new URLSearchParams();
    signInSocialMock.mockReset();
    signInSocialMock.mockResolvedValue({ data: null, error: null });
  });

  it('无 next 参数时不展示授权提示，注册链接为 /register 且 GitHub 登录跳 /zh/app', () => {
    renderLoginPage();

    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('link', { name: '注册' })).toHaveAttribute('href', '/register');

    fireEvent.click(screen.getByRole('button', { name: '使用 GitHub 登录' }));
    expect(signInSocialMock).toHaveBeenCalledWith({
      provider: 'github',
      callbackURL: '/zh/app',
    });
  });

  it('携带 MuiCV OAuth next 时展示客户端授权提示、保留注册链接并传入 callbackURL', () => {
    currentSearchParams = new URLSearchParams([['next', MUICV_OAUTH_NEXT]]);
    renderLoginPage();

    expect(screen.getByRole('status')).toHaveTextContent('登录后将继续为 MuiCV 授权。');
    expect(screen.getByRole('link', { name: '注册' })).toHaveAttribute(
      'href',
      `/register?next=${encodeURIComponent(MUICV_OAUTH_NEXT)}`,
    );

    fireEvent.click(screen.getByRole('button', { name: '使用 GitHub 登录' }));
    expect(signInSocialMock).toHaveBeenCalledWith({
      provider: 'github',
      callbackURL: `/zh${MUICV_OAUTH_NEXT}`,
    });
  });

  it('携带未知 client_id 的 OAuth next 时展示通用应用授权提示', () => {
    currentSearchParams = new URLSearchParams([['next', '/oauth/authorize?client_id=other-app&state=123']]);
    renderLoginPage();

    expect(screen.getByRole('status')).toHaveTextContent('登录后将继续完成应用授权。');
  });

  it('携带恶意 next 参数时不展示授权提示且回落为默认跳转', () => {
    currentSearchParams = new URLSearchParams([['next', 'https://evil.com/oauth/authorize?client_id=muicv']]);
    renderLoginPage();

    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('link', { name: '注册' })).toHaveAttribute('href', '/register');

    fireEvent.click(screen.getByRole('button', { name: '使用 GitHub 登录' }));
    expect(signInSocialMock).toHaveBeenCalledWith({
      provider: 'github',
      callbackURL: '/zh/app',
    });
  });
});
