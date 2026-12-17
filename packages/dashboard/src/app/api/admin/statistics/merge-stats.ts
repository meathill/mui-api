export type Granularity = 'hourly' | 'daily' | 'weekly' | 'monthly';

export interface StatsOverview {
  totalCost: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  requestCount: number;
}

export interface ModelStatRow {
  modelId: string | null;
  totalCost: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  requestCount: number;
}

export interface UserStatRow {
  userId: string | null;
  email: string | null;
  totalCost: number;
  requestCount: number;
}

export interface TimeSeriesPoint {
  periodStart: Date | string | null;
  totalCost: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  requestCount: number;
}

export interface StatisticsPayload {
  overview: StatsOverview;
  byModel: ModelStatRow[];
  byUser: UserStatRow[];
  timeSeries: TimeSeriesPoint[];
}

export function getPeriodBucketStart(date: Date, granularity: Granularity): Date {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const day = date.getUTCDate();

  if (granularity === 'hourly') {
    return new Date(Date.UTC(year, month, day, date.getUTCHours()));
  }
  if (granularity === 'daily') {
    return new Date(Date.UTC(year, month, day));
  }
  if (granularity === 'weekly') {
    const dayOfWeek = date.getUTCDay();
    const daysToMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
    return new Date(Date.UTC(year, month, day - daysToMonday));
  }
  return new Date(Date.UTC(year, month, 1));
}

function normalizePeriodKey(periodStart: Date | string | null): {
  key: string;
  value: Date | string | null;
  timestamp: number;
} {
  if (periodStart instanceof Date) {
    return {
      key: periodStart.toISOString(),
      value: periodStart,
      timestamp: periodStart.getTime(),
    };
  }
  if (typeof periodStart === 'string') {
    const isoText = /^\d{4}-\d{2}-\d{2}$/.test(periodStart) ? `${periodStart}T00:00:00.000Z` : periodStart;
    const parsed = new Date(isoText);
    if (!Number.isNaN(parsed.getTime())) {
      return {
        key: parsed.toISOString(),
        value: parsed,
        timestamp: parsed.getTime(),
      };
    }
    return { key: periodStart, value: periodStart, timestamp: 0 };
  }
  return { key: '__null__', value: null, timestamp: 0 };
}

export function mergeStatistics(base: StatisticsPayload, tail: StatisticsPayload): StatisticsPayload {
  const overview: StatsOverview = {
    totalCost: base.overview.totalCost + tail.overview.totalCost,
    totalInputTokens: base.overview.totalInputTokens + tail.overview.totalInputTokens,
    totalOutputTokens: base.overview.totalOutputTokens + tail.overview.totalOutputTokens,
    requestCount: base.overview.requestCount + tail.overview.requestCount,
  };

  const modelMap = new Map<string, ModelStatRow>();
  for (const row of [...base.byModel, ...tail.byModel]) {
    const key = row.modelId ?? '__null__';
    const existing = modelMap.get(key);
    if (existing) {
      existing.totalCost += row.totalCost;
      existing.totalInputTokens += row.totalInputTokens;
      existing.totalOutputTokens += row.totalOutputTokens;
      existing.requestCount += row.requestCount;
    } else {
      modelMap.set(key, { ...row });
    }
  }
  const byModel = Array.from(modelMap.values()).sort((a, b) => b.totalCost - a.totalCost);

  const userMap = new Map<string, UserStatRow>();
  for (const row of [...base.byUser, ...tail.byUser]) {
    const key = row.userId ?? '__null__';
    const existing = userMap.get(key);
    if (existing) {
      existing.email = existing.email ?? row.email;
      existing.totalCost += row.totalCost;
      existing.requestCount += row.requestCount;
    } else {
      userMap.set(key, { ...row });
    }
  }
  const byUser = Array.from(userMap.values())
    .sort((a, b) => b.totalCost - a.totalCost)
    .slice(0, 20);

  const tsMap = new Map<string, { timestamp: number; point: TimeSeriesPoint }>();
  for (const point of [...base.timeSeries, ...tail.timeSeries]) {
    const normalized = normalizePeriodKey(point.periodStart);
    const existing = tsMap.get(normalized.key);
    if (existing) {
      existing.point.totalCost += point.totalCost;
      existing.point.totalInputTokens += point.totalInputTokens;
      existing.point.totalOutputTokens += point.totalOutputTokens;
      existing.point.requestCount += point.requestCount;
    } else {
      tsMap.set(normalized.key, {
        timestamp: normalized.timestamp,
        point: {
          periodStart: normalized.value,
          totalCost: point.totalCost,
          totalInputTokens: point.totalInputTokens,
          totalOutputTokens: point.totalOutputTokens,
          requestCount: point.requestCount,
        },
      });
    }
  }
  const timeSeries = Array.from(tsMap.values())
    .sort((a, b) => a.timestamp - b.timestamp)
    .map((entry) => entry.point);

  return { overview, byModel, byUser, timeSeries };
}
