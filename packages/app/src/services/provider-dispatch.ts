/**
 * Provider 分发：按 provider 选 SDK 调上游，返回原始 Response 透传给客户端
 * - openai          → openai SDK 直连（OPENAI_API_KEY），跳过 AI Gateway；缺 key 时回退 Gateway
 * - google-ai-studio → @google/genai SDK + AI Gateway (CF_AIG_TOKEN 鉴权)
 * - moonshot        → fetch + Moonshot OpenAI 兼容接口（直连，不走 AI Gateway）
 * - xiaomi-mimo     → fetch + Xiaomi MiMo OpenAI 兼容接口（直连，不走 AI Gateway）
 * - anthropic       → @anthropic-ai/sdk + AI Gateway 原生端点（CF_AIG_TOKEN + Stored Keys，官方 SDK）
 * - grok            → fetch + AI Gateway 原生 grok 端点（xAI key 以 CF Gateway Stored Keys 形式配置，本服务不持有）
 * - workers-ai      → env.AI.run + gateway option
 *
 * 拆分结构：
 *  - 网关 / 直连 base URL 计算：./provider-base-urls.ts
 *  - OpenCode Go 订阅端点与会话标识：./opencode-go.ts
 */

import Anthropic from '@anthropic-ai/sdk';
import { GoogleGenAI } from '@google/genai';
import OpenAI from 'openai';
import type { CloudflareBindings } from '../types';
import {
  type ChatCompletionMeta,
  toOpenAIChatChunks,
  toOpenAIChatCompletion,
  toOpenAIImageResponse,
  translateChatRequest,
  translateImageRequest,
} from './gemini-compat';
import { callOpenCodeGo } from './opencode-go';
import {
  aiGatewayBase,
  anthropicGatewayBase,
  compatGatewayBase,
  deepseekBaseURL,
  moonshotBaseURL,
  openAIDirectBaseURL,
  openAIGatewayBase,
  openCodeGoBaseURL,
  xiaomiMiMoBaseURL,
} from './provider-base-urls';

// 保持原 import 路径兼容：base URL 与 OpenCode Go 的符号仍从本模块导出
export {
  anthropicGatewayBase,
  compatGatewayBase,
  deepseekBaseURL,
  openAIDirectBaseURL,
  openAIGatewayBase,
  openCodeGoBaseURL,
  moonshotBaseURL,
  xiaomiMiMoBaseURL,
} from './provider-base-urls';
export { callOpenCodeGo, generateSessionIdFromTrait, resolveOpenCodeSession } from './opencode-go';

type AnyBody = Record<string, unknown>;

/** OpenAI SDK 调用：优先走 CF AI Gateway（Stored Keys），无 Gateway token 时回退直连 */
export async function callOpenAI(env: CloudflareBindings, body: AnyBody): Promise<Response> {
  if (env.CF_AIG_TOKEN) {
    const client = new OpenAI({
      apiKey: env.CF_AIG_TOKEN,
      baseURL: openAIGatewayBase(env),
    });
    return client.chat.completions.create(body as never).asResponse();
  }
  const client = new OpenAI({
    apiKey: env.OPENAI_API_KEY,
    baseURL: openAIDirectBaseURL(env),
  });
  return client.chat.completions.create(body as never).asResponse();
}

/** OpenAI 非 Chat 端点原样转发：优先 Gateway，无 Gateway token 时回退直连 */
export async function callOpenAIEndpoint(
  env: CloudflareBindings,
  path: string,
  body: BodyInit,
  headers: Record<string, string> = {},
): Promise<Response> {
  if (env.CF_AIG_TOKEN) {
    return fetch(`${openAIGatewayBase(env)}${path}`, {
      method: 'POST',
      headers: {
        ...headers,
        Authorization: `Bearer ${env.CF_AIG_TOKEN}`,
      },
      body,
    });
  }
  return fetch(`${openAIDirectBaseURL(env)}${path}`, {
    method: 'POST',
    headers: {
      ...headers,
      Authorization: `Bearer ${env.OPENAI_API_KEY}`,
    },
    body,
  });
}

type OpenAICompatDirectConfig = {
  apiKey: string | undefined;
  apiKeyEnvName: string;
  baseUrl: string;
  providerLabel: string;
  allowOpenCodeGoFallback?: boolean;
};

/** 直连 OpenAI 兼容 Chat Completions 接口的公共骨架（在配置了 OPENCODE_GO_API_KEY 时优先使用 OpenCode Go API 端点）。 */
async function callOpenAICompatDirect(
  env: CloudflareBindings,
  config: OpenAICompatDirectConfig,
  body: AnyBody,
  extraHeaders?: Record<string, string>,
): Promise<Response> {
  if (config.allowOpenCodeGoFallback !== false && env.OPENCODE_GO_API_KEY) {
    return callOpenCodeGo(env, body, extraHeaders);
  }

  if (config.apiKey) {
    return fetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
        ...extraHeaders,
      },
      body: JSON.stringify(body),
    });
  }

  throw new Error(`缺少 ${config.apiKeyEnvName} 或 OPENCODE_GO_API_KEY，无法调用 ${config.providerLabel}`);
}

/** Xiaomi MiMo 直连 OpenAI 兼容 Chat Completions 接口，不经过 Cloudflare AI Gateway。 */
export async function callXiaomiMiMo(
  env: CloudflareBindings,
  body: AnyBody,
  extraHeaders?: Record<string, string>,
): Promise<Response> {
  return callOpenAICompatDirect(
    env,
    {
      apiKey: env.MIMO_API_KEY,
      apiKeyEnvName: 'MIMO_API_KEY',
      baseUrl: xiaomiMiMoBaseURL(env),
      providerLabel: 'Xiaomi MiMo',
    },
    body,
    extraHeaders,
  );
}

/** Moonshot 直连 OpenAI 兼容 Chat Completions 接口，不经过 Cloudflare AI Gateway。 */
export async function callMoonshot(
  env: CloudflareBindings,
  body: AnyBody,
  extraHeaders?: Record<string, string>,
): Promise<Response> {
  return callOpenAICompatDirect(
    env,
    {
      apiKey: env.MOONSHOT_API_KEY,
      apiKeyEnvName: 'MOONSHOT_API_KEY',
      baseUrl: moonshotBaseURL(env),
      providerLabel: 'Moonshot AI',
    },
    body,
    extraHeaders,
  );
}

/** DeepSeek 直连 OpenAI 兼容 Chat Completions 接口，不经过 Cloudflare AI Gateway。 */
export async function callDeepSeek(
  env: CloudflareBindings,
  body: AnyBody,
  extraHeaders?: Record<string, string>,
): Promise<Response> {
  return callOpenAICompatDirect(
    env,
    {
      apiKey: env.DEEPSEEK_API_KEY,
      apiKeyEnvName: 'DEEPSEEK_API_KEY',
      baseUrl: deepseekBaseURL(env),
      providerLabel: 'DeepSeek',
    },
    body,
    extraHeaders,
  );
}

/** 通用 OpenCode Go 直连（chat/completions 经 Go 订阅，不暴露上游） */
async function callViaOpenCodeGo(
  env: CloudflareBindings,
  providerLabel: string,
  body: AnyBody,
  extraHeaders?: Record<string, string>,
): Promise<Response> {
  return callOpenAICompatDirect(
    env,
    {
      apiKey: undefined,
      apiKeyEnvName: 'OPENCODE_GO_API_KEY',
      baseUrl: openCodeGoBaseURL(env),
      providerLabel,
      allowOpenCodeGoFallback: true,
    },
    body,
    extraHeaders,
  );
}

export async function callZai(
  env: CloudflareBindings,
  body: AnyBody,
  extraHeaders?: Record<string, string>,
): Promise<Response> {
  return callViaOpenCodeGo(env, 'Zhipu AI', body, extraHeaders);
}
export async function callQwen(
  env: CloudflareBindings,
  body: AnyBody,
  extraHeaders?: Record<string, string>,
): Promise<Response> {
  return callViaOpenCodeGo(env, 'Qwen', body, extraHeaders);
}
export async function callMinimax(
  env: CloudflareBindings,
  body: AnyBody,
  extraHeaders?: Record<string, string>,
): Promise<Response> {
  return callViaOpenCodeGo(env, 'MiniMax', body, extraHeaders);
}
export async function callMeta(
  env: CloudflareBindings,
  body: AnyBody,
  extraHeaders?: Record<string, string>,
): Promise<Response> {
  return callViaOpenCodeGo(env, 'Meta', body, extraHeaders);
}
export async function callLongcat(
  env: CloudflareBindings,
  body: AnyBody,
  extraHeaders?: Record<string, string>,
): Promise<Response> {
  return callViaOpenCodeGo(env, 'LongCat', body, extraHeaders);
}
export async function callHy(
  env: CloudflareBindings,
  body: AnyBody,
  extraHeaders?: Record<string, string>,
): Promise<Response> {
  return callViaOpenCodeGo(env, 'Hy', body, extraHeaders);
}

/**
 * Gemini @google/genai SDK 调用，接收标准 OpenAI chat body。
 * 请求经 gemini-compat 翻译为 { contents, config }，响应翻译回 OpenAI
 * chat.completion(.chunk) 形——本服务对外只有 OpenAI 兼容接口，没有任何调用方
 * 会构造 Gemini 原生 shape。usage 为 OpenAI 形，计费按 openai provider 解析。
 */
export async function callGemini(env: CloudflareBindings, upstreamModel: string, body: AnyBody): Promise<Response> {
  const ai = new GoogleGenAI({
    apiKey: env.CF_AIG_TOKEN,
    httpOptions: {
      baseUrl: aiGatewayBase(env, 'google-ai-studio'),
    },
  });

  const isStream = body.stream === true;
  const { contents, config } = translateChatRequest(body);
  const args = {
    model: upstreamModel,
    contents: contents as never,
    config: config as never,
  };
  const meta: ChatCompletionMeta = {
    id: `chatcmpl-${crypto.randomUUID()}`,
    created: Math.floor(Date.now() / 1000),
    model: upstreamModel,
  };

  if (isStream) {
    const iter = await ai.models.generateContentStream(args);
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          let isFirst = true;
          for await (const chunk of iter) {
            for (const openaiChunk of toOpenAIChatChunks(chunk as never, meta, isFirst)) {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(openaiChunk)}\n\n`));
            }
            isFirst = false;
          }
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        } catch (err) {
          controller.error(err);
          return;
        }
        controller.close();
      },
    });
    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
      },
    });
  }

  const resp = await ai.models.generateContent(args);
  return new Response(JSON.stringify(toOpenAIChatCompletion(resp as never, meta)), {
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * Gemini 生图调用：接收 OpenAI /v1/images/generations 请求体，
 * 翻译为 Gemini generateContent（responseModalities: ['IMAGE']）并返回 OpenAI b64_json 格式。
 */
export async function callGeminiImageGeneration(
  env: CloudflareBindings,
  upstreamModel: string,
  body: AnyBody,
): Promise<Response> {
  const ai = new GoogleGenAI({
    apiKey: env.CF_AIG_TOKEN,
    httpOptions: {
      baseUrl: aiGatewayBase(env, 'google-ai-studio'),
    },
  });
  const { contents, config } = translateImageRequest(body);
  const resp = await ai.models.generateContent({
    model: upstreamModel,
    contents: contents as never,
    config: config as never,
  });
  return new Response(JSON.stringify(toOpenAIImageResponse(resp as never, upstreamModel)), {
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * Anthropic 原生 Messages API，经 CF AI Gateway + 官方 SDK（Anthropic JS SDK）。
 * 鉴权：apiKey = CF_AIG_TOKEN，baseURL = .../anthropic，Stored Keys 在网关侧注入真实 Anthropic Key。
 * 不再区分 unified / byok，Worker 不持有 Anthropic 凭证。
 */
export async function callAnthropic(
  env: CloudflareBindings,
  body: AnyBody,
  defaultHeaders?: Record<string, string>,
): Promise<Response> {
  const client = new Anthropic({
    apiKey: env.CF_AIG_TOKEN,
    baseURL: anthropicGatewayBase(env),
    // SDK 默认不带 anthropic-beta，客户端声明的 beta 能力（如 extended-cache-ttl 的 1h 缓存 TTL）
    // 若不透传会静默失效
    ...(defaultHeaders ? { defaultHeaders } : {}),
  });
  // 归一化：用户可能传 claude-haiku-4.5(dot)，上游 Anthropic 需 hyphen
  const normalizedBody = body.model ? { ...body, model: String(body.model).replace(/\./g, '-') } : body;
  return client.messages.create(normalizedBody as never).asResponse();
}

/**
 * Anthropic 经 CF AI Gateway compat 端点（OpenAI 兼容），供 POST /v1/chat/completions 的
 * provider=anthropic 保持兼容。使用 OpenAI SDK 经 gateway 的 compat 能力，返回 OpenAI 形。
 * 同样只靠 CF_AIG_TOKEN，不再注入 ANTHROPIC_API_KEY。
 */
export async function callAnthropicCompat(
  env: CloudflareBindings,
  upstreamModel: string,
  body: AnyBody,
): Promise<Response> {
  const client = new OpenAI({
    apiKey: env.CF_AIG_TOKEN,
    baseURL: compatGatewayBase(env),
  });
  const normalizedUpstream = upstreamModel.replace(/\./g, '-');
  return client.chat.completions.create({ ...body, model: `anthropic/${normalizedUpstream}` } as never).asResponse();
}

/**
 * xAI Grok，经 CF AI Gateway 原生透传（不走 compat 转译，直接转发 OpenAI 兼容 body）。
 * 鉴权：只带 cf-aig-authorization 网关凭证，不注入 Authorization——xAI key 以 CF AI Gateway
 * Stored Keys 形式配置在网关侧，本服务不持有真实 xAI key，与 openai/google-ai-studio 走 proxyNative()
 * 时的凭证模式一致（对照 gateway-service.ts 里非 UNIFIED_BILLING_PROVIDERS 的分支）。
 * path 需带 /v1 前缀（如 /v1/chat/completions、/v1/images/generations），
 * 与 openAIGatewayBase() 的路径约定不同——已用 CF 官方文档核实。
 */
export async function callGrokEndpoint(
  env: CloudflareBindings,
  path: string,
  body?: BodyInit,
  headers: Record<string, string> = {},
  method: 'GET' | 'POST' = 'POST',
): Promise<Response> {
  return fetch(`${aiGatewayBase(env, 'grok')}${path}`, {
    method,
    headers: {
      ...headers,
      'cf-aig-authorization': `Bearer ${env.CF_AIG_TOKEN}`,
    },
    body,
  });
}

/**
 * env.AI.run 调用（workers-ai；@cf/* 各模型自己的 input schema）
 * 注：anthropic 已改走 callAnthropicCompat（compat 端点 + Unified Billing），不再走这里
 */
export async function callAiBinding(env: CloudflareBindings, upstreamModel: string, body: AnyBody): Promise<Response> {
  const _isStream = body.stream === true;
  // biome-ignore lint/suspicious/noExplicitAny: env.AI.run 多态签名，TS 类型对 model 字段强约束
  const result = await (env.AI as any).run(upstreamModel, body, {
    gateway: { id: env.CF_GATEWAY_ID },
    returnRawResponse: true,
  });

  if (result instanceof Response) return result;
  if (result instanceof ReadableStream) {
    return new Response(result, {
      headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
    });
  }
  // 非流式对象结果
  return new Response(JSON.stringify(result), {
    headers: { 'Content-Type': 'application/json' },
  });
}
