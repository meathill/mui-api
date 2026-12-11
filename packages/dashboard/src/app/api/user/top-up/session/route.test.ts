import type { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { STRIPE_CHECKOUT_SESSION_ID_PLACEHOLDER } from '@/lib/top-up';
import { GET } from './route';

const getSessionMock = vi.fn();
const getTopUpSessionStatusMock = vi.fn();
const getWaffoTopUpSessionStatusMock = vi.fn();

vi.mock('next/server', () => ({
  connection: vi.fn().mockResolvedValue(undefined),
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
  getTopUpSessionStatus: (params: unknown) => getTopUpSessionStatusMock(params),
}));

vi.mock('@/lib/top-up-service/waffo', () => ({
  getWaffoTopUpSessionStatus: (params: unknown) => getWaffoTopUpSessionStatusMock(params),
}));

function makeRequest(sessionId?: string, provider?: string): NextRequest {
  const url = new URL('https://muirouter.com/api/user/top-up/session');
  if (sessionId !== undefined) {
    url.searchParams.set('sessionId', sessionId);
  }
  if (provider !== undefined) {
    url.searchParams.set('provider', provider);
  }
  return { nextUrl: url } as unknown as NextRequest;
}

describe('GET /api/user/top-up/session', () => {
  beforeEach(() => {
    getSessionMock.mockReset();
    getTopUpSessionStatusMock.mockReset();
    getWaffoTopUpSessionStatusMock.mockReset();
    getSessionMock.mockResolvedValue({ user: { id: 'user-1', email: 'user@example.com', name: 'User' } });
  });

  it('缺少 sessionId 时返回 400 且不请求 Stripe', async () => {
    const response = await GET(makeRequest());
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: '缺少 sessionId' });
    expect(getTopUpSessionStatusMock).not.toHaveBeenCalled();
  });

  it.each([STRIPE_CHECKOUT_SESSION_ID_PLACEHOLDER, '{other}', '%7BCHECKOUT_SESSION_ID%7D'])(
    '传入占位符或无效 sessionId（%s）时返回 400 且不请求 Stripe',
    async (sessionId) => {
      const response = await GET(makeRequest(sessionId));
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: '无效的 sessionId' });
      expect(getTopUpSessionStatusMock).not.toHaveBeenCalled();
    },
  );

  it('传入合法 sessionId 时正常查询并返回结果', async () => {
    getTopUpSessionStatusMock.mockResolvedValue({
      amount: 20,
      balanceAfter: 25,
      paymentStatus: 'paid',
      sessionId: 'cs_live_123',
      status: 'credited',
    });

    const response = await GET(makeRequest('cs_live_123'));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      amount: 20,
      balanceAfter: 25,
      paymentStatus: 'paid',
      sessionId: 'cs_live_123',
      status: 'credited',
    });
    expect(getTopUpSessionStatusMock).toHaveBeenCalledExactlyOnceWith({
      checkoutSessionId: 'cs_live_123',
      userId: 'user-1',
    });
  });

  it('provider=stripe 与缺省一致，走 Stripe', async () => {
    getTopUpSessionStatusMock.mockResolvedValue({ status: 'open' });

    const response = await GET(makeRequest('cs_live_123', 'stripe'));

    expect(response.status).toBe(200);
    expect(getTopUpSessionStatusMock).toHaveBeenCalledOnce();
    expect(getWaffoTopUpSessionStatusMock).not.toHaveBeenCalled();
  });

  it('provider=waffo 时走 Waffo，只读本地会话，不请求 Stripe', async () => {
    getWaffoTopUpSessionStatusMock.mockResolvedValue({
      amount: 20,
      balanceAfter: 25,
      paymentStatus: 'paid',
      sessionId: '3f2b9c1e-7a4d-4e8b-9c21-5d6f0a1b2c3d',
      status: 'credited',
    });

    const response = await GET(makeRequest('3f2b9c1e-7a4d-4e8b-9c21-5d6f0a1b2c3d', 'waffo'));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: 'credited' });
    expect(getWaffoTopUpSessionStatusMock).toHaveBeenCalledExactlyOnceWith({
      sessionId: '3f2b9c1e-7a4d-4e8b-9c21-5d6f0a1b2c3d',
      userId: 'user-1',
    });
    expect(getTopUpSessionStatusMock).not.toHaveBeenCalled();
  });

  it('未知 provider 返回 400，不查询任何渠道', async () => {
    const response = await GET(makeRequest('cs_live_123', 'paypal'));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: '不支持的支付方式' });
    expect(getTopUpSessionStatusMock).not.toHaveBeenCalled();
    expect(getWaffoTopUpSessionStatusMock).not.toHaveBeenCalled();
  });

  it('Waffo 会话属于其他用户时返回 403，不存在时返回 404', async () => {
    getWaffoTopUpSessionStatusMock.mockRejectedValueOnce(new Error('无权查看该充值会话'));
    expect((await GET(makeRequest('sess-1', 'waffo'))).status).toBe(403);

    getWaffoTopUpSessionStatusMock.mockRejectedValueOnce(new Error('充值会话不存在'));
    expect((await GET(makeRequest('sess-2', 'waffo'))).status).toBe(404);
  });

  it('未登录返回 401', async () => {
    getSessionMock.mockResolvedValue({ user: null });

    expect((await GET(makeRequest('sess-1', 'waffo'))).status).toBe(401);
  });
});
