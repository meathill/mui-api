'use client';

import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Dialog, DialogDescription, DialogHeader, DialogPopup, DialogTitle } from '@/components/ui/dialog';
import { TOP_UP_AMOUNTS, TOP_UP_PROVIDER_LABELS, type TopUpAmount, type TopUpProvider } from '@/lib/top-up';

// 两个支付方式按钮同级（同为 press 样式），只用各自厂商的品牌色区分，避免一个看起来是主推、另一个是备选
// Stripe 品牌紫 #635BFF；Waffo 品牌绿 #72E857（取自其官网 CTA / 强调色）
const PROVIDER_BUTTON_CLASS_NAMES: Record<TopUpProvider, string> = {
  stripe: 'bg-[#635bff] text-white hover:bg-[#635bff]',
  waffo: 'bg-[#72e857] text-[#1b2e0f] hover:bg-[#72e857]',
};

export interface PendingTopUp {
  amount: number;
  provider: TopUpProvider;
}

interface TopUpDialogProps {
  open: boolean;
  // 已选金额；null 表示还在第一步选金额
  amount: number | null;
  // 当前可用的支付方式；只有一个时选完金额直接跳转，不展示第二步
  providers: TopUpProvider[];
  // 正在跳转的充值请求，null 表示空闲；用于展示跳转中状态并禁用按钮
  pending: PendingTopUp | null;
  // 创建支付失败的提示；展示在第二步，用户可直接换另一种支付方式重试
  errorMessage: string | null;
  onAmountChange(amount: number | null): void;
  onOpenChange(open: boolean): void;
  onTopUp(amount: TopUpAmount, provider: TopUpProvider): void;
}

// 余额卡「充值」按钮弹出的充值框（issue #23）：先选金额，再选支付方式。

// 支付方式失败时留在第二步显示错误，用户不必重新选金额就能换另一种方式。
export function TopUpDialog({
  open,
  amount,
  providers,
  pending,
  errorMessage,
  onAmountChange,
  onOpenChange,
  onTopUp,
}: TopUpDialogProps) {
  const t = useTranslations('dashboard');
  const singleProvider = providers.length <= 1;
  const showMethodStep = amount !== null && !singleProvider;

  function handleSelectAmount(selected: TopUpAmount) {
    if (singleProvider) {
      onOpenChange(false);
      onTopUp(selected, providers[0] ?? 'stripe');
      return;
    }

    onAmountChange(selected);
  }

  if (showMethodStep) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>{t('topUp.methodTitle')}</DialogTitle>
            <DialogDescription>{t('topUp.methodDescription', { amount })}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3 px-6 pb-6">
            {errorMessage && (
              <p role="alert" className="text-sm text-destructive">
                {errorMessage} {t('topUp.tryAnotherMethod')}
              </p>
            )}
            {providers.map((provider) => {
              const label = TOP_UP_PROVIDER_LABELS[provider];
              return (
                <Button
                  key={provider}
                  onClick={() => onTopUp(amount as TopUpAmount, provider)}
                  disabled={pending !== null}
                  size="lg"
                  variant="press"
                  className={PROVIDER_BUTTON_CLASS_NAMES[provider]}
                >
                  {pending?.provider === provider
                    ? t('topUp.redirectingTo', { provider: label })
                    : t('topUp.payWith', { provider: label })}
                </Button>
              );
            })}
            <Button onClick={() => onAmountChange(null)} disabled={pending !== null} variant="ghost">
              {t('topUp.back')}
            </Button>
          </div>
        </DialogPopup>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{t('topUp.dialogTitle')}</DialogTitle>
          <DialogDescription>{t('topUp.hint')}</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 gap-3 px-6 pb-6 sm:grid-cols-3">
          {TOP_UP_AMOUNTS.map((option) => (
            <Button
              key={option}
              onClick={() => handleSelectAmount(option)}
              disabled={pending !== null}
              size="lg"
              variant={option === 20 ? 'press' : 'outline'}
            >
              {pending?.amount === option
                ? t('topUp.redirectingTo', { provider: TOP_UP_PROVIDER_LABELS[pending.provider] })
                : t('topUp.button', { amount: option })}
            </Button>
          ))}
        </div>
      </DialogPopup>
    </Dialog>
  );
}
