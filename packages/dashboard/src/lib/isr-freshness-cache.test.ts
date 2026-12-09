import { describe, expect, it, vi } from 'vitest';
import { applyStoredRevalidate, withStoredRevalidate } from './isr-freshness-cache';

type Entry = {
  lastModified?: number;
  value?: Record<string, unknown> & {
    meta?: { headers?: Record<string, unknown> } & Record<string, unknown>;
  };
};

const NOW = 1_800_000_000_000;

function makeEntry(overrides: Entry = {}): Entry {
  return {
    lastModified: NOW - 60_000,
    value: { revalidate: 86_400, meta: { headers: {} } },
    ...overrides,
  };
}

describe('applyStoredRevalidate', () => {
  it('新鲜条目：lastModified 报成 now，并写入剩余 TTL', () => {
    const entry = makeEntry();
    const result = applyStoredRevalidate(entry as never, NOW) as Entry;

    expect(result.lastModified).toBe(NOW);
    expect(result.value?.meta?.headers?.['cache-control']).toBe('s-maxage=86340, stale-while-revalidate=2592000');
  });

  it('真过期条目：原样返回，交给 Next SWR', () => {
    const entry = makeEntry({ lastModified: NOW - 86_401_000 });
    const result = applyStoredRevalidate(entry as never, NOW) as Entry;

    expect(result).toBe(entry);
  });

  it('缺少 revalidate（构建期预渲染条目）：原样返回', () => {
    const entry = makeEntry({ value: { meta: { headers: {} } } });
    expect(applyStoredRevalidate(entry as never, NOW)).toBe(entry);
  });

  it('revalidate 为 false：原样返回', () => {
    const entry = makeEntry({ value: { revalidate: false } });
    expect(applyStoredRevalidate(entry as never, NOW)).toBe(entry);
  });

  it('revalidate 非正数：原样返回', () => {
    const entry = makeEntry({ value: { revalidate: 0 } });
    expect(applyStoredRevalidate(entry as never, NOW)).toBe(entry);
  });

  it('缺少 lastModified：原样返回', () => {
    const entry = makeEntry({ lastModified: undefined });
    expect(applyStoredRevalidate(entry as never, NOW)).toBe(entry);
  });

  it('已有 Cache-Control 时不覆盖业务设置', () => {
    const entry = makeEntry({
      value: { revalidate: 86_400, meta: { headers: { 'Cache-Control': 'private, no-store' } } },
    });
    const result = applyStoredRevalidate(entry as never, NOW) as Entry;

    expect(result.lastModified).toBe(NOW);
    expect(result.value?.meta?.headers?.['Cache-Control']).toBe('private, no-store');
    expect(result.value?.meta?.headers?.['cache-control']).toBeUndefined();
  });

  it('保留既有 meta 与其它头', () => {
    const entry = makeEntry({
      value: { revalidate: 3600, meta: { headers: { 'x-custom': '1' }, other: 'kept' } },
    });
    const result = applyStoredRevalidate(entry as never, NOW) as Entry;

    expect(result.value?.meta?.headers?.['x-custom']).toBe('1');
    expect((result.value?.meta as Record<string, unknown>).other).toBe('kept');
  });

  it('不修改原始条目（只改读出的副本）', () => {
    const entry = makeEntry();
    applyStoredRevalidate(entry as never, NOW);

    expect(entry.lastModified).toBe(NOW - 60_000);
    expect(entry.value?.meta?.headers).toEqual({});
  });

  it('剩余 TTL 至少为 1 秒', () => {
    const entry = makeEntry({ lastModified: NOW - 86_399_500 });
    const result = applyStoredRevalidate(entry as never, NOW) as Entry;

    expect(result.value?.meta?.headers?.['cache-control']).toContain('s-maxage=1,');
  });
});

describe('withStoredRevalidate', () => {
  function makeStore(entry: Entry | null) {
    return {
      name: 'test-store',
      get: vi.fn(async () => entry as never),
      set: vi.fn(async () => {}),
      delete: vi.fn(async () => {}),
    };
  }

  it('透传 name，并在页面缓存读取时应用修正', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    try {
      const store = makeStore(makeEntry());
      const wrapped = withStoredRevalidate(store as never);

      expect(wrapped.name).toBe('test-store');
      const result = (await wrapped.get('key')) as Entry;
      expect(result.lastModified).toBe(NOW);
    } finally {
      vi.useRealTimers();
    }
  });

  it('fetch / composable 缓存不处理', async () => {
    const store = makeStore(makeEntry());
    const wrapped = withStoredRevalidate(store as never);

    const fetchResult = (await wrapped.get('key', 'fetch' as never)) as Entry;
    expect(fetchResult.lastModified).toBe(NOW - 60_000);
  });

  it('未命中返回 null', async () => {
    const wrapped = withStoredRevalidate(makeStore(null) as never);
    expect(await wrapped.get('key')).toBeNull();
  });

  it('set / delete 透传到底层 store', async () => {
    const store = makeStore(null);
    const wrapped = withStoredRevalidate(store as never);

    await wrapped.set('key', { revalidate: 60 } as never);
    await wrapped.delete('key');

    expect(store.set).toHaveBeenCalledWith('key', { revalidate: 60 }, undefined);
    expect(store.delete).toHaveBeenCalledWith('key');
  });
});
