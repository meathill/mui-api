import { and, desc, eq, gte, isNull, lte, sql } from 'drizzle-orm';
import { connection, type NextRequest, NextResponse } from 'next/server';
import { usageLogs, usageStats } from '@/db/app-schema';
import { user } from '@/db/schema';
import { requireAdmin } from '@/lib/admin';
import { getDb } from '@/lib/db';
import {
  type Granularity,
  getPeriodBucketStart,
  mergeStatistics,
  type StatisticsPayload,
  type TimeSeriesPoint,
  type UserStatRow,
} from './merge-stats';

function autoGranularity(startDate: Date, endDate: Date): Granularity {
  const diffMs = endDate.getTime() - startDate.getTime();
  const diffDays = diffMs / (1000 * 60 * 60 * 24);
  if (diffDays <= 2) return 'hourly';
  if (diffDays <= 31) return 'daily';
  if (diffDays <= 90) return 'weekly';
  return 'monthly';
}

export async function GET(request: NextRequest) {
  await connection();

  try {
    const result = await requireAdmin();
    if ('error' in result) return result.error;

    const searchParams = new URL(request.url).searchParams;
    const startDateStr = searchParams.get('startDate');
    const endDateStr = searchParams.get('endDate');
    const granularityParam = searchParams.get('granularity') as Granularity | null;
    const userId = searchParams.get('userId');

    if (!startDateStr || !endDateStr) {
      return NextResponse.json({ error: '必须提供 startDate 和 endDate' }, { status: 400 });
    }

    const startDate = new Date(`${startDateStr}T00:00:00.000Z`);
    const endDate = new Date(`${endDateStr}T23:59:59.999Z`);
    const granularity = granularityParam || autoGranularity(startDate, endDate);

    const db = await getDb();

    // 尝试从 usage_stats 获取数据：按实际查询维度判定，避免全局有数据但该用户无数据时误走聚合
    const statsCountWhere = [
      eq(usageStats.granularity, granularity),
      gte(usageStats.periodStart, startDate),
      lte(usageStats.periodStart, endDate),
      isNull(usageStats.modelId),
    ];
    if (userId) {
      statsCountWhere.push(eq(usageStats.userId, userId));
    } else {
      statsCountWhere.push(isNull(usageStats.userId));
    }
    const statsCount = await db
      .select({ cnt: sql<number>`count(*)` })
      .from(usageStats)
      .where(and(...statsCountWhere))
      .get();

    const hasAggregatedData = (statsCount?.cnt ?? 0) > 0;

    if (hasAggregatedData) {
      const { maxPeriodEnd, ...aggregated } = await queryFromStats(db, granularity, startDate, endDate, userId);

      // usage_stats 仅覆盖已闭合的周期 [periodStart, periodEnd)；若查询区间延伸到最新聚合水位线之后，
      // 从 usage_logs 实时补查 [tailStart, endDate] 并合并，解决当天/当小时/本周统计滞后问题
      let payload = aggregated;
      if (maxPeriodEnd && maxPeriodEnd.getTime() <= endDate.getTime() && maxPeriodEnd.getTime() <= Date.now()) {
        const tailStart = maxPeriodEnd.getTime() > startDate.getTime() ? maxPeriodEnd : startDate;
        const tail = await queryFromLogs(db, tailStart, endDate, userId, granularity);
        if (tail.overview.requestCount > 0) {
          payload = mergeStatistics(aggregated, tail);
        }
      }

      return NextResponse.json({
        success: true,
        ...payload,
        source: 'aggregated',
      });
    }

    // 回退到实时查询
    return NextResponse.json({
      success: true,
      ...(await queryFromLogs(db, startDate, endDate, userId, granularity)),
      source: 'realtime',
    });
  } catch (error) {
    console.error('GET /api/admin/statistics 错误:', error);
    return NextResponse.json({ error: '服务器内部错误' }, { status: 500 });
  }
}

async function queryFromStats(
  db: Awaited<ReturnType<typeof getDb>>,
  granularity: Granularity,
  startDate: Date,
  endDate: Date,
  userId: string | null,
): Promise<StatisticsPayload & { maxPeriodEnd: Date | null }> {
  const overviewConditions = [
    eq(usageStats.granularity, granularity),
    gte(usageStats.periodStart, startDate),
    lte(usageStats.periodStart, endDate),
    isNull(usageStats.modelId),
  ];
  if (userId) {
    overviewConditions.push(eq(usageStats.userId, userId));
  } else {
    overviewConditions.push(isNull(usageStats.userId));
  }

  const overviewRow = await db
    .select({
      totalCost: sql<number>`coalesce(sum(${usageStats.totalCost}), 0)`,
      totalInputTokens: sql<number>`coalesce(sum(${usageStats.totalInputTokens}), 0)`,
      totalOutputTokens: sql<number>`coalesce(sum(${usageStats.totalOutputTokens}), 0)`,
      requestCount: sql<number>`coalesce(sum(${usageStats.requestCount}), 0)`,
    })
    .from(usageStats)
    .where(and(...overviewConditions))
    .get();

  const modelConditions = [
    eq(usageStats.granularity, granularity),
    gte(usageStats.periodStart, startDate),
    lte(usageStats.periodStart, endDate),
    sql`${usageStats.modelId} IS NOT NULL`,
  ];
  if (userId) {
    modelConditions.push(eq(usageStats.userId, userId));
  } else {
    modelConditions.push(isNull(usageStats.userId));
  }
  const byModel = await db
    .select({
      modelId: usageStats.modelId,
      totalCost: sql<number>`coalesce(sum(${usageStats.totalCost}), 0)`,
      totalInputTokens: sql<number>`coalesce(sum(${usageStats.totalInputTokens}), 0)`,
      totalOutputTokens: sql<number>`coalesce(sum(${usageStats.totalOutputTokens}), 0)`,
      requestCount: sql<number>`coalesce(sum(${usageStats.requestCount}), 0)`,
    })
    .from(usageStats)
    .where(and(...modelConditions))
    .groupBy(usageStats.modelId)
    .orderBy(desc(sql`sum(${usageStats.totalCost})`));

  let byUser: UserStatRow[] = [];
  if (!userId) {
    const userConditions = [
      eq(usageStats.granularity, granularity),
      gte(usageStats.periodStart, startDate),
      lte(usageStats.periodStart, endDate),
      sql`${usageStats.userId} IS NOT NULL`,
      isNull(usageStats.modelId),
    ];
    byUser = await db
      .select({
        userId: usageStats.userId,
        email: user.email,
        totalCost: sql<number>`coalesce(sum(${usageStats.totalCost}), 0)`,
        requestCount: sql<number>`coalesce(sum(${usageStats.requestCount}), 0)`,
      })
      .from(usageStats)
      .leftJoin(user, eq(usageStats.userId, user.id))
      .where(and(...userConditions))
      .groupBy(usageStats.userId)
      .orderBy(desc(sql`sum(${usageStats.totalCost})`))
      .limit(20);
  }

  const tsRows = await db
    .select({
      periodStart: usageStats.periodStart,
      periodEnd: usageStats.periodEnd,
      totalCost: sql<number>`coalesce(${usageStats.totalCost}, 0)`,
      totalInputTokens: sql<number>`coalesce(${usageStats.totalInputTokens}, 0)`,
      totalOutputTokens: sql<number>`coalesce(${usageStats.totalOutputTokens}, 0)`,
      requestCount: sql<number>`coalesce(${usageStats.requestCount}, 0)`,
    })
    .from(usageStats)
    .where(and(...overviewConditions))
    .orderBy(usageStats.periodStart);

  let maxPeriodEnd: Date | null = null;
  const timeSeries: TimeSeriesPoint[] = tsRows.map(({ periodEnd, ...rest }) => {
    if (periodEnd && (!maxPeriodEnd || periodEnd.getTime() > maxPeriodEnd.getTime())) {
      maxPeriodEnd = periodEnd;
    }
    return rest;
  });

  return {
    overview: {
      totalCost: overviewRow?.totalCost ?? 0,
      totalInputTokens: overviewRow?.totalInputTokens ?? 0,
      totalOutputTokens: overviewRow?.totalOutputTokens ?? 0,
      requestCount: overviewRow?.requestCount ?? 0,
    },
    byModel,
    byUser,
    timeSeries,
    maxPeriodEnd,
  };
}

async function queryFromLogs(
  db: Awaited<ReturnType<typeof getDb>>,
  startDate: Date,
  endDate: Date,
  userId: string | null,
  granularity: Granularity,
): Promise<StatisticsPayload> {
  const baseConditions = [gte(usageLogs.createdAt, startDate), lte(usageLogs.createdAt, endDate)];
  if (userId) baseConditions.push(eq(usageLogs.userId, userId));

  const overviewRow = await db
    .select({
      totalCost: sql<number>`coalesce(sum(${usageLogs.cost}), 0)`,
      totalInputTokens: sql<number>`coalesce(sum(${usageLogs.inputTokens}), 0)`,
      totalOutputTokens: sql<number>`coalesce(sum(${usageLogs.outputTokens}), 0)`,
      requestCount: sql<number>`count(*)`,
    })
    .from(usageLogs)
    .where(and(...baseConditions))
    .get();

  const byModel = await db
    .select({
      modelId: usageLogs.modelId,
      totalCost: sql<number>`coalesce(sum(${usageLogs.cost}), 0)`,
      totalInputTokens: sql<number>`coalesce(sum(${usageLogs.inputTokens}), 0)`,
      totalOutputTokens: sql<number>`coalesce(sum(${usageLogs.outputTokens}), 0)`,
      requestCount: sql<number>`count(*)`,
    })
    .from(usageLogs)
    .where(and(...baseConditions))
    .groupBy(usageLogs.modelId)
    .orderBy(desc(sql`sum(${usageLogs.cost})`));

  let byUser: UserStatRow[] = [];
  if (!userId) {
    byUser = await db
      .select({
        userId: usageLogs.userId,
        email: user.email,
        totalCost: sql<number>`coalesce(sum(${usageLogs.cost}), 0)`,
        requestCount: sql<number>`count(*)`,
      })
      .from(usageLogs)
      .leftJoin(user, eq(usageLogs.userId, user.id))
      .where(and(...baseConditions))
      .groupBy(usageLogs.userId)
      .orderBy(desc(sql`sum(${usageLogs.cost})`))
      .limit(20);
  }

  const timeSeries = await queryLogTimeSeries(db, baseConditions, granularity);

  return {
    overview: {
      totalCost: overviewRow?.totalCost ?? 0,
      totalInputTokens: overviewRow?.totalInputTokens ?? 0,
      totalOutputTokens: overviewRow?.totalOutputTokens ?? 0,
      requestCount: overviewRow?.requestCount ?? 0,
    },
    byModel,
    byUser,
    timeSeries,
  };
}

async function queryLogTimeSeries(
  db: Awaited<ReturnType<typeof getDb>>,
  baseConditions: Array<ReturnType<typeof gte> | ReturnType<typeof lte> | ReturnType<typeof eq>>,
  granularity: Granularity,
): Promise<TimeSeriesPoint[]> {
  let groupExpr = sql<string>`strftime('%Y-%m-%dT00:00:00.000Z', ${usageLogs.createdAt}, 'unixepoch')`;
  if (granularity === 'hourly') {
    groupExpr = sql<string>`strftime('%Y-%m-%dT%H:00:00.000Z', ${usageLogs.createdAt}, 'unixepoch')`;
  } else if (granularity === 'monthly') {
    groupExpr = sql<string>`strftime('%Y-%m-01T00:00:00.000Z', ${usageLogs.createdAt}, 'unixepoch')`;
  }

  const rows = await db
    .select({
      periodKey: groupExpr,
      totalCost: sql<number>`coalesce(sum(${usageLogs.cost}), 0)`,
      totalInputTokens: sql<number>`coalesce(sum(${usageLogs.inputTokens}), 0)`,
      totalOutputTokens: sql<number>`coalesce(sum(${usageLogs.outputTokens}), 0)`,
      requestCount: sql<number>`count(*)`,
    })
    .from(usageLogs)
    .where(and(...baseConditions))
    .groupBy(groupExpr)
    .orderBy(groupExpr);

  if (granularity !== 'weekly') {
    return rows.map(({ periodKey, ...rest }) => ({
      periodStart: new Date(periodKey),
      ...rest,
    }));
  }

  const weeklyMap = new Map<string, { date: Date; point: TimeSeriesPoint }>();
  for (const row of rows) {
    const bucketDate = getPeriodBucketStart(new Date(row.periodKey), 'weekly');
    const key = bucketDate.toISOString();
    const existing = weeklyMap.get(key);
    if (existing) {
      existing.point.totalCost += row.totalCost;
      existing.point.totalInputTokens += row.totalInputTokens;
      existing.point.totalOutputTokens += row.totalOutputTokens;
      existing.point.requestCount += row.requestCount;
    } else {
      weeklyMap.set(key, {
        date: bucketDate,
        point: {
          periodStart: bucketDate,
          totalCost: row.totalCost,
          totalInputTokens: row.totalInputTokens,
          totalOutputTokens: row.totalOutputTokens,
          requestCount: row.requestCount,
        },
      });
    }
  }

  return Array.from(weeklyMap.values())
    .sort((a, b) => a.date.getTime() - b.date.getTime())
    .map((entry) => entry.point);
}
