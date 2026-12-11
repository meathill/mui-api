import { createSign, generateKeyPairSync } from 'node:crypto';
import { verifyWebhook } from '@waffo/pancake-ts';
import { describe, expect, it } from 'vitest';
import {
  getEnabledTopUpProviders,
  getWaffoEnvironment,
  getWaffoProductId,
  isWaffoEnabled,
  normalizeWaffoPrivateKey,
  parseWaffoProductIds,
  type WaffoEnv,
} from './waffo';

const PRODUCT_IDS = JSON.stringify({ 10: 'PROD_10', 20: 'PROD_20', 50: 'PROD_50' });

function createEnv(overrides: Partial<WaffoEnv> = {}): WaffoEnv {
  return {
    WAFFO_ENV: 'test',
    WAFFO_MERCHANT_ID: 'MER_test',
    WAFFO_PRIVATE_KEY: 'pem',
    WAFFO_PRODUCT_IDS: PRODUCT_IDS,
    WAFFO_STORE_ID: 'STO_test',
    ...overrides,
  };
}

describe('parseWaffoProductIds', () => {
  it('解析三档商品 ID', () => {
    expect(parseWaffoProductIds(PRODUCT_IDS)).toEqual({ 10: 'PROD_10', 20: 'PROD_20', 50: 'PROD_50' });
  });

  it('空值、非法 JSON、非对象一律返回空映射', () => {
    expect(parseWaffoProductIds(undefined)).toEqual({});
    expect(parseWaffoProductIds('')).toEqual({});
    expect(parseWaffoProductIds('{oops')).toEqual({});
    expect(parseWaffoProductIds('[]')).toEqual({});
    expect(parseWaffoProductIds('"x"')).toEqual({});
    expect(parseWaffoProductIds('null')).toEqual({});
  });

  it('忽略未知档位和非字符串、空白的值', () => {
    expect(parseWaffoProductIds(JSON.stringify({ 5: 'PROD_5', 10: 'PROD_10', 20: 20, 50: '  ' }))).toEqual({
      10: 'PROD_10',
    });
  });
});

describe('getWaffoProductId', () => {
  it('返回对应档位的商品 ID，缺失档位返回 null', () => {
    expect(getWaffoProductId(createEnv(), 20)).toBe('PROD_20');
    expect(getWaffoProductId(createEnv({ WAFFO_PRODUCT_IDS: JSON.stringify({ 10: 'PROD_10' }) }), 50)).toBeNull();
  });
});

describe('getWaffoEnvironment', () => {
  it('仅接受 test / prod', () => {
    expect(getWaffoEnvironment(createEnv({ WAFFO_ENV: 'test' }))).toBe('test');
    expect(getWaffoEnvironment(createEnv({ WAFFO_ENV: 'prod' }))).toBe('prod');
    expect(getWaffoEnvironment(createEnv({ WAFFO_ENV: 'production' }))).toBeNull();
    expect(getWaffoEnvironment(createEnv({ WAFFO_ENV: undefined }))).toBeNull();
  });
});

describe('isWaffoEnabled / getEnabledTopUpProviders', () => {
  it('配置齐全时启用 Waffo', () => {
    expect(isWaffoEnabled(createEnv())).toBe(true);
    expect(getEnabledTopUpProviders(createEnv())).toEqual(['stripe', 'waffo']);
  });

  it.each([
    ['缺商户 ID', { WAFFO_MERCHANT_ID: undefined }],
    ['缺私钥', { WAFFO_PRIVATE_KEY: '' }],
    ['缺店铺 ID', { WAFFO_STORE_ID: undefined }],
    ['环境非法', { WAFFO_ENV: 'staging' }],
    ['商品映射为空', { WAFFO_PRODUCT_IDS: '' }],
    ['缺少某一档商品', { WAFFO_PRODUCT_IDS: JSON.stringify({ 10: 'PROD_10', 20: 'PROD_20' }) }],
  ] as const)('%s 时只保留 Stripe', (_name, overrides) => {
    const env = createEnv(overrides);
    expect(isWaffoEnabled(env)).toBe(false);
    expect(getEnabledTopUpProviders(env)).toEqual(['stripe']);
  });
});

describe('normalizeWaffoPrivateKey', () => {
  const pem = '-----BEGIN PRIVATE KEY-----\nAAAA\nBBBB\n-----END PRIVATE KEY-----';

  it('原样保留真实换行的 PEM', () => {
    expect(normalizeWaffoPrivateKey(pem)).toBe(pem);
  });

  it('把字面量 \\n 还原为换行', () => {
    expect(normalizeWaffoPrivateKey(pem.replaceAll('\n', '\\n'))).toBe(pem);
  });

  it('去掉首尾引号', () => {
    expect(normalizeWaffoPrivateKey(`"${pem.replaceAll('\n', '\\n')}"`)).toBe(pem);
  });

  it('解码整段 PEM 的 base64', () => {
    expect(normalizeWaffoPrivateKey(btoa(pem))).toBe(pem);
  });

  it('不是 PEM 也不是合法 base64 时保持原值', () => {
    expect(normalizeWaffoPrivateKey('not a key!')).toBe('not a key!');
  });
});

describe('verifyWebhook 签名格式（SDK 契约）', () => {
  it('t.payload 的 RSA-SHA256 签名可被 SDK 验证，篡改 body 后失败', () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const body = JSON.stringify({ eventType: 'order.completed' });
    const timestamp = String(Date.now());
    const signer = createSign('RSA-SHA256');
    signer.update(`${timestamp}.${body}`);
    const signature = `t=${timestamp},v1=${signer.sign(privateKey, 'base64')}`;
    const pem = publicKey.export({ format: 'pem', type: 'spki' }).toString();

    expect(verifyWebhook(body, signature, { publicKey: pem })).toEqual({ eventType: 'order.completed' });
    expect(() => verifyWebhook(`${body} `, signature, { publicKey: pem })).toThrow();
  });
});
