import { getCloudflareContext } from '@opennextjs/cloudflare';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

vi.mock('@opennextjs/cloudflare', () => ({ getCloudflareContext: vi.fn() }));
vi.mock('next/server', () => ({
  connection: vi.fn().mockResolvedValue(undefined),
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => Response.json(body, { status: init?.status ?? 200 }),
  },
}));
vi.mock('@/lib/request-timing', () => ({
  withTiming: (_name: string, handler: () => Promise<Response>) => handler(),
}));
vi.mock('@/lib/session', () => ({
  getSession: vi.fn().mockResolvedValue({ user: { id: 'user-1', email: 'user@example.com', name: 'User' } }),
}));
vi.mock('@/lib/kv', () => ({
  getFreeQuotaStatus: vi.fn().mockReturnValue(undefined),
  getGlobalConfig: vi.fn().mockResolvedValue(null),
  getKV: vi.fn().mockResolvedValue({}),
  getUserData: vi.fn().mockResolvedValue({ data: { balance: 5, concurrency: 0 }, metadata: null }),
}));

const waffoEnv = {
  WAFFO_ENV: 'test',
  WAFFO_MERCHANT_ID: 'MER_test',
  WAFFO_PRIVATE_KEY: 'pem',
  WAFFO_PRODUCT_IDS: JSON.stringify({ 10: 'PROD_10', 20: 'PROD_20', 50: 'PROD_50' }),
  WAFFO_STORE_ID: 'STO_test',
};

async function readBody(response: Response) {
  return (await response.json()) as { user: { balance: number; topUpProviders: string[] } };
}

describe('GET /api/user', () => {
  beforeEach(() => {
    vi.mocked(getCloudflareContext).mockReset();
  });

  it('Waffo 配置齐全时返回 stripe + waffo', async () => {
    vi.mocked(getCloudflareContext).mockResolvedValue({ env: waffoEnv } as never);

    const body = await readBody(await GET());

    expect(body.user.topUpProviders).toEqual(['stripe', 'waffo']);
    expect(body.user.balance).toBe(5);
  });

  it('Waffo 配置不全时只返回 stripe', async () => {
    vi.mocked(getCloudflareContext).mockResolvedValue({ env: { ...waffoEnv, WAFFO_PRODUCT_IDS: '' } } as never);

    const body = await readBody(await GET());

    expect(body.user.topUpProviders).toEqual(['stripe']);
  });

  it('响应里不包含任何 Waffo 密钥或配置值', async () => {
    vi.mocked(getCloudflareContext).mockResolvedValue({ env: waffoEnv } as never);

    const text = JSON.stringify(await (await GET()).json());

    expect(text).not.toContain('MER_test');
    expect(text).not.toContain('pem');
    expect(text).not.toContain('STO_test');
  });
});
