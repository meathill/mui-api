import { createSign } from 'node:crypto';
import { getCloudflareContext } from '@opennextjs/cloudflare';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fulfillMock = vi.hoisted(() => vi.fn());
// 临时 RSA 密钥对，仅用于本测试签名；vi.mock 工厂在 import 之前执行，所以放进 hoisted
const keys = await vi.hoisted(async () => {
  const { generateKeyPairSync } = await import('node:crypto');
  return generateKeyPairSync('rsa', { modulusLength: 2048 });
});

vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: vi.fn() }));
vi.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: ResponseInit) => Response.json(body, init),
  },
}));
vi.mock('@/lib/top-up-service/waffo', () => ({
  fulfillWaffoOrderCompleted: (event: unknown) => fulfillMock(event),
}));
// 真实验签逻辑用测试密钥对（SDK 内置的是 Waffo 平台公钥，测试里无法伪造其签名）
vi.mock('@/lib/waffo', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/waffo')>();
  const { verifyWebhook } = await import('@waffo/pancake-ts');
  return {
    ...original,
    verifyWaffoWebhook: (payload: string, signature: string | null) =>
      verifyWebhook(payload, signature, {
        publicKey: keys.publicKey.export({ format: 'pem', type: 'spki' }).toString(),
      }),
  };
});

import { POST } from './route';

function sign(body: string, timestamp = Date.now()) {
  const signer = createSign('RSA-SHA256');
  signer.update(`${timestamp}.${body}`);
  return `t=${timestamp},v1=${signer.sign(keys.privateKey, 'base64')}`;
}

function eventBody(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    id: 'PAY_1',
    timestamp: '2026-12-10T08:30:00.000Z',
    eventType: 'order.completed',
    eventId: 'PAY_1',
    storeId: 'STO_test',
    storeName: 'Store',
    mode: 'test',
    data: { orderId: 'ORD_1', orderMerchantExternalId: 'sess-1' },
    ...overrides,
  });
}

function request(body: string, signature: string | null = sign(body)) {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (signature) {
    headers.set('x-waffo-signature', signature);
  }
  return new Request('https://muirouter.com/api/waffo/webhook', { body, headers, method: 'POST' });
}

describe('POST /api/waffo/webhook', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    fulfillMock.mockReset();
    fulfillMock.mockResolvedValue({ outcome: 'credited', balanceAfter: 25 });
    vi.mocked(getCloudflareContext).mockResolvedValue({
      env: { WAFFO_ENV: 'test', WAFFO_STORE_ID: 'STO_test' },
    } as never);
  });

  it('未配置 Waffo 环境时返回 503', async () => {
    vi.mocked(getCloudflareContext).mockResolvedValue({ env: {} } as never);

    const response = await POST(request(eventBody()));

    expect(response.status).toBe(503);
    expect(fulfillMock).not.toHaveBeenCalled();
  });

  it('缺少签名头返回 400', async () => {
    const response = await POST(request(eventBody(), null));

    expect(response.status).toBe(400);
    expect(fulfillMock).not.toHaveBeenCalled();
  });

  it('签名无效（body 被篡改）返回 400', async () => {
    const body = eventBody();
    const response = await POST(request(`${body} `, sign(body)));

    expect(response.status).toBe(400);
    expect(fulfillMock).not.toHaveBeenCalled();
  });

  it('签名时间戳过旧（重放）返回 400', async () => {
    const body = eventBody();
    const response = await POST(request(body, sign(body, Date.now() - 2 * 60 * 60 * 1000)));

    expect(response.status).toBe(400);
    expect(fulfillMock).not.toHaveBeenCalled();
  });

  it('签名有效但店铺不是本店铺：返回 400，不处理', async () => {
    const response = await POST(request(eventBody({ storeId: 'STO_other' })));

    expect(response.status).toBe(400);
    expect(fulfillMock).not.toHaveBeenCalled();
  });

  it('签名有效但环境不匹配：返回 400，不处理', async () => {
    const response = await POST(request(eventBody({ mode: 'prod' })));

    expect(response.status).toBe(400);
    expect(fulfillMock).not.toHaveBeenCalled();
  });

  it.each(['subscription.activated', 'refund.succeeded', 'chargeback.filed', 'checkout.expired'])(
    '非 order.completed 事件（%s）返回 200 并忽略',
    async (eventType) => {
      const response = await POST(request(eventBody({ eventType })));

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ignored: true, received: true });
      expect(fulfillMock).not.toHaveBeenCalled();
    },
  );

  it('order.completed：交给入账逻辑并返回 200', async () => {
    const response = await POST(request(eventBody()));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ outcome: 'credited', received: true });
    expect(fulfillMock).toHaveBeenCalledOnce();
    expect(fulfillMock.mock.calls[0][0]).toMatchObject({ eventType: 'order.completed', storeId: 'STO_test' });
  });

  it.each(['duplicate', 'ignored', 'rejected'])('入账结果 %s 也返回 200，避免无意义重试', async (outcome) => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    fulfillMock.mockResolvedValue({ outcome, reason: 'x' });

    const response = await POST(request(eventBody()));

    expect(response.status).toBe(200);
    if (outcome === 'ignored' || outcome === 'rejected') {
      expect(warnSpy).toHaveBeenCalledWith(
        'Waffo webhook 未入账:',
        expect.objectContaining({ outcome, reason: 'x', sessionId: 'sess-1' }),
      );
    } else {
      expect(warnSpy).not.toHaveBeenCalled();
    }
  });

  it('会话正在被处理：返回 503 让 Waffo 稍后重投', async () => {
    fulfillMock.mockResolvedValue({ outcome: 'in_progress' });

    const response = await POST(request(eventBody()));

    expect(response.status).toBe(503);
  });

  it('入账/存储出错：返回 500 让 Waffo 重投，且不泄露内部错误信息', async () => {
    fulfillMock.mockRejectedValue(new Error('D1_ERROR: secret internals'));

    const response = await POST(request(eventBody()));

    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain('secret internals');
  });
});
