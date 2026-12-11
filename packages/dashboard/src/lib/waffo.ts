import { verifyWebhook, WaffoPancake, type WebhookEvent, type WebhookEventData } from '@waffo/pancake-ts';
import { isTopUpAmount, TOP_UP_AMOUNTS, type TopUpAmount, type TopUpProvider } from '@/lib/top-up';

/** Waffo 相关的环境配置（密钥来自 Worker secret，其余来自 wrangler vars） */
export interface WaffoEnv {
  WAFFO_ENV?: string;
  WAFFO_MERCHANT_ID?: string;
  WAFFO_PRIVATE_KEY?: string;
  WAFFO_PRODUCT_IDS?: string;
  WAFFO_STORE_ID?: string;
}

export type WaffoEnvironment = 'test' | 'prod';

/**
 * 规整 PEM 私钥：支持带引号、字面量 `\n`、以及整段 PEM 的 base64 编码三种写法。
 * SDK 自身也会规整，这里额外兜底「整段 PEM 再 base64」，方便 CI/CD 注入。
 */
export function normalizeWaffoPrivateKey(raw: string): string {
  let key = raw.trim();

  if ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))) {
    key = key.slice(1, -1);
  }

  // 整段 PEM 的 base64：解码后以 `-----BEGIN` 开头
  if (!key.includes('-----BEGIN') && /^[A-Za-z0-9+/=\s]+$/.test(key)) {
    try {
      const decoded = atob(key.replace(/\s+/g, ''));
      if (decoded.includes('-----BEGIN')) {
        key = decoded;
      }
    } catch {
      // 不是合法 base64：保持原值，交给 SDK 报错
    }
  }

  return key.replaceAll('\\n', '\n');
}

export function getWaffoEnvironment(env: WaffoEnv): WaffoEnvironment | null {
  return env.WAFFO_ENV === 'test' || env.WAFFO_ENV === 'prod' ? env.WAFFO_ENV : null;
}

/** 解析 `{"10":"PROD_x","20":"PROD_y","50":"PROD_z"}`；非法 JSON、未知档位、非字符串值一律忽略 */
export function parseWaffoProductIds(raw: string | undefined): Partial<Record<TopUpAmount, string>> {
  if (!raw) {
    return {};
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {};
  }

  const result: Partial<Record<TopUpAmount, string>> = {};
  for (const [key, value] of Object.entries(parsed)) {
    const amount = Number(key);
    if (isTopUpAmount(amount) && typeof value === 'string' && value.trim()) {
      result[amount] = value.trim();
    }
  }

  return result;
}

export function getWaffoProductId(env: WaffoEnv, amount: TopUpAmount): string | null {
  return parseWaffoProductIds(env.WAFFO_PRODUCT_IDS)[amount] ?? null;
}

/** 三档商品、店铺、环境、密钥都齐全才视为启用；任一缺失则前端不展示 Waffo 选项 */
export function isWaffoEnabled(env: WaffoEnv): boolean {
  if (!env.WAFFO_MERCHANT_ID || !env.WAFFO_PRIVATE_KEY || !env.WAFFO_STORE_ID || !getWaffoEnvironment(env)) {
    return false;
  }

  const productIds = parseWaffoProductIds(env.WAFFO_PRODUCT_IDS);
  return TOP_UP_AMOUNTS.every((amount) => Boolean(productIds[amount]));
}

export function getEnabledTopUpProviders(env: WaffoEnv): TopUpProvider[] {
  return isWaffoEnabled(env) ? ['stripe', 'waffo'] : ['stripe'];
}

/**
 * 校验 Waffo webhook 签名并解析事件。必须传入未经 JSON 解析的原始 body。
 * 注意：Waffo 的验签公钥是平台级的（所有店铺共用），签名有效只说明事件来自 Waffo，
 * 不说明来自本店铺——调用方还必须核对 `event.storeId` 与 `event.mode`。
 */
export function verifyWaffoWebhook(
  payload: string,
  signature: string | null,
  environment: WaffoEnvironment,
): WebhookEvent<WebhookEventData> {
  return verifyWebhook<WebhookEventData>(payload, signature, { environment });
}

export function getWaffoClient(env: WaffoEnv): WaffoPancake {
  if (!env.WAFFO_MERCHANT_ID || !env.WAFFO_PRIVATE_KEY) {
    throw new Error('Waffo 未配置');
  }

  return new WaffoPancake({
    merchantId: env.WAFFO_MERCHANT_ID,
    privateKey: normalizeWaffoPrivateKey(env.WAFFO_PRIVATE_KEY),
  });
}
