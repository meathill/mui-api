import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TOP_UP_AMOUNT_ERROR_MESSAGE } from '@/lib/top-up';
import { WAFFO_CHECKOUT_FAILED_MESSAGE, WAFFO_DISABLED_MESSAGE } from '@/lib/top-up-service/waffo';
import { POST } from './route';

const getSessionMock = vi.fn();
const createStripeMock = vi.fn();
const createWaffoMock = vi.fn();

vi.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) =>
      new Response(JSON.stringify(body), {
        headers: { 'Content-Type': 'application/json' },
        status: init?.status ?? 200,
      }),
  },
}));

vi.mock('@/lib/session', () => ({
  getSession: () => getSessionMock(),
}));

vi.mock('@/lib/top-up-service', () => ({
  createTopUpCheckoutSession: (params: unknown) => createStripeMock(params),
}));

vi.mock('@/lib/top-up-service/waffo', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/top-up-service/waffo')>()),
  createWaffoTopUpCheckout: (params: unknown) => createWaffoMock(params),
}));

const user = { id: 'user-1', email: 'user@example.com', name: 'User' };

function makeRequest(body: unknown): Request {
  return new Request('https://muirouter.com/api/user/top-up/checkout', {
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  });
}

describe('POST /api/user/top-up/checkout', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    getSessionMock.mockReset();
    createStripeMock.mockReset();
    createWaffoMock.mockReset();
    getSessionMock.mockResolvedValue({ user });
    createStripeMock.mockResolvedValue({ sessionId: 'cs_1', url: 'https://checkout.stripe.com/x' });
    createWaffoMock.mockResolvedValue({ sessionId: 'uuid-1', url: 'https://pancake.waffo.ai/x' });
  });

  it('未登录返回 401', async () => {
    getSessionMock.mockResolvedValue({ user: null });

    const response = await POST(makeRequest({ amount: 20 }));

    expect(response.status).toBe(401);
    expect(createStripeMock).not.toHaveBeenCalled();
    expect(createWaffoMock).not.toHaveBeenCalled();
  });

  it('旧调用方不带 provider：仍走 Stripe', async () => {
    const response = await POST(makeRequest({ amount: 20, locale: 'zh' }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ sessionId: 'cs_1', url: 'https://checkout.stripe.com/x' });
    expect(createStripeMock).toHaveBeenCalledExactlyOnceWith({
      amount: 20,
      locale: 'zh',
      origin: 'https://muirouter.com',
      user,
    });
    expect(createWaffoMock).not.toHaveBeenCalled();
  });

  it('provider=stripe：走 Stripe', async () => {
    await POST(makeRequest({ amount: 10, provider: 'stripe' }));

    expect(createStripeMock).toHaveBeenCalledOnce();
    expect(createWaffoMock).not.toHaveBeenCalled();
  });

  it('provider=waffo：走 Waffo，不触碰 Stripe', async () => {
    const response = await POST(makeRequest({ amount: 50, locale: 'en', provider: 'waffo' }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ sessionId: 'uuid-1', url: 'https://pancake.waffo.ai/x' });
    expect(createWaffoMock).toHaveBeenCalledExactlyOnceWith({
      amount: 50,
      locale: 'en',
      origin: 'https://muirouter.com',
      user,
    });
    expect(createStripeMock).not.toHaveBeenCalled();
  });

  it('未知 provider 返回 400，不创建任何结账', async () => {
    const response = await POST(makeRequest({ amount: 20, provider: 'paypal' }));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: '不支持的支付方式' });
    expect(createStripeMock).not.toHaveBeenCalled();
    expect(createWaffoMock).not.toHaveBeenCalled();
  });

  it('金额非法返回 400；Waffo 未启用返回 400；Waffo 上游失败返回 502', async () => {
    createWaffoMock.mockRejectedValueOnce(new Error(TOP_UP_AMOUNT_ERROR_MESSAGE));
    expect((await POST(makeRequest({ amount: 7, provider: 'waffo' }))).status).toBe(400);

    createWaffoMock.mockRejectedValueOnce(new Error(WAFFO_DISABLED_MESSAGE));
    expect((await POST(makeRequest({ amount: 20, provider: 'waffo' }))).status).toBe(400);

    createWaffoMock.mockRejectedValueOnce(new Error(WAFFO_CHECKOUT_FAILED_MESSAGE));
    const response = await POST(makeRequest({ amount: 20, provider: 'waffo' }));
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: WAFFO_CHECKOUT_FAILED_MESSAGE });
  });

  it('Stripe 失败仍保持原有 500 行为', async () => {
    createStripeMock.mockRejectedValueOnce(new Error('Stripe 挂了'));

    const response = await POST(makeRequest({ amount: 20 }));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Stripe 挂了' });
  });
});
