// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import type { TopUpProvider } from '@/lib/top-up';
import zhMessages from '../../messages/zh.json';
import { TopUpDialog } from './top-up-dialog';

function renderDialog(props: Partial<Parameters<typeof TopUpDialog>[0]> = {}) {
  const onOpenChange = vi.fn();
  const onAmountChange = vi.fn();
  const onTopUp = vi.fn();
  const view = render(
    <NextIntlClientProvider locale="zh" messages={zhMessages}>
      <TopUpDialog
        open={props.open ?? true}
        amount={props.amount ?? null}
        providers={props.providers ?? (['stripe'] as TopUpProvider[])}
        pending={props.pending ?? null}
        errorMessage={props.errorMessage ?? null}
        onAmountChange={onAmountChange}
        onOpenChange={onOpenChange}
        onTopUp={onTopUp}
      />
    </NextIntlClientProvider>,
  );
  return { onAmountChange, onOpenChange, onTopUp, view };
}

const BOTH_PROVIDERS: TopUpProvider[] = ['stripe', 'waffo'];

describe('TopUpDialog（余额卡快速充值弹窗，issue #23）', () => {
  it('打开时展示标题与三个档位按钮，$20 为推荐档', () => {
    renderDialog();

    expect(screen.getByText('选择充值金额')).toBeInTheDocument();
    for (const amount of [10, 20, 50]) {
      expect(screen.getByRole('button', { name: `充值 $${amount}` })).toBeInTheDocument();
    }
  });

  it('只有一种支付方式：选择档位后关闭弹窗并直接回调（金额，渠道）', async () => {
    const user = userEvent.setup();
    const { onAmountChange, onOpenChange, onTopUp } = renderDialog();

    await user.click(screen.getByRole('button', { name: '充值 $20' }));

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onTopUp).toHaveBeenCalledExactlyOnceWith(20, 'stripe');
    expect(onAmountChange).not.toHaveBeenCalled();
  });

  it('跳转中：对应档位显示跳转文案，全部按钮禁用', () => {
    renderDialog({ pending: { amount: 10, provider: 'stripe' } });

    expect(screen.getByRole('button', { name: '跳转到 Stripe...' })).toBeInTheDocument();
    for (const name of ['充值 $20', '充值 $50']) {
      expect(screen.getByRole('button', { name })).toBeDisabled();
    }
  });

  it('关闭状态不渲染弹窗内容', () => {
    renderDialog({ open: false });

    expect(screen.queryByText('选择充值金额')).not.toBeInTheDocument();
  });

  describe('多种支付方式：先选金额，再选支付方式', () => {
    it('第一步选金额后不立即支付，而是进入第二步', async () => {
      const user = userEvent.setup();
      const { onAmountChange, onOpenChange, onTopUp } = renderDialog({ providers: BOTH_PROVIDERS });

      await user.click(screen.getByRole('button', { name: '充值 $50' }));

      expect(onAmountChange).toHaveBeenCalledExactlyOnceWith(50);
      expect(onTopUp).not.toHaveBeenCalled();
      expect(onOpenChange).not.toHaveBeenCalled();
    });

    it('第二步展示已选金额与全部支付方式', () => {
      renderDialog({ amount: 20, providers: BOTH_PROVIDERS });

      expect(screen.getByText('选择支付方式')).toBeInTheDocument();
      expect(screen.getByText('本次充值 $20，请选择支付方式。')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '使用 Stripe 支付' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '使用 Waffo Pancake 支付' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '充值 $10' })).not.toBeInTheDocument();
    });

    it('第二步选择支付方式后回调（金额，渠道），弹窗保持打开', async () => {
      const user = userEvent.setup();
      const { onOpenChange, onTopUp } = renderDialog({ amount: 20, providers: BOTH_PROVIDERS });

      await user.click(screen.getByRole('button', { name: '使用 Waffo Pancake 支付' }));

      expect(onTopUp).toHaveBeenCalledExactlyOnceWith(20, 'waffo');
      expect(onOpenChange).not.toHaveBeenCalled();
    });

    it('两种支付方式按钮同级：同为 press 样式，仅品牌色不同', () => {
      renderDialog({ amount: 20, providers: BOTH_PROVIDERS });

      const stripe = screen.getByRole('button', { name: '使用 Stripe 支付' });
      const waffo = screen.getByRole('button', { name: '使用 Waffo Pancake 支付' });

      expect(stripe.className).toContain('bg-[#635bff]');
      expect(waffo.className).toContain('bg-[#72e857]');
      for (const button of [stripe, waffo]) {
        expect(button.className).toContain('border-2');
        expect(button.className).not.toContain('bg-popover');
      }
    });

    it('第二步可返回重新选金额', async () => {
      const user = userEvent.setup();
      const { onAmountChange } = renderDialog({ amount: 20, providers: BOTH_PROVIDERS });

      await user.click(screen.getByRole('button', { name: '重新选择金额' }));

      expect(onAmountChange).toHaveBeenCalledExactlyOnceWith(null);
    });

    it('跳转中：当前方式显示跳转文案，其余按钮与返回都禁用', () => {
      renderDialog({ amount: 20, pending: { amount: 20, provider: 'waffo' }, providers: BOTH_PROVIDERS });

      expect(screen.getByRole('button', { name: '跳转到 Waffo Pancake...' })).toBeDisabled();
      expect(screen.getByRole('button', { name: '使用 Stripe 支付' })).toBeDisabled();
      expect(screen.getByRole('button', { name: '重新选择金额' })).toBeDisabled();
    });

    it('某种方式失败：展示错误和换方式提示，所有支付方式按钮仍可点', async () => {
      const user = userEvent.setup();
      const { onTopUp } = renderDialog({
        amount: 20,
        errorMessage: '创建 Waffo 支付失败，请稍后重试或选择其他支付方式',
        providers: BOTH_PROVIDERS,
      });

      expect(screen.getByRole('alert')).toHaveTextContent('创建 Waffo 支付失败，请稍后重试或选择其他支付方式');
      expect(screen.getByRole('alert')).toHaveTextContent('你可以换另一种支付方式再试。');
      expect(screen.getByRole('button', { name: '使用 Waffo Pancake 支付' })).toBeEnabled();

      await user.click(screen.getByRole('button', { name: '使用 Stripe 支付' }));
      expect(onTopUp).toHaveBeenCalledExactlyOnceWith(20, 'stripe');
    });
  });
});
