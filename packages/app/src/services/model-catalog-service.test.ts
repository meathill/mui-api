import { describe, expect, it, vi } from 'vitest';
import type { Database } from '../db';
import type { Model } from '../db/schema';
import type { KVService } from './kv-service';
import { ModelCatalogService } from './model-catalog-service';

function makeModel(id: string, overrides: Partial<Model> = {}): Model {
  return {
    id,
    provider: 'openai',
    upstreamModelId: id,
    displayName: null,
    contextLength: null,
    maxOutputTokens: null,
    metadataJson: null,
    inputPrice: 1,
    outputPrice: 2,
    markupRate: 1.2,
    cachedInputPrice: null,
    cacheWritePrice: null,
    longContextThresholdTokens: null,
    longContextInputPrice: null,
    longContextCachedInputPrice: null,
    longContextCacheWritePrice: null,
    longContextOutputPrice: null,
    ...overrides,
  };
}

interface MockKvState {
  catalog: Model[] | null;
  getCalls: number;
  setCalls: number;
}

function makeMockKv(initial: Model[] | null): { kv: KVService; state: MockKvState } {
  const state: MockKvState = { catalog: initial, getCalls: 0, setCalls: 0 };
  const kv = {
    async getModelsCatalog() {
      state.getCalls += 1;
      return state.catalog;
    },
    async setModelsCatalog(models: Model[]) {
      state.setCalls += 1;
      state.catalog = models;
    },
  } as unknown as KVService;
  return { kv, state };
}

function makeMockDb(rows: Model[]): { db: Database; selectCalls: number } {
  let selectCalls = 0;
  const db = {
    select: () => ({
      from: () => {
        selectCalls += 1;
        return Promise.resolve(rows) as unknown as Promise<Model[]>;
      },
    }),
  } as unknown as Database;
  return get(db, () => selectCalls);

  function get(d: Database, calls: () => number) {
    return {
      get db() {
        return d;
      },
      get selectCalls() {
        return calls();
      },
    };
  }
}

describe('ModelCatalogService', () => {
  it('KV 命中：直接返回缓存，不查 DB', async () => {
    const cached = [makeModel('gpt-x')];
    const { kv, state } = makeMockKv(cached);
    const { db, selectCalls } = makeMockDb([makeModel('gpt-from-db')]);
    const service = new ModelCatalogService(kv, db);

    const all = await service.getAll();
    expect(all).toEqual(cached);
    expect(state.getCalls).toBe(1);
    expect(state.setCalls).toBe(0);
    expect(selectCalls).toBe(0);
  });

  it('KV miss：从 DB 拉取并回写 KV', async () => {
    const { kv, state } = makeMockKv(null);
    const dbRows = [makeModel('gpt-x'), makeModel('gpt-y')];
    const { db } = makeMockDb(dbRows);
    const service = new ModelCatalogService(kv, db);

    const all = await service.getAll();
    expect(all.map((m) => m.id)).toContain('gpt-x');
    expect(all.map((m) => m.id)).toContain('gpt-y');
    expect(state.setCalls).toBe(1);
    expect(state.catalog).not.toBeNull();
  });

  it('BUILT_IN_MODELS 在 DB 未配置时补进 catalog', async () => {
    const { kv } = makeMockKv(null);
    const { db } = makeMockDb([]); // DB 完全空
    const service = new ModelCatalogService(kv, db);

    const all = await service.getAll();
    // 应当至少包含内置的 mimo TTS 系列
    const ids = all.map((m) => m.id);
    expect(ids).toContain('mimo-v2.5-tts');
    expect(ids).toContain('gpt-image-2');
  });

  it('DB 中存在同 id 时覆盖 BUILT_IN_MODELS', async () => {
    const { kv } = makeMockKv(null);
    const dbRows = [makeModel('gpt-image-2', { inputPrice: 999 })];
    const { db } = makeMockDb(dbRows);
    const service = new ModelCatalogService(kv, db);

    const m = await service.getById('gpt-image-2');
    expect(m?.inputPrice).toBe(999);
  });

  it('refresh()：无视 KV 缓存，强制从 DB 重读并覆盖', async () => {
    const stale = [makeModel('old')];
    const { kv, state } = makeMockKv(stale);
    const fresh = [makeModel('new')];
    const { db } = makeMockDb(fresh);
    const service = new ModelCatalogService(kv, db);

    const all = await service.refresh();
    expect(all.map((m) => m.id)).toContain('new');
    expect(state.catalog?.map((m) => m.id)).toContain('new');
    expect(state.setCalls).toBe(1);
  });

  it('getById：未找到返回 null', async () => {
    const { kv } = makeMockKv([makeModel('a')]);
    const { db } = makeMockDb([]);
    const service = new ModelCatalogService(kv, db);

    expect(await service.getById('nonexistent')).toBeNull();
    expect(await service.getById('a')).not.toBeNull();
  });

  it('并发 KV miss：只发起一次 DB query', async () => {
    const { kv } = makeMockKv(null);
    const dbSpy = vi.fn(async () => [makeModel('x')] as Model[]);
    const db = {
      select: () => ({ from: () => dbSpy() }),
    } as unknown as Database;
    const service = new ModelCatalogService(kv, db);

    await Promise.all([service.getAll(), service.getAll(), service.getAll()]);
    expect(dbSpy).toHaveBeenCalledTimes(1);
  });

  it('支持 dot/hyphen 别名互通（如 claude-haiku-5.5 <-> claude-haiku-5-5）', async () => {
    const haiku = makeModel('claude-haiku-5-5', {
      provider: 'anthropic',
      upstreamModelId: 'claude-haiku-5-5',
      inputPrice: 0.1,
      outputPrice: 0.5,
    });
    const { kv } = makeMockKv([haiku]);
    const { db } = makeMockDb([]);
    const service = new ModelCatalogService(kv, db);

    const foundByDot = await service.getById('claude-haiku-5.5');
    expect(foundByDot).not.toBeNull();
    expect(foundByDot?.id).toBe('claude-haiku-5-5');

    const foundByHyphen = await service.getById('claude-haiku-5-5');
    expect(foundByHyphen).not.toBeNull();
    expect(foundByHyphen?.id).toBe('claude-haiku-5-5');
  });

  it('支持 Google Gemini 新模型与 dot/hyphen 别名互通（如 gemini-3.8-flash <-> gemini-3-8-flash）', async () => {
    const flash = makeModel('gemini-3.8-flash', {
      provider: 'google-ai-studio',
      upstreamModelId: 'gemini-3.8-flash',
      inputPrice: 0.75,
      outputPrice: 3.75,
      cachedInputPrice: 0.075,
    });
    const carbon = makeModel('gemini-4-carbon', {
      provider: 'google-ai-studio',
      upstreamModelId: 'gemini-4-carbon',
      inputPrice: 2,
      outputPrice: 10,
      cachedInputPrice: 0.1,
    });
    const hydrogen = makeModel('gemini-4-hydrogen', {
      provider: 'google-ai-studio',
      upstreamModelId: 'gemini-4-hydrogen',
      inputPrice: 1.5,
      outputPrice: 7.5,
      cachedInputPrice: 0.075,
    });
    const { kv } = makeMockKv([flash, carbon, hydrogen]);
    const { db } = makeMockDb([]);
    const service = new ModelCatalogService(kv, db);

    const foundByDot = await service.getById('gemini-3.8-flash');
    expect(foundByDot).not.toBeNull();
    expect(foundByDot?.id).toBe('gemini-3.8-flash');

    const foundByHyphen = await service.getById('gemini-3-8-flash');
    expect(foundByHyphen).not.toBeNull();
    expect(foundByHyphen?.id).toBe('gemini-3.8-flash');

    const foundCarbon = await service.getById('gemini-4-carbon');
    expect(foundCarbon).not.toBeNull();
    expect(foundCarbon?.id).toBe('gemini-4-carbon');
    expect(foundCarbon?.cachedInputPrice).toBe(0.1);

    const foundHydrogen = await service.getById('gemini-4-hydrogen');
    expect(foundHydrogen).not.toBeNull();
    expect(foundHydrogen?.id).toBe('gemini-4-hydrogen');
    expect(foundHydrogen?.cachedInputPrice).toBe(0.075);
  });

  it('支持 MiniMax M4：按 id 取回官方定价与 provider', async () => {
    const m4 = makeModel('minimax-m4', {
      provider: 'minimax',
      upstreamModelId: 'minimax-m4',
      inputPrice: 0.8,
      outputPrice: 3.1,
      cachedInputPrice: 0.05,
    });
    const { kv } = makeMockKv([m4]);
    const { db } = makeMockDb([]);
    const service = new ModelCatalogService(kv, db);

    const found = await service.getById('minimax-m4');
    expect(found).not.toBeNull();
    expect(found?.id).toBe('minimax-m4');
    expect(found?.provider).toBe('minimax');
    expect(found?.upstreamModelId).toBe('minimax-m4');
    expect(found?.inputPrice).toBe(0.8);
    expect(found?.outputPrice).toBe(3.1);
    expect(found?.cachedInputPrice).toBe(0.05);
  });

  it('支持 OpenAI GPT-6.2 Astra / Sol 与短别名及 dot/hyphen 互通', async () => {
    const astra = makeModel('gpt-6.2-astra', {
      provider: 'openai',
      upstreamModelId: 'gpt-6.2-astra',
      inputPrice: 8,
      outputPrice: 40,
      cachedInputPrice: 0.4,
      cacheWritePrice: 10,
    });
    const sol = makeModel('gpt-6.2-sol', {
      provider: 'openai',
      upstreamModelId: 'gpt-6.2-sol',
      inputPrice: 2,
      outputPrice: 10,
      cachedInputPrice: 0.1,
      cacheWritePrice: 2.5,
    });
    const shortAlias = makeModel('gpt-6.2', {
      provider: 'openai',
      upstreamModelId: 'gpt-6.2-sol',
      inputPrice: 2,
      outputPrice: 10,
      cachedInputPrice: 0.1,
      cacheWritePrice: 2.5,
    });
    const { kv } = makeMockKv([astra, sol, shortAlias]);
    const { db } = makeMockDb([]);
    const service = new ModelCatalogService(kv, db);

    const foundAstra = await service.getById('gpt-6.2-astra');
    expect(foundAstra?.id).toBe('gpt-6.2-astra');
    expect(foundAstra?.cachedInputPrice).toBe(0.4);

    const foundAstraHyphen = await service.getById('gpt-6-2-astra');
    expect(foundAstraHyphen?.id).toBe('gpt-6.2-astra');

    const foundSol = await service.getById('gpt-6.2-sol');
    expect(foundSol?.id).toBe('gpt-6.2-sol');
    expect(foundSol?.cachedInputPrice).toBe(0.1);

    const foundSolHyphen = await service.getById('gpt-6-2-sol');
    expect(foundSolHyphen?.id).toBe('gpt-6.2-sol');

    const foundShort = await service.getById('gpt-6.2');
    expect(foundShort?.id).toBe('gpt-6.2');
    expect(foundShort?.upstreamModelId).toBe('gpt-6.2-sol');
  });

  it('支持 OpenCode Go 与 Workers AI 新增模型及 dot/hyphen、@cf/ 前缀解析', async () => {
    const qwen4 = makeModel('qwen4-max', {
      provider: 'qwen',
      upstreamModelId: 'qwen4-max',
      inputPrice: 1.5,
      outputPrice: 4.5,
      cachedInputPrice: 0.075,
      cacheWritePrice: 1.875,
    });
    const hy4Free = makeModel('hy4-flash-free', {
      provider: 'hy',
      upstreamModelId: 'hy4-flash-free',
      inputPrice: 0,
      outputPrice: 0,
      cachedInputPrice: 0,
    });
    const inkling = makeModel('inkling-2-small', {
      provider: 'workers-ai',
      upstreamModelId: '@cf/thinkingmachines/inkling-2-small',
      inputPrice: 0.3,
      outputPrice: 1,
      cachedInputPrice: 0.1,
    });
    const { kv } = makeMockKv([qwen4, hy4Free, inkling]);
    const { db } = makeMockDb([]);
    const service = new ModelCatalogService(kv, db);

    expect((await service.getById('qwen4-max'))?.cacheWritePrice).toBe(1.875);
    expect((await service.getById('hy4-flash-free'))?.inputPrice).toBe(0);
    const foundInkling = await service.getById('@cf/thinkingmachines/inkling-2-small');
    expect(foundInkling?.id).toBe('inkling-2-small');
    expect(foundInkling?.provider).toBe('workers-ai');
  });
});
