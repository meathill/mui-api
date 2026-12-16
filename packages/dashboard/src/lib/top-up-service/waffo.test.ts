import { fileURLToPath } from 'node:url';
import { getCloudflareContext } from '@opennextjs/cloudflare';
import type { WebhookEvent } from '@waffo/pancake-ts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TOP_UP_AMOUNT_ERROR_MESSAGE, TOP_UP_PROCESSING_STALE_SECONDS } from '@/lib/top-up';
import { getWaffoClient } from '@/lib/waffo';
import { addWalletBalance } from '@/lib/wallet-do';
import { createSqliteD1, type SqliteD1 } from '@/test/sqlite-d1';
import { ensureUserRecord } from './db';
import { sendRechargeEmailIfConfigured } from './utils';
import {
  createWaffoTopUpCheckout,
  fulfillWaffoOrderCompleted,
  getWaffoTopUpSessionStatus,
  WAFFO_CHECKOUT_FAILED_MESSAGE,
  WAFFO_DISABLED_MESSAGE,
  WAFFO_SESSION_FORBIDDEN_MESSAGE,
  WAFFO_SESSION_NOT_FOUND_MESSAGE,
} from './waffo';

const state = vi.hoisted(() => ({ d1: null as unknown, balance: 0 }));

vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: vi.fn() }));
vi.mock('@/lib/db', async () => {
  const { drizzle: drizzleD1 } = await import('drizzle-orm/d1');
  const schema = await import('@/db/app-schema');
  return { getDb: async () => drizzleD1(state.d1 as D1Database, { schema }) };
});
vi.mock('@/lib/kv', () => ({ getKV: vi.fn().mockResolvedValue({}) }));
vi.mock('@/lib/wallet-do', () => ({
  addWalletBalance: vi.fn(),
  getWallet: vi.fn().mockResolvedValue({}),
}));
vi.mock('./db', () => ({ ensureUserRecord: vi.fn().mockResolvedValue({}) }));
vi.mock('./utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./utils')>()),
  sendRechargeEmailIfConfigured: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/lib/waffo', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/waffo')>()),
  getWaffoClient: vi.fn(),
}));

const PRODUCT_IDS = JSON.stringify({ 10: 'PROD_10', 20: 'PROD_20', 50: 'PROD_50' });
const user = { id: 'user-1', email: 'user@example.com', name: 'User' };

function migration(name: string) {
  return fileURLToPath(new URL(`../../../../shared-db/drizzle/${name}`, import.meta.url));
}

let sqlite: SqliteD1;

function createEnv(overrides: Record<string, unknown> = {}) {
  return {
    DB: sqlite.d1,
    WALLET: {},
    WAFFO_ENV: 'test',
    WAFFO_MERCHANT_ID: 'MER_test',
    WAFFO_PRIVATE_KEY: 'pem',
    WAFFO_PRODUCT_IDS: PRODUCT_IDS,
    WAFFO_STORE_ID: 'STO_test',
    ...overrides,
  };
}

function useEnv(overrides: Record<string, unknown> = {}) {
  vi.mocked(getCloudflareContext).mockResolvedValue({ env: createEnv(overrides) } as never);
}

function seedSession(overrides: Record<string, unknown> = {}) {
  const row = { id: 'sess-1', user_id: 'user-1', amount: 20, status: 'created', updated_at: null, ...overrides };
  sqlite.raw
    .prepare(
      `INSERT INTO waffo_topup_sessions (id, user_id, amount, currency, status, created_at, updated_at)
       VALUES (?, ?, ?, 'USD', ?, unixepoch(), COALESCE(?, unixepoch()))`,
    )
    .run(row.id as string, row.user_id as string, row.amount as number, row.status as string, row.updated_at as never);
}

function getSession(id = 'sess-1') {
  return sqlite.raw.prepare('SELECT * FROM waffo_topup_sessions WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
}

function rechargeRows() {
  return sqlite.raw.prepare('SELECT * FROM recharge_logs').all() as Array<Record<string, unknown>>;
}

function createEvent(dataOverrides: Record<string, unknown> = {}): WebhookEvent {
  return {
    id: 'PAY_1',
    timestamp: '2026-12-10T08:30:00.000Z',
    eventType: 'order.completed',
    eventId: 'PAY_1',
    storeId: 'STO_test',
    storeName: 'Store',
    mode: 'test',
    data: {
      orderId: 'ORD_1',
      orderStatus: 'completed',
      buyerEmail: 'buyer@example.com',
      merchantProvidedBuyerIdentity: 'user-1',
      orderMerchantExternalId: 'sess-1',
      orderMetadata: { userEmail: 'user@example.com' },
      currency: 'USD',
      amount: '20.00',
      taxAmount: '0.00',
      listPrice: { subtotal: '20.00', taxAmount: '0.00', total: '20.00' },
      productName: 'Top-up',
      paymentId: 'PAY_1',
      paymentStatus: 'succeeded',
      ...dataOverrides,
    },
  } as WebhookEvent;
}

beforeEach(() => {
  sqlite = createSqliteD1([
    migration('0003_add_recharge_logs.sql'),
    migration('0005_add_stripe_topups.sql'),
    migration('0033_add_waffo_topups.sql'),
  ]);
  state.d1 = sqlite.d1;
  state.balance = 5;
  useEnv();
  vi.mocked(addWalletBalance).mockReset();
  vi.mocked(addWalletBalance).mockImplementation(async (_wallet, _userId, amount) => {
    state.balance += amount;
    return { data: { balance: state.balance }, metadata: {} } as never;
  });
  vi.mocked(ensureUserRecord).mockClear();
  vi.mocked(sendRechargeEmailIfConfigured).mockReset();
  vi.mocked(sendRechargeEmailIfConfigured).mockResolvedValue(undefined);
  vi.mocked(getWaffoClient).mockReset();
});

describe('createWaffoTopUpCheckout', () => {
  function mockClient(create: ReturnType<typeof vi.fn>) {
    vi.mocked(getWaffoClient).mockReturnValue({ checkout: { authenticated: { create } } } as never);
  }

  it.each([0, 9, 30, Number.NaN])('在访问 Waffo 前拒绝非法金额 %s', async (amount) => {
    await expect(
      createWaffoTopUpCheckout({ amount, locale: 'zh', origin: 'https://muirouter.com', user }),
    ).rejects.toThrow(TOP_UP_AMOUNT_ERROR_MESSAGE);
    expect(getCloudflareContext).not.toHaveBeenCalled();
  });

  it('Waffo 未配置完整时抛出未启用错误，且不写库', async () => {
    useEnv({ WAFFO_PRODUCT_IDS: '' });

    await expect(
      createWaffoTopUpCheckout({ amount: 20, locale: 'zh', origin: 'https://muirouter.com', user }),
    ).rejects.toThrow(WAFFO_DISABLED_MESSAGE);
    expect(sqlite.raw.prepare('SELECT COUNT(*) AS n FROM waffo_topup_sessions').get()).toEqual({ n: 0 });
  });

  it('成功：写入 created 会话行，并用正确参数创建 Waffo 结账', async () => {
    const create = vi.fn().mockResolvedValue({
      checkoutUrl: 'https://pancake.waffo.ai/store/x/checkout/cs_1#token=abc',
      sessionId: 'cs_1',
    });
    mockClient(create);

    const result = await createWaffoTopUpCheckout({
      amount: 20,
      locale: 'zh',
      origin: 'https://muirouter.com',
      user,
    });

    expect(result.url).toBe('https://pancake.waffo.ai/store/x/checkout/cs_1#token=abc');
    const row = getSession(result.sessionId);
    expect(row).toMatchObject({
      amount: 20,
      currency: 'USD',
      status: 'created',
      user_id: 'user-1',
      waffo_session_id: 'cs_1',
    });
    expect(ensureUserRecord).toHaveBeenCalledOnce();

    const params = create.mock.calls[0][0];
    expect(params).toMatchObject({
      productId: 'PROD_20',
      currency: 'USD',
      buyerIdentity: 'user-1',
      buyerEmail: 'user@example.com',
      orderMerchantExternalId: result.sessionId,
      metadata: { type: 'wallet_top_up', topUpAmount: '20', userId: 'user-1', userEmail: 'user@example.com' },
    });
    const successUrl = new URL(params.successUrl);
    expect(successUrl.pathname).toBe('/zh/app');
    expect(successUrl.searchParams.get('topUp')).toBe('success');
    expect(successUrl.searchParams.get('provider')).toBe('waffo');
    expect(successUrl.searchParams.get('session_id')).toBe(result.sessionId);
  });

  it('每档金额映射到各自的商品', async () => {
    const create = vi.fn().mockResolvedValue({ checkoutUrl: 'https://x', sessionId: 'cs_1' });
    mockClient(create);

    for (const amount of [10, 20, 50] as const) {
      await createWaffoTopUpCheckout({ amount, locale: 'zh', origin: 'https://muirouter.com', user });
    }

    expect(create.mock.calls.map((call) => call[0].productId)).toEqual(['PROD_10', 'PROD_20', 'PROD_50']);
  });

  it('SDK 报错：会话标记为 cancelled，用户只看到通用错误', async () => {
    mockClient(vi.fn().mockRejectedValue(new Error('upstream secret detail')));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(
      createWaffoTopUpCheckout({ amount: 10, locale: 'zh', origin: 'https://muirouter.com', user }),
    ).rejects.toThrow(WAFFO_CHECKOUT_FAILED_MESSAGE);

    const rows = sqlite.raw.prepare('SELECT status, last_error FROM waffo_topup_sessions').all();
    expect(rows).toEqual([{ last_error: 'upstream secret detail', status: 'cancelled' }]);
  });
});

describe('getWaffoTopUpSessionStatus', () => {
  function mockGraphql(query: ReturnType<typeof vi.fn>) {
    vi.mocked(getWaffoClient).mockReturnValue({ graphql: { query } } as never);
  }

  function createGraphqlPayload(
    overrides: { order?: Record<string, unknown> | null; payment?: Record<string, unknown> | null } = {},
  ) {
    return {
      data: {
        onetimeOrders:
          overrides.order === null
            ? []
            : [
                {
                  buyerEmail: 'buyer@example.com',
                  currency: 'USD',
                  id: 'ORD_1',
                  metadata: JSON.stringify({ userEmail: 'user@example.com', userId: 'user-1' }),
                  orderMerchantExternalId: 'sess-1',
                  priceSnapshot: { currency: 'USD', subtotal: '20.00', total: '22.00' },
                  status: 'completed',
                  ...overrides.order,
                },
              ],
        payments:
          overrides.payment === null
            ? []
            : [
                {
                  id: 'PAY_1',
                  orderId: 'ORD_1',
                  orderMerchantExternalId: 'sess-1',
                  snapshotAmountDetails: { currency: 'USD', listTotal: '22.00', subtotal: '20.00', total: '22.00' },
                  status: 'succeeded',
                  ...overrides.payment,
                },
              ],
      },
    };
  }

  it.each([
    ['created', 'open'],
    ['processing', 'processing'],
    ['credited', 'credited'],
    ['failed', 'failed'],
    ['cancelled', 'cancelled'],
  ])('本地状态 %s 映射为 %s', async (localStatus, expected) => {
    seedSession({ status: localStatus });

    const result = await getWaffoTopUpSessionStatus({ sessionId: 'sess-1', userId: 'user-1' });

    expect(result).toMatchObject({ amount: 20, sessionId: 'sess-1', status: expected });
  });

  it('会话不存在 / 属于其他用户时报错', async () => {
    seedSession();

    await expect(getWaffoTopUpSessionStatus({ sessionId: 'nope', userId: 'user-1' })).rejects.toThrow(
      WAFFO_SESSION_NOT_FOUND_MESSAGE,
    );
    await expect(getWaffoTopUpSessionStatus({ sessionId: 'sess-1', userId: 'user-2' })).rejects.toThrow(
      WAFFO_SESSION_FORBIDDEN_MESSAGE,
    );
  });

  it('Webhook 未到但 GraphQL 查到已完成付款：主动入账并返回 credited', async () => {
    seedSession({ status: 'created' });
    mockGraphql(vi.fn().mockResolvedValue(createGraphqlPayload()));

    const result = await getWaffoTopUpSessionStatus({ sessionId: 'sess-1', userId: 'user-1' });

    expect(result).toMatchObject({
      amount: 20,
      balanceAfter: 25,
      paymentStatus: 'paid',
      sessionId: 'sess-1',
      status: 'credited',
    });
    expect(addWalletBalance).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'user-1', 20);
    expect(rechargeRows()).toMatchObject([
      {
        amount: 20,
        balance_after: 25,
        note: 'Waffo Pancake 自动充值',
        source: 'waffo_pancake',
        source_id: 'PAY_1',
        user_id: 'user-1',
      },
    ]);
    expect(sendRechargeEmailIfConfigured).toHaveBeenCalledWith('user@example.com', 20, 25);
  });

  it('回跳主动查单与 Webhook 并发执行：仅入账一次', async () => {
    seedSession({ status: 'created' });
    mockGraphql(vi.fn().mockResolvedValue(createGraphqlPayload()));

    const [statusResult, webhookResult] = await Promise.all([
      getWaffoTopUpSessionStatus({ sessionId: 'sess-1', userId: 'user-1' }),
      fulfillWaffoOrderCompleted(createEvent()),
    ]);

    expect(['credited', 'open', 'processing']).toContain(statusResult.status);
    expect(['credited', 'in_progress', 'duplicate']).toContain(webhookResult.outcome);
    expect(addWalletBalance).toHaveBeenCalledOnce();
    expect(rechargeRows()).toHaveLength(1);
    expect(state.balance).toBe(25);
  });

  it('GraphQL 返回未支付或空订单：保持 open，不加余额', async () => {
    seedSession({ status: 'created' });
    mockGraphql(vi.fn().mockResolvedValue(createGraphqlPayload({ order: { status: 'awaiting_payment' } })));

    const result = await getWaffoTopUpSessionStatus({ sessionId: 'sess-1', userId: 'user-1' });

    expect(result).toMatchObject({ sessionId: 'sess-1', status: 'open' });
    expect(addWalletBalance).not.toHaveBeenCalled();
    expect(rechargeRows()).toHaveLength(0);
  });

  it.each([
    ['买家身份不一致', { order: { metadata: JSON.stringify({ userId: 'user-2' }) } }],
    [
      '币种不一致',
      { order: { currency: 'EUR' }, payment: { snapshotAmountDetails: { currency: 'EUR', total: '20.00' } } },
    ],
    [
      '金额与档位不一致',
      {
        order: { priceSnapshot: { currency: 'USD', subtotal: '5.00', total: '5.00' } },
        payment: { snapshotAmountDetails: { currency: 'USD', listTotal: '5.00', subtotal: '5.00', total: '5.00' } },
      },
    ],
  ])('GraphQL 校验不通过（%s）：拒绝入账并标 failed', async (_name, payloadOverrides) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    seedSession({ status: 'created' });
    mockGraphql(vi.fn().mockResolvedValue(createGraphqlPayload(payloadOverrides)));

    const result = await getWaffoTopUpSessionStatus({ sessionId: 'sess-1', userId: 'user-1' });

    expect(result).toMatchObject({ sessionId: 'sess-1', status: 'failed' });
    expect(addWalletBalance).not.toHaveBeenCalled();
    expect(rechargeRows()).toHaveLength(0);
    expect(getSession()?.last_error).toBeTruthy();
  });

  it('GraphQL 请求抛错或返回 errors：降级返回本地状态且记录告警', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    seedSession({ status: 'created' });
    mockGraphql(vi.fn().mockRejectedValue(new Error('network timeout')));

    const first = await getWaffoTopUpSessionStatus({ sessionId: 'sess-1', userId: 'user-1' });
    expect(first).toMatchObject({ sessionId: 'sess-1', status: 'open' });
    expect(warnSpy).toHaveBeenCalledOnce();

    mockGraphql(vi.fn().mockResolvedValue({ data: null, errors: [{ message: 'rate limited' }] }));
    const second = await getWaffoTopUpSessionStatus({ sessionId: 'sess-1', userId: 'user-1' });
    expect(second).toMatchObject({ sessionId: 'sess-1', status: 'open' });
    expect(warnSpy).toHaveBeenCalledTimes(2);
  });
});

describe('fulfillWaffoOrderCompleted', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    seedSession();
  });

  it('成功入账：加余额、写 waffo_pancake 流水、标记 credited、发邮件', async () => {
    const result = await fulfillWaffoOrderCompleted(createEvent());

    expect(result).toEqual({ outcome: 'credited', balanceAfter: 25 });
    expect(addWalletBalance).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'user-1', 20);
    expect(rechargeRows()).toMatchObject([
      {
        amount: 20,
        balance_after: 25,
        note: 'Waffo Pancake 自动充值',
        source: 'waffo_pancake',
        source_id: 'PAY_1',
        user_id: 'user-1',
      },
    ]);
    expect(getSession()).toMatchObject({
      balance_after: 25,
      last_error: null,
      payment_id: 'PAY_1',
      status: 'credited',
      waffo_order_id: 'ORD_1',
    });
    expect(sendRechargeEmailIfConfigured).toHaveBeenCalledWith('user@example.com', 20, 25);
  });

  it('重复投递同一事件：不重复入账', async () => {
    await fulfillWaffoOrderCompleted(createEvent());
    const second = await fulfillWaffoOrderCompleted(createEvent());

    expect(second).toEqual({ outcome: 'duplicate' });
    expect(addWalletBalance).toHaveBeenCalledOnce();
    expect(rechargeRows()).toHaveLength(1);
    expect(state.balance).toBe(25);
  });

  it('并发投递：只有一个入账，另一个得到 in_progress', async () => {
    const results = await Promise.all([
      fulfillWaffoOrderCompleted(createEvent()),
      fulfillWaffoOrderCompleted(createEvent()),
    ]);

    expect(results.map((result) => result.outcome).sort()).toEqual(['credited', 'in_progress']);
    expect(addWalletBalance).toHaveBeenCalledOnce();
    expect(rechargeRows()).toHaveLength(1);
  });

  it('另一个调用刚在处理（processing 未超时）：返回 in_progress，不入账', async () => {
    sqlite.raw.prepare(`UPDATE waffo_topup_sessions SET status = 'processing', updated_at = unixepoch()`).run();

    await expect(fulfillWaffoOrderCompleted(createEvent())).resolves.toEqual({ outcome: 'in_progress' });
    expect(addWalletBalance).not.toHaveBeenCalled();
  });

  it('processing 超时残留（worker 被硬终止）：可被重新 claim 并入账', async () => {
    sqlite.raw
      .prepare(`UPDATE waffo_topup_sessions SET status = 'processing', updated_at = unixepoch() - ?`)
      .run(TOP_UP_PROCESSING_STALE_SECONDS + 5);

    await expect(fulfillWaffoOrderCompleted(createEvent())).resolves.toMatchObject({ outcome: 'credited' });
    expect(addWalletBalance).toHaveBeenCalledOnce();
  });

  it('入账中途出错：会话标记 failed 并抛错（让 Waffo 重投），重投后成功且只入账一次', async () => {
    vi.mocked(addWalletBalance).mockRejectedValueOnce(new Error('钱包服务调用失败'));

    await expect(fulfillWaffoOrderCompleted(createEvent())).rejects.toThrow('钱包服务调用失败');
    expect(getSession()).toMatchObject({ last_error: '钱包服务调用失败', status: 'failed' });
    expect(rechargeRows()).toHaveLength(0);

    await expect(fulfillWaffoOrderCompleted(createEvent())).resolves.toMatchObject({ outcome: 'credited' });
    expect(rechargeRows()).toHaveLength(1);
    expect(state.balance).toBe(25);
  });

  it('流水里已有同一 paymentId：视为已入账，不再加余额', async () => {
    sqlite.raw
      .prepare(
        `INSERT INTO recharge_logs (id, user_id, amount, balance_after, source, source_id)
         VALUES ('log-1', 'user-1', 20, 25, 'waffo_pancake', 'PAY_1')`,
      )
      .run();

    await expect(fulfillWaffoOrderCompleted(createEvent())).resolves.toEqual({ outcome: 'duplicate' });
    expect(addWalletBalance).not.toHaveBeenCalled();
    expect(getSession()).toMatchObject({ balance_after: 25, status: 'credited' });
  });

  it('邮件发送失败不影响入账结果', async () => {
    vi.mocked(sendRechargeEmailIfConfigured).mockRejectedValue(new Error('smtp down'));

    await expect(fulfillWaffoOrderCompleted(createEvent())).resolves.toMatchObject({ outcome: 'credited' });
    expect(getSession()).toMatchObject({ status: 'credited' });
  });

  it('税另加（小计=档位）或含税（总额=档位）都接受，入账金额始终取自本地档位', async () => {
    const taxOnTop = createEvent({ listPrice: { subtotal: '20.00', taxAmount: '2.00', total: '22.00' } });
    await expect(fulfillWaffoOrderCompleted(taxOnTop)).resolves.toMatchObject({ outcome: 'credited' });
    expect(rechargeRows()[0]).toMatchObject({ amount: 20 });

    seedSession({ id: 'sess-2' });
    const taxInclusive = createEvent({
      listPrice: { subtotal: '18.35', taxAmount: '1.65', total: '20.00' },
      orderId: 'ORD_2',
      orderMerchantExternalId: 'sess-2',
      paymentId: 'PAY_2',
    });
    await expect(fulfillWaffoOrderCompleted(taxInclusive)).resolves.toMatchObject({ outcome: 'credited' });
    expect(rechargeRows()[1]).toMatchObject({ amount: 20, source_id: 'PAY_2' });
  });

  it('没有 orderMerchantExternalId 或找不到会话：忽略，不报错', async () => {
    await expect(
      fulfillWaffoOrderCompleted(createEvent({ orderMerchantExternalId: undefined })),
    ).resolves.toMatchObject({
      outcome: 'ignored',
    });
    await expect(
      fulfillWaffoOrderCompleted(createEvent({ orderMerchantExternalId: 'unknown' })),
    ).resolves.toMatchObject({
      outcome: 'ignored',
    });
    expect(addWalletBalance).not.toHaveBeenCalled();
  });

  it.each([
    ['买家身份与会话用户不一致', { merchantProvidedBuyerIdentity: 'user-2' }],
    ['缺少买家身份', { merchantProvidedBuyerIdentity: undefined }],
    ['币种不一致', { currency: 'EUR' }],
    ['缺少 paymentId', { paymentId: undefined }],
    ['支付状态不是 succeeded', { paymentStatus: 'failed' }],
    ['金额与档位不一致', { amount: '5.00', listPrice: { subtotal: '5.00', taxAmount: '0.00', total: '5.00' } }],
    ['缺少金额信息', { amount: undefined, listPrice: undefined }],
  ])('%s：拒绝入账并把会话标记为 failed', async (_name, overrides) => {
    const result = await fulfillWaffoOrderCompleted(createEvent(overrides));

    expect(result.outcome).toBe('rejected');
    expect(addWalletBalance).not.toHaveBeenCalled();
    expect(rechargeRows()).toHaveLength(0);
    expect(getSession()).toMatchObject({ status: 'failed' });
    expect(getSession()?.last_error).toBeTruthy();
  });
});
