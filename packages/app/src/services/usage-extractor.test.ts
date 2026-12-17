import { describe, expect, it } from 'vitest';
import { extractStreamUsage, extractUsage } from './usage-extractor';

const zeroCache = { cachedInputTokens: 0, cacheWriteTokens: 0 };

describe('extractUsage', () => {
  it('openai 提取 prompt/completion_tokens', () => {
    const data = { model: 'gpt-4o', usage: { prompt_tokens: 10, completion_tokens: 20 } };
    expect(extractUsage('openai', data)).toEqual({
      model: 'gpt-4o',
      inputTokens: 10,
      outputTokens: 20,
      ...zeroCache,
    });
  });

  it('openai 提取顶层 service_tier（fast 模式计费依据）', () => {
    const data = {
      model: 'gpt-6-astra',
      service_tier: 'fast',
      usage: { prompt_tokens: 10, completion_tokens: 20 },
    };
    const result = extractUsage('openai', data);
    expect(result?.serviceTier).toBe('fast');
  });

  it('openai 响应无 service_tier 时不产生该字段', () => {
    const result = extractUsage('openai', { model: 'gpt-4o', usage: { prompt_tokens: 1, completion_tokens: 1 } });
    expect(result?.serviceTier).toBeUndefined();
  });

  it('anthropic 的 service_tier 不参与 OpenAI 倍率抽取', () => {
    const data = {
      model: 'claude-sonnet-5',
      service_tier: 'priority',
      usage: { input_tokens: 10, output_tokens: 5 },
    };
    const result = extractUsage('anthropic', data);
    expect(result?.serviceTier).toBeUndefined();
  });

  it('openai 图片接口提取 input_tokens/output_tokens', () => {
    const data = { model: 'gpt-image-2', usage: { input_tokens: 35, output_tokens: 1056 } };
    expect(extractUsage('openai', data)).toEqual({
      model: 'gpt-image-2',
      inputTokens: 35,
      outputTokens: 1056,
      ...zeroCache,
    });
  });

  it('openai cached_tokens：prompt_tokens 拆出 cached 部分', () => {
    const data = {
      model: 'gpt-5.4',
      usage: {
        prompt_tokens: 1000,
        completion_tokens: 200,
        prompt_tokens_details: { cached_tokens: 800 },
      },
    };
    expect(extractUsage('openai', data)).toEqual({
      model: 'gpt-5.4',
      inputTokens: 200,
      cachedInputTokens: 800,
      cacheWriteTokens: 0,
      outputTokens: 200,
    });
  });

  it('openai Responses API 非流式：input_tokens_details.cached_tokens 拆出 cached 部分', () => {
    const data = {
      model: 'gpt-5.4',
      usage: {
        input_tokens: 1000,
        output_tokens: 200,
        input_tokens_details: { cached_tokens: 700 },
        output_tokens_details: { reasoning_tokens: 50 },
      },
    };
    expect(extractUsage('openai', data)).toEqual({
      model: 'gpt-5.4',
      inputTokens: 300,
      cachedInputTokens: 700,
      cacheWriteTokens: 0,
      outputTokens: 200, // 含 50 reasoning_tokens，已在 output_tokens 里，不额外累加
    });
  });

  it('anthropic 提取 input_tokens/output_tokens', () => {
    const data = { model: 'claude-opus-4.6', usage: { input_tokens: 30, output_tokens: 40 } };
    expect(extractUsage('anthropic', data)).toEqual({
      model: 'claude-opus-4.6',
      inputTokens: 30,
      outputTokens: 40,
      ...zeroCache,
    });
  });

  it('anthropic cache_read + cache_creation 同时提取', () => {
    const data = {
      model: 'claude-sonnet-4.6',
      usage: {
        input_tokens: 100,
        cache_read_input_tokens: 5000,
        cache_creation_input_tokens: 2000,
        output_tokens: 300,
      },
    };
    expect(extractUsage('anthropic', data)).toEqual({
      model: 'claude-sonnet-4.6',
      inputTokens: 100,
      cachedInputTokens: 5000,
      cacheWriteTokens: 2000,
      outputTokens: 300,
    });
  });

  it('google-ai-studio 提取 usageMetadata', () => {
    const data = {
      modelVersion: 'gemini-1.5-pro',
      usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 60 },
    };
    expect(extractUsage('google-ai-studio', data)).toEqual({
      model: 'gemini-1.5-pro',
      inputTokens: 50,
      outputTokens: 60,
      ...zeroCache,
    });
  });

  it('google-ai-studio cachedContentTokenCount：从 promptTokenCount 扣除 cached 部分', () => {
    const data = {
      modelVersion: 'gemini-3.1-pro-preview',
      usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 300, cachedContentTokenCount: 900 },
    };
    expect(extractUsage('google-ai-studio', data)).toEqual({
      model: 'gemini-3.1-pro-preview',
      inputTokens: 300,
      cachedInputTokens: 900,
      cacheWriteTokens: 0,
      outputTokens: 300,
    });
  });

  it('workers-ai 兼容 openai 风格 usage', () => {
    const data = { model: '@cf/qwen/qwen3-30b-a3b-fp8', usage: { prompt_tokens: 5, completion_tokens: 8 } };
    expect(extractUsage('workers-ai', data)).toEqual({
      model: '@cf/qwen/qwen3-30b-a3b-fp8',
      inputTokens: 5,
      outputTokens: 8,
      ...zeroCache,
    });
  });

  it('xiaomi-mimo 兼容 openai 风格 usage', () => {
    const data = { model: 'mimo-v2.5-pro', usage: { prompt_tokens: 11, completion_tokens: 13 } };
    expect(extractUsage('xiaomi-mimo', data)).toEqual({
      model: 'mimo-v2.5-pro',
      inputTokens: 11,
      outputTokens: 13,
      ...zeroCache,
    });
  });

  it('moonshot 非流式：从顶层 usage.cached_tokens 拆分缓存输入，reasoning 不重复计费', () => {
    const data = {
      model: 'kimi-k3',
      usage: {
        prompt_tokens: 1000,
        completion_tokens: 200,
        cached_tokens: 800,
        completion_tokens_details: { reasoning_tokens: 120 },
      },
    };
    expect(extractUsage('moonshot', data)).toEqual({
      model: 'kimi-k3',
      inputTokens: 200,
      cachedInputTokens: 800,
      cacheWriteTokens: 0,
      outputTokens: 200,
    });
  });

  it('grok 兼容 openai 风格 usage', () => {
    const data = { model: 'grok-4.3', usage: { prompt_tokens: 17, completion_tokens: 23 } };
    expect(extractUsage('grok', data)).toEqual({
      model: 'grok-4.3',
      inputTokens: 17,
      outputTokens: 23,
      ...zeroCache,
    });
  });

  it('grok 非流式：completion_tokens 不含 reasoning_tokens 时并入 outputTokens', () => {
    const data = {
      model: 'grok-4.7',
      usage: {
        prompt_tokens: 85801,
        completion_tokens: 438,
        total_tokens: 89455,
        prompt_tokens_details: { cached_tokens: 80896 },
        completion_tokens_details: { reasoning_tokens: 3216 },
      },
    };
    expect(extractUsage('grok', data)).toEqual({
      model: 'grok-4.7',
      inputTokens: 4905,
      cachedInputTokens: 80896,
      cacheWriteTokens: 0,
      outputTokens: 3654,
    });
  });

  it('grok 非流式：若 total_tokens 已与 prompt+completion 相等则不重复累加 reasoning_tokens', () => {
    const data = {
      model: 'grok-4.7',
      usage: {
        prompt_tokens: 1000,
        completion_tokens: 500,
        total_tokens: 1500,
        completion_tokens_details: { reasoning_tokens: 200 },
      },
    };
    expect(extractUsage('grok', data)).toEqual({
      model: 'grok-4.7',
      inputTokens: 1000,
      outputTokens: 500,
      ...zeroCache,
    });
  });

  it('grok-image 无 usage 字段时按模型价格换算内部 token', () => {
    const data = {
      model: 'grok-imagine-image',
      data: [{ url: 'https://example.test/1.png' }, { url: 'https://example.test/2.png' }],
    };
    expect(extractUsage('grok-image', data)).toEqual({
      model: 'grok-imagine-image',
      inputTokens: 0,
      outputTokens: 40_000,
      ...zeroCache,
    });
  });

  it('grok-image 优先把 cost_in_usd_ticks 换算为内部 token', () => {
    const data = { model: 'grok-imagine-image', usage: { cost_in_usd_ticks: 220_000_000 }, data: [{}] };
    expect(extractUsage('grok-image', data)).toEqual({
      model: 'grok-imagine-image',
      inputTokens: 0,
      outputTokens: 22_000,
      ...zeroCache,
    });
  });

  it('grok-image quality 2K 编辑在缺少 ticks 时包含参考图成本', () => {
    const data = { model: 'grok-imagine-image-quality', data: [{ url: 'https://example.test/result.png' }] };
    expect(
      extractUsage('grok-image', data, {
        model: 'grok-imagine-image-quality',
        inputCount: 2,
        outputCount: 1,
        resolution: '2k',
      }),
    ).toEqual({
      model: 'grok-imagine-image-quality',
      inputTokens: 0,
      outputTokens: 90_000,
      ...zeroCache,
    });
  });

  it('grok-image 返回空 data 数组时视为无用量', () => {
    expect(extractUsage('grok-image', { model: 'grok-imagine-image', data: [] })).toBeNull();
  });

  it('缺 usage 返回 null', () => {
    expect(extractUsage('openai', { model: 'gpt-4o' })).toBeNull();
  });

  it('未知 provider 返回 null', () => {
    expect(extractUsage('unknown-provider', {})).toBeNull();
  });
});

function createSSEResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream);
}

describe('extractStreamUsage', () => {
  it('openai：尾 chunk 带 usage', async () => {
    const response = createSSEResponse([
      'data: {"model":"gpt-4o","choices":[{"delta":{"content":"Hi"}}]}\n\n',
      'data: {"model":"gpt-4o","choices":[{"delta":{"content":"!"}}],"usage":{"prompt_tokens":10,"completion_tokens":5}}\n\n',
      'data: [DONE]\n\n',
    ]);
    const result = await extractStreamUsage('openai', response);
    expect(result).toEqual({ model: 'gpt-4o', inputTokens: 10, outputTokens: 5, ...zeroCache });
  });

  it('openai 流式：chunk 上的 service_tier 被保留', async () => {
    const response = createSSEResponse([
      'data: {"model":"gpt-6-astra","service_tier":"fast","choices":[{"delta":{"content":"Hi"}}]}\n\n',
      'data: {"model":"gpt-6-astra","service_tier":"fast","choices":[],"usage":{"prompt_tokens":100,"completion_tokens":10}}\n\n',
      'data: [DONE]\n\n',
    ]);
    const result = await extractStreamUsage('openai', response);
    expect(result?.serviceTier).toBe('fast');
  });

  it('openai 流式：上游降级回 default 时不误判 fast', async () => {
    const response = createSSEResponse([
      'data: {"model":"gpt-6-astra","service_tier":"default","choices":[{"delta":{"content":"Hi"}}]}\n\n',
      'data: {"model":"gpt-6-astra","service_tier":"default","choices":[],"usage":{"prompt_tokens":100,"completion_tokens":10}}\n\n',
      'data: [DONE]\n\n',
    ]);
    const result = await extractStreamUsage('openai', response);
    expect(result?.serviceTier).toBe('default');
  });

  it('openai 流式：尾 chunk 带 cached_tokens', async () => {
    const response = createSSEResponse([
      'data: {"model":"gpt-5.4","choices":[{"delta":{"content":"Hi"}}]}\n\n',
      'data: {"model":"gpt-5.4","choices":[],"usage":{"prompt_tokens":1000,"completion_tokens":50,"prompt_tokens_details":{"cached_tokens":700}}}\n\n',
      'data: [DONE]\n\n',
    ]);
    const result = await extractStreamUsage('openai', response);
    expect(result).toEqual({
      model: 'gpt-5.4',
      inputTokens: 300,
      cachedInputTokens: 700,
      cacheWriteTokens: 0,
      outputTokens: 50,
    });
  });

  it('anthropic：message_start + message_delta 合并出 usage', async () => {
    const response = createSSEResponse([
      'data: {"type":"message_start","message":{"model":"claude-opus-4.6","usage":{"input_tokens":12}}}\n\n',
      'data: {"type":"content_block_delta","delta":{"text":"hi"}}\n\n',
      'data: {"type":"message_delta","usage":{"output_tokens":7}}\n\n',
      'data: {"type":"message_stop"}\n\n',
    ]);
    const result = await extractStreamUsage('anthropic', response);
    expect(result).toEqual({ model: 'claude-opus-4.6', inputTokens: 12, outputTokens: 7, ...zeroCache });
  });

  it('anthropic 流式：message_start 带 cache_read + cache_creation', async () => {
    const response = createSSEResponse([
      'data: {"type":"message_start","message":{"model":"claude-sonnet-4.6","usage":{"input_tokens":15,"cache_read_input_tokens":4000,"cache_creation_input_tokens":1500}}}\n\n',
      'data: {"type":"message_delta","usage":{"output_tokens":42}}\n\n',
      'data: {"type":"message_stop"}\n\n',
    ]);
    const result = await extractStreamUsage('anthropic', response);
    expect(result).toEqual({
      model: 'claude-sonnet-4.6',
      inputTokens: 15,
      cachedInputTokens: 4000,
      cacheWriteTokens: 1500,
      outputTokens: 42,
    });
  });

  it('google-ai-studio：每个 chunk 都有 usageMetadata，取最新', async () => {
    const response = createSSEResponse([
      'data: {"modelVersion":"gemini-2.5-flash","usageMetadata":{"promptTokenCount":8,"candidatesTokenCount":2}}\n\n',
      'data: {"modelVersion":"gemini-2.5-flash","usageMetadata":{"promptTokenCount":8,"candidatesTokenCount":15}}\n\n',
      'data: [DONE]\n\n',
    ]);
    const result = await extractStreamUsage('google-ai-studio', response);
    expect(result).toEqual({ model: 'gemini-2.5-flash', inputTokens: 8, outputTokens: 15, ...zeroCache });
  });

  it('xiaomi-mimo：按 openai SSE usage 提取', async () => {
    const response = createSSEResponse([
      'data: {"model":"mimo-v2.5-pro","choices":[{"delta":{"content":"Hi"}}]}\n\n',
      'data: {"model":"mimo-v2.5-pro","choices":[],"usage":{"prompt_tokens":21,"completion_tokens":34}}\n\n',
      'data: [DONE]\n\n',
    ]);
    const result = await extractStreamUsage('xiaomi-mimo', response);
    expect(result).toEqual({ model: 'mimo-v2.5-pro', inputTokens: 21, outputTokens: 34, ...zeroCache });
  });

  it('moonshot：从尾 chunk 的 choices[0].usage 提取缓存与输出 token', async () => {
    const response = createSSEResponse([
      'data: {"model":"kimi-k3","choices":[{"delta":{"reasoning_content":"思考"}}]}\n\n',
      'data: {"model":"kimi-k3","choices":[{"delta":{"content":"答案"}}]}\n\n',
      'data: {"model":"kimi-k3","choices":[{"delta":{},"usage":{"prompt_tokens":1000,"completion_tokens":200,"cached_tokens":800}}]}\n\n',
      'data: [DONE]\n\n',
    ]);
    const result = await extractStreamUsage('moonshot', response);
    expect(result).toEqual({
      model: 'kimi-k3',
      inputTokens: 200,
      cachedInputTokens: 800,
      cacheWriteTokens: 0,
      outputTokens: 200,
    });
  });

  it('grok：按 openai SSE usage 提取', async () => {
    const response = createSSEResponse([
      'data: {"model":"grok-4.3","choices":[{"delta":{"content":"Hi"}}]}\n\n',
      'data: {"model":"grok-4.3","choices":[],"usage":{"prompt_tokens":19,"completion_tokens":27}}\n\n',
      'data: [DONE]\n\n',
    ]);
    const result = await extractStreamUsage('grok', response);
    expect(result).toEqual({ model: 'grok-4.3', inputTokens: 19, outputTokens: 27, ...zeroCache });
  });

  it('grok 流式：尾 chunk 的 reasoning_tokens 并入 outputTokens', async () => {
    const response = createSSEResponse([
      'data: {"model":"grok-4.7","choices":[{"delta":{"content":"Hi"}}]}\n\n',
      'data: {"model":"grok-4.7","choices":[],"usage":{"prompt_tokens":91971,"completion_tokens":2315,"total_tokens":96682,"prompt_tokens_details":{"cached_tokens":85760},"completion_tokens_details":{"reasoning_tokens":2396}}}\n\n',
      'data: [DONE]\n\n',
    ]);
    const result = await extractStreamUsage('grok', response);
    expect(result).toEqual({
      model: 'grok-4.7',
      inputTokens: 6211,
      cachedInputTokens: 85760,
      cacheWriteTokens: 0,
      outputTokens: 4711,
    });
  });

  it('openai Responses API 流式：终态事件 response.completed 嵌套 usage', async () => {
    const response = createSSEResponse([
      'data: {"type":"response.created","response":{"id":"resp_1","status":"in_progress"}}\n\n',
      'data: {"type":"response.output_text.delta","delta":"Hi"}\n\n',
      'data: {"type":"response.completed","response":{"id":"resp_1","model":"gpt-5.4","usage":{"input_tokens":1000,"output_tokens":50,"input_tokens_details":{"cached_tokens":700},"output_tokens_details":{"reasoning_tokens":10}}}}\n\n',
    ]);
    const result = await extractStreamUsage('openai', response);
    expect(result).toEqual({
      model: 'gpt-5.4',
      inputTokens: 300,
      cachedInputTokens: 700,
      cacheWriteTokens: 0,
      outputTokens: 50,
    });
  });

  it('openai Responses API 流式：仅有非终态事件（无 usage）返回 null', async () => {
    const response = createSSEResponse([
      'data: {"type":"response.created","response":{"id":"resp_2","status":"in_progress"}}\n\n',
      'data: {"type":"response.in_progress","response":{"id":"resp_2","status":"in_progress"}}\n\n',
    ]);
    const result = await extractStreamUsage('openai', response);
    expect(result).toBeNull();
  });

  it('无 body 返回 null', async () => {
    const response = new Response(null);
    expect(await extractStreamUsage('openai', response)).toBeNull();
  });

  it('全程无 usage 返回 null', async () => {
    const response = createSSEResponse(['data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n', 'data: [DONE]\n\n']);
    expect(await extractStreamUsage('openai', response)).toBeNull();
  });

  it('忽略格式错误的 JSON 行', async () => {
    const response = createSSEResponse([
      'data: {invalid json}\n\n',
      'data: {"model":"gpt-4o","usage":{"prompt_tokens":5,"completion_tokens":3}}\n\n',
      'data: [DONE]\n\n',
    ]);
    const result = await extractStreamUsage('openai', response);
    expect(result).toEqual({ model: 'gpt-4o', inputTokens: 5, outputTokens: 3, ...zeroCache });
  });
});
