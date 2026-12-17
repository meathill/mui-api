import { resolve } from 'node:path';
import { drizzle } from 'drizzle-orm/d1';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as appSchema from '@/db/app-schema';
import * as authSchema from '@/db/schema';
import { requireAdmin } from '@/lib/admin';
import { getDb } from '@/lib/db';
import { createSqliteD1, type SqliteD1 } from '@/test/sqlite-d1';
import { GET } from './route';

vi.mock('next/server', () => ({
  connection: vi.fn().mockResolvedValue(undefined),
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => Response.json(body, { status: init?.status ?? 200 }),
  },
}));

vi.mock('@/lib/admin', () => ({
  requireAdmin: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  getDb: vi.fn(),
}));

function migration(name: string): string {
  return resolve(process.cwd(), '../shared-db/drizzle', name);
}

async function callGet(params: Record<string, string>): Promise<Response> {
  const response = await GET(makeRequest(params) as never);
  if (!response) {
    throw new Error('GET /api/admin/statistics 未返回 Response');
  }
  return response;
}

function makeRequest(params: Record<string, string>): Request {
  const qs = new URLSearchParams(params).toString();
  return new Request(`https://muirouter.com/api/admin/statistics?${qs}`);
}

const schema = { ...authSchema, ...appSchema };

let sqlite: SqliteD1;

function seedUser(id: string, email: string): void {
  const ts = Math.floor(Date.UTC(2026, 11, 1, 0, 0, 0) / 1000);
  sqlite.raw
    .prepare('INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)')
    .run(id, id, email, ts, ts);
}

function seedUsageStat(row: {
  id: string;
  granularity: string;
  periodStartIso: string;
  periodEndIso: string;
  userId?: string | null;
  modelId?: string | null;
  cost: number;
  inputTokens: number;
  outputTokens: number;
  requestCount: number;
}): void {
  const start = Math.floor(new Date(row.periodStartIso).getTime() / 1000);
  const end = Math.floor(new Date(row.periodEndIso).getTime() / 1000);
  sqlite.raw
    .prepare(
      `INSERT INTO usage_stats
      (id, granularity, period_start, period_end, user_id, model_id, total_cost, total_input_tokens, total_output_tokens, request_count)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      row.id,
      row.granularity,
      start,
      end,
      row.userId ?? null,
      row.modelId ?? null,
      row.cost,
      row.inputTokens,
      row.outputTokens,
      row.requestCount,
    );
}

function seedUsageLog(row: {
  id: string;
  userId: string;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  cost: number;
  createdAtIso: string;
}): void {
  const ts = Math.floor(new Date(row.createdAtIso).getTime() / 1000);
  sqlite.raw
    .prepare(
      `INSERT INTO usage_logs
      (id, user_id, api_key_id, model_id, input_tokens, output_tokens, cost, created_at)
      VALUES (?, ?, 'key-1', ?, ?, ?, ?, ?)`,
    )
    .run(row.id, row.userId, row.modelId, row.inputTokens, row.outputTokens, row.cost, ts);
}

interface StatisticsBody {
  success: boolean;
  source: 'aggregated' | 'realtime';
  overview: {
    totalCost: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    requestCount: number;
  };
  byModel: Array<{
    modelId: string | null;
    totalCost: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    requestCount: number;
  }>;
  byUser: Array<{
    userId: string | null;
    email: string | null;
    totalCost: number;
    requestCount: number;
  }>;
  timeSeries: Array<{
    periodStart: string;
    totalCost: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    requestCount: number;
  }>;
}

describe('GET /api/admin/statistics', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-17T04:00:00.000Z'));

    sqlite = createSqliteD1([
      migration('0000_zippy_sentinel.sql'),
      migration('0004_add_usage_stats.sql'),
      migration('0006_add_better_auth_tables.sql'),
      migration('0012_add_tiered_pricing.sql'),
    ]);

    vi.mocked(requireAdmin).mockResolvedValue({ user: { id: 'admin-1', email: 'admin@example.com' } } as never);
    vi.mocked(getDb).mockResolvedValue(drizzle(sqlite.d1, { schema }) as never);

    seedUser('user-a', 'a@example.com');
    seedUser('user-b', 'b@example.com');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('单用户按天查询：合并历史 daily 聚合与今日 usage_logs，不重复计算昨日', async () => {
    // 12-16 既有 usage_stats daily 聚合，也有原始 usage_logs；12-17 仅有 usage_logs
    seedUsageStat({
      id: 'stat-1216-user',
      granularity: 'daily',
      periodStartIso: '2026-12-16T00:00:00.000Z',
      periodEndIso: '2026-12-17T00:00:00.000Z',
      userId: 'user-a',
      modelId: null,
      cost: 1.6747,
      inputTokens: 345172,
      outputTokens: 9217,
      requestCount: 26,
    });
    seedUsageLog({
      id: 'log-1216',
      userId: 'user-a',
      modelId: 'grok-4.7',
      inputTokens: 345172,
      outputTokens: 9217,
      cost: 1.6747,
      createdAtIso: '2026-12-16T09:00:00.000Z',
    });
    seedUsageLog({
      id: 'log-1217-1',
      userId: 'user-a',
      modelId: 'grok-4.7',
      inputTokens: 2051068,
      outputTokens: 72524,
      cost: 8.4161,
      createdAtIso: '2026-12-17T01:30:00.000Z',
    });

    const response = await callGet({
      startDate: '2026-12-11',
      endDate: '2026-12-17',
      granularity: 'daily',
      userId: 'user-a',
    });
    const body = (await response.json()) as StatisticsBody;

    expect(response.status).toBe(200);
    expect(body.source).toBe('aggregated');
    expect(body.overview.requestCount).toBe(27);
    expect(body.overview.totalCost).toBeCloseTo(1.6747 + 8.4161, 4);
    expect(body.overview.totalInputTokens).toBe(345172 + 2051068);
    expect(body.overview.totalOutputTokens).toBe(9217 + 72524);
    expect(body.timeSeries).toHaveLength(2);
    expect(body.timeSeries[0].periodStart.slice(0, 10)).toBe('2026-12-16');
    expect(body.timeSeries[0].totalCost).toBeCloseTo(1.6747, 4);
    expect(body.timeSeries[1].periodStart.slice(0, 10)).toBe('2026-12-17');
    expect(body.timeSeries[1].totalCost).toBeCloseTo(8.4161, 4);
    expect(body.byModel).toHaveLength(1);
    expect(body.byModel[0].modelId).toBe('grok-4.7');
    expect(body.byModel[0].totalCost).toBeCloseTo(8.4161, 4);
  });

  it('纯历史区间：endDate 未超出已聚合水位线时仅返回 usage_stats', async () => {
    seedUsageStat({
      id: 'stat-1216-user',
      granularity: 'daily',
      periodStartIso: '2026-12-16T00:00:00.000Z',
      periodEndIso: '2026-12-17T00:00:00.000Z',
      userId: 'user-a',
      modelId: null,
      cost: 1.6747,
      inputTokens: 345172,
      outputTokens: 9217,
      requestCount: 26,
    });
    seedUsageLog({
      id: 'log-1217',
      userId: 'user-a',
      modelId: 'grok-4.7',
      inputTokens: 1000,
      outputTokens: 200,
      cost: 8.4161,
      createdAtIso: '2026-12-17T01:30:00.000Z',
    });

    const response = await callGet({
      startDate: '2026-12-11',
      endDate: '2026-12-16',
      granularity: 'daily',
      userId: 'user-a',
    });
    const body = (await response.json()) as StatisticsBody;

    expect(body.source).toBe('aggregated');
    expect(body.overview.requestCount).toBe(26);
    expect(body.overview.totalCost).toBeCloseTo(1.6747, 4);
    expect(body.timeSeries).toHaveLength(1);
    expect(body.timeSeries[0].periodStart.slice(0, 10)).toBe('2026-12-16');
  });

  it('全局按天统计：合并 overview、byModel、byUser 与 timeSeries 并按费用降序排列', async () => {
    seedUsageStat({
      id: 'stat-1216-global',
      granularity: 'daily',
      periodStartIso: '2026-12-16T00:00:00.000Z',
      periodEndIso: '2026-12-17T00:00:00.000Z',
      userId: null,
      modelId: null,
      cost: 3,
      inputTokens: 1000,
      outputTokens: 200,
      requestCount: 2,
    });
    seedUsageStat({
      id: 'stat-1216-model-grok',
      granularity: 'daily',
      periodStartIso: '2026-12-16T00:00:00.000Z',
      periodEndIso: '2026-12-17T00:00:00.000Z',
      userId: null,
      modelId: 'grok-4.7',
      cost: 2,
      inputTokens: 700,
      outputTokens: 100,
      requestCount: 1,
    });
    seedUsageStat({
      id: 'stat-1216-model-gpt',
      granularity: 'daily',
      periodStartIso: '2026-12-16T00:00:00.000Z',
      periodEndIso: '2026-12-17T00:00:00.000Z',
      userId: null,
      modelId: 'gpt-6.2',
      cost: 1,
      inputTokens: 300,
      outputTokens: 100,
      requestCount: 1,
    });
    seedUsageStat({
      id: 'stat-1216-user-a',
      granularity: 'daily',
      periodStartIso: '2026-12-16T00:00:00.000Z',
      periodEndIso: '2026-12-17T00:00:00.000Z',
      userId: 'user-a',
      modelId: null,
      cost: 2,
      inputTokens: 700,
      outputTokens: 100,
      requestCount: 1,
    });
    seedUsageStat({
      id: 'stat-1216-user-b',
      granularity: 'daily',
      periodStartIso: '2026-12-16T00:00:00.000Z',
      periodEndIso: '2026-12-17T00:00:00.000Z',
      userId: 'user-b',
      modelId: null,
      cost: 1,
      inputTokens: 300,
      outputTokens: 100,
      requestCount: 1,
    });

    // 今日新日志：user-b 花费更高，反超排名
    seedUsageLog({
      id: 'log-today-b',
      userId: 'user-b',
      modelId: 'gpt-6.2',
      inputTokens: 500,
      outputTokens: 300,
      cost: 5,
      createdAtIso: '2026-12-17T01:00:00.000Z',
    });
    seedUsageLog({
      id: 'log-today-a',
      userId: 'user-a',
      modelId: 'grok-4.7',
      inputTokens: 200,
      outputTokens: 50,
      cost: 1,
      createdAtIso: '2026-12-17T02:00:00.000Z',
    });

    const response = await callGet({
      startDate: '2026-12-11',
      endDate: '2026-12-17',
    });
    const body = (await response.json()) as StatisticsBody;

    expect(body.source).toBe('aggregated');
    expect(body.overview).toEqual({
      totalCost: 9,
      totalInputTokens: 1700,
      totalOutputTokens: 550,
      requestCount: 4,
    });
    expect(body.byModel.map((m) => [m.modelId, m.totalCost])).toEqual([
      ['gpt-6.2', 6],
      ['grok-4.7', 3],
    ]);
    expect(body.byUser.map((u) => [u.userId, u.email, u.totalCost, u.requestCount])).toEqual([
      ['user-b', 'b@example.com', 6, 2],
      ['user-a', 'a@example.com', 3, 2],
    ]);
    expect(body.timeSeries).toHaveLength(2);
    expect(body.timeSeries[0].totalCost).toBe(3);
    expect(body.timeSeries[1].totalCost).toBe(6);
  });

  it('无历史聚合数据时回退到 realtime 查询', async () => {
    seedUsageLog({
      id: 'log-realtime-1',
      userId: 'user-a',
      modelId: 'grok-4.7',
      inputTokens: 500,
      outputTokens: 100,
      cost: 0.25,
      createdAtIso: '2026-12-17T01:10:00.000Z',
    });

    const response = await callGet({
      startDate: '2026-12-17',
      endDate: '2026-12-17',
      granularity: 'daily',
      userId: 'user-a',
    });
    const body = (await response.json()) as StatisticsBody;

    expect(body.source).toBe('realtime');
    expect(body.overview).toEqual({
      totalCost: 0.25,
      totalInputTokens: 500,
      totalOutputTokens: 100,
      requestCount: 1,
    });
    expect(body.timeSeries).toHaveLength(1);
    expect(body.timeSeries[0].periodStart.slice(0, 10)).toBe('2026-12-17');
  });

  it('hourly 粒度：合并已聚合小时桶与当前未闭合小时日志', async () => {
    seedUsageStat({
      id: 'stat-h0',
      granularity: 'hourly',
      periodStartIso: '2026-12-17T00:00:00.000Z',
      periodEndIso: '2026-12-17T01:00:00.000Z',
      userId: 'user-a',
      modelId: null,
      cost: 0.1,
      inputTokens: 100,
      outputTokens: 10,
      requestCount: 1,
    });
    seedUsageStat({
      id: 'stat-h1',
      granularity: 'hourly',
      periodStartIso: '2026-12-17T01:00:00.000Z',
      periodEndIso: '2026-12-17T02:00:00.000Z',
      userId: 'user-a',
      modelId: null,
      cost: 0.2,
      inputTokens: 200,
      outputTokens: 20,
      requestCount: 2,
    });
    seedUsageLog({
      id: 'log-h2',
      userId: 'user-a',
      modelId: 'grok-4.7',
      inputTokens: 300,
      outputTokens: 30,
      cost: 0.3,
      createdAtIso: '2026-12-17T02:15:00.000Z',
    });

    const response = await callGet({
      startDate: '2026-12-17',
      endDate: '2026-12-17',
      granularity: 'hourly',
      userId: 'user-a',
    });
    const body = (await response.json()) as StatisticsBody;

    expect(body.source).toBe('aggregated');
    expect(body.overview.requestCount).toBe(4);
    expect(body.overview.totalCost).toBeCloseTo(0.6, 5);
    expect(body.timeSeries.map((p) => p.periodStart)).toEqual([
      '2026-12-17T00:00:00.000Z',
      '2026-12-17T01:00:00.000Z',
      '2026-12-17T02:00:00.000Z',
    ]);
  });
});
