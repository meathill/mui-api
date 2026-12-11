import { NextResponse } from 'next/server';
import { getSession } from '@/lib/session';
import { parseTopUpProvider, TOP_UP_AMOUNT_ERROR_MESSAGE } from '@/lib/top-up';
import { createTopUpCheckoutSession } from '@/lib/top-up-service';
import {
  createWaffoTopUpCheckout,
  WAFFO_CHECKOUT_FAILED_MESSAGE,
  WAFFO_DISABLED_MESSAGE,
} from '@/lib/top-up-service/waffo';

export const UNSUPPORTED_PROVIDER_MESSAGE = '不支持的支付方式';

export async function POST(request: Request) {
  try {
    const { user } = await getSession();
    if (!user) {
      return NextResponse.json({ error: '未登录' }, { status: 401 });
    }

    const body = (await request.json()) as { amount?: number; locale?: string; provider?: unknown };
    // provider 缺省为 stripe，兼容旧调用方；未知值明确拒绝，避免静默走错渠道
    const provider = parseTopUpProvider(body.provider);
    if (!provider) {
      return NextResponse.json({ error: UNSUPPORTED_PROVIDER_MESSAGE }, { status: 400 });
    }

    const params = {
      amount: body.amount ?? 0,
      locale: body.locale,
      origin: new URL(request.url).origin,
      user,
    };
    const result =
      provider === 'waffo' ? await createWaffoTopUpCheckout(params) : await createTopUpCheckoutSession(params);

    return NextResponse.json(result);
  } catch (error) {
    console.error('POST /api/user/top-up/checkout 错误:', error);
    const message = error instanceof Error ? error.message : '服务器内部错误';
    const status =
      message === TOP_UP_AMOUNT_ERROR_MESSAGE || message === WAFFO_DISABLED_MESSAGE
        ? 400
        : message === WAFFO_CHECKOUT_FAILED_MESSAGE
          ? 502
          : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
