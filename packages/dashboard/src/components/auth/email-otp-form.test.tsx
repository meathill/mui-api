// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import zhMessages from '../../../messages/zh.json';
import { EmailOtpForm } from './email-otp-form';

const pushMock = vi.fn();
const refreshMock = vi.fn();
const sendVerificationOtpMock = vi.fn();
const signInEmailOtpMock = vi.fn();

vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({
    push: pushMock,
    refresh: refreshMock,
  }),
}));

vi.mock('@/lib/auth-client', () => ({
  authClient: {
    emailOtp: {
      sendVerificationOtp: (args: unknown) => sendVerificationOtpMock(args),
    },
    signIn: {
      emailOtp: (args: unknown) => signInEmailOtpMock(args),
    },
  },
}));

function renderForm(nextPath?: string | null) {
  return render(
    <NextIntlClientProvider locale="zh" messages={zhMessages}>
      <EmailOtpForm mode="login" nextPath={nextPath} />
    </NextIntlClientProvider>,
  );
}

async function completeOtpFlow() {
  const emailInput = screen.getByPlaceholderText('you@example.com');
  fireEvent.change(emailInput, { target: { value: 'user@example.com' } });
  fireEvent.submit(emailInput.closest('form') as HTMLFormElement);

  await screen.findByText(/请输入发送至/);
  const otpInputs = Array.from(document.querySelectorAll<HTMLInputElement>('[data-slot="otp-field-input"]'));
  expect(otpInputs).toHaveLength(6);

  for (const [index, input] of otpInputs.entries()) {
    fireEvent.change(input, { target: { value: String(index + 1) } });
  }
}

describe('EmailOtpForm', () => {
  beforeEach(() => {
    pushMock.mockReset();
    refreshMock.mockReset();
    sendVerificationOtpMock.mockReset();
    signInEmailOtpMock.mockReset();
    sendVerificationOtpMock.mockResolvedValue({ data: { success: true }, error: null });
    signInEmailOtpMock.mockResolvedValue({ data: { user: { id: 'u1' } }, error: null });
    window.localStorage.clear();
  });

  it('无 nextPath 时验证成功后跳转到 /app', async () => {
    renderForm();
    await completeOtpFlow();

    await waitFor(() => {
      expect(pushMock).toHaveBeenCalledWith('/app');
    });
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });

  it('携带合法 nextPath 时验证成功后跳转到目标授权页', async () => {
    const nextPath = '/oauth/authorize?client_id=muicv&state=abc';
    renderForm(nextPath);
    await completeOtpFlow();

    await waitFor(() => {
      expect(pushMock).toHaveBeenCalledWith(nextPath);
    });
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });

  it('nextPath 已带 locale 前缀时自动剥离前缀再交给 next-intl router', async () => {
    renderForm('/zh/oauth/authorize?client_id=muicv');
    await completeOtpFlow();

    await waitFor(() => {
      expect(pushMock).toHaveBeenCalledWith('/oauth/authorize?client_id=muicv');
    });
  });

  it('携带恶意 nextPath 时回落跳转到 /app', async () => {
    renderForm('//evil.com');
    await completeOtpFlow();

    await waitFor(() => {
      expect(pushMock).toHaveBeenCalledWith('/app');
    });
  });
});
