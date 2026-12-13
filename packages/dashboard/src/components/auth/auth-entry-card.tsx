'use client';

import { LinkSimple } from '@phosphor-icons/react';
import Image from 'next/image';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Suspense } from 'react';
import { AuthLegalNotice } from '@/components/auth/auth-legal-notice';
import { EmailOtpForm } from '@/components/auth/email-otp-form';
import { SocialLoginButtons } from '@/components/social-login-buttons';
import { Card } from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';
import { Link } from '@/i18n/navigation';
import { buildAuthPageHref, getOAuthAuthorizeContext } from '@/lib/auth-redirect';

interface AuthEntryCardProps {
  mode: 'login' | 'register';
}

interface AuthEntryCardContentProps {
  mode: 'login' | 'register';
  nextPath: string | null;
}

function getOAuthHintMessage(
  otpT: ReturnType<typeof useTranslations<'authOtp'>>,
  mode: 'login' | 'register',
  clientName: string | null,
): string {
  if (mode === 'login') {
    return clientName ? otpT('oauthLoginClientHint', { client: clientName }) : otpT('oauthLoginGenericHint');
  }
  return clientName ? otpT('oauthRegisterClientHint', { client: clientName }) : otpT('oauthRegisterGenericHint');
}

function AuthEntryCardContent({ mode, nextPath }: AuthEntryCardContentProps) {
  const t = useTranslations(mode);
  const otpT = useTranslations('authOtp');
  const oauthContext = getOAuthAuthorizeContext(nextPath);
  const switchHref = buildAuthPageHref(mode === 'login' ? '/register' : '/login', nextPath);

  return (
    <div className="flex min-h-[calc(100vh-8rem)] items-center justify-center px-6">
      <Card className="w-full max-w-sm p-6">
        <Image
          src="/brand/mui-mark.png"
          alt=""
          width={56}
          height={56}
          className="mx-auto mb-3 rounded-lg border-2 border-[var(--brand-ink)] shadow-[0_3px_0_0_var(--brand-ink)]"
          aria-hidden
          priority
        />
        <h1 className="text-xl font-bold text-center mb-5">{t('title')}</h1>

        {oauthContext.isOAuthAuthorize && (
          <div
            role="status"
            className="mb-4 flex items-center gap-2 rounded-md border border-border bg-muted/50 px-3 py-2 text-xs text-muted-foreground"
          >
            <LinkSimple className="size-4 shrink-0 text-primary" aria-hidden />
            <span>{getOAuthHintMessage(otpT, mode, oauthContext.clientName)}</span>
          </div>
        )}

        <SocialLoginButtons nextPath={nextPath} />

        <div className="relative my-4">
          <Separator />
          <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 bg-card px-2 text-xs text-muted-foreground">
            {t('or')}
          </span>
        </div>

        <EmailOtpForm mode={mode} nextPath={nextPath} />

        <p className="text-center text-sm text-muted-foreground mt-4">
          {mode === 'login' ? t('noAccount') : t('hasAccount')}{' '}
          <Link href={switchHref} className="text-primary hover:underline">
            {mode === 'login' ? t('register') : t('login')}
          </Link>
        </p>
        <AuthLegalNotice mode={mode} />
      </Card>
    </div>
  );
}

function AuthEntryCardWithParams({ mode }: AuthEntryCardProps) {
  const searchParams = useSearchParams();
  const nextPath = searchParams.get('next');
  return <AuthEntryCardContent mode={mode} nextPath={nextPath} />;
}

export function AuthEntryCard({ mode }: AuthEntryCardProps) {
  return (
    <Suspense fallback={<AuthEntryCardContent mode={mode} nextPath={null} />}>
      <AuthEntryCardWithParams mode={mode} />
    </Suspense>
  );
}
