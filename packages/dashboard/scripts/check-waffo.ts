/**
 * 检查 Waffo Pancake 接入：列出店铺下的一次性商品，帮助确认 $10 / $20 / $50 三档的商品 ID，
 * 并可选地创建一个 test 模式结账链接。
 *
 * 用法（packages/dashboard 目录下）：
 *   node --env-file=.env scripts/check-waffo.ts
 *   node --env-file=.env scripts/check-waffo.ts --checkout PROD_xxx
 *
 * 密钥只从环境变量 WAFFO_MERCHANT_ID / WAFFO_PRIVATE_KEY 读取，脚本不接触 .env 文件本身，
 * 也不会打印任何密钥内容。
 */

import { WaffoPancake } from '@waffo/pancake-ts';

interface ProductRow {
  id: string;
  name: string;
  prices: Array<{ currency: string; priceInfo: { amount: string; taxCategory: string } }>;
  status: string;
}

async function main() {
  const merchantId = process.env.WAFFO_MERCHANT_ID;
  const privateKey = process.env.WAFFO_PRIVATE_KEY;
  const storeId = process.env.WAFFO_STORE_ID;

  const missing = [
    !merchantId && 'WAFFO_MERCHANT_ID',
    !privateKey && 'WAFFO_PRIVATE_KEY',
    !storeId && 'WAFFO_STORE_ID',
  ].filter(Boolean);
  if (missing.length > 0 || !merchantId || !privateKey || !storeId) {
    console.error(`✗ 缺少环境变量：${missing.join(', ')}。请运行：`);
    console.error('    node --env-file=.env scripts/check-waffo.ts');
    process.exit(1);
  }

  // SDK 会自动规整 PEM（转义换行、纯 base64 等），构造时密钥无效会直接抛错
  const client = new WaffoPancake({ merchantId, privateKey });

  const checkoutIndex = process.argv.indexOf('--checkout');
  const checkoutProductId = checkoutIndex >= 0 ? process.argv[checkoutIndex + 1] : null;

  console.log(`\n=== 店铺 ${storeId} 的一次性商品 ===`);
  const result = await client.graphql.query<{ onetimeProducts: ProductRow[] }>({
    query: `query ($storeId: String!) {
      onetimeProducts(storeId: $storeId, limit: 50) {
        id name status prices { currency priceInfo { amount taxCategory } }
      }
    }`,
    variables: { storeId },
  });

  if (result.errors?.length) {
    console.error('GraphQL 错误：', JSON.stringify(result.errors));
  }

  const products = result.data?.onetimeProducts ?? [];
  console.log(`共 ${products.length} 个商品`);
  for (const product of products) {
    const prices = product.prices.map((p) => `${p.currency} ${p.priceInfo.amount}(${p.priceInfo.taxCategory})`);
    console.log(`- ${product.id}  [${product.status}]  ${product.name}  ${prices.join(' | ')}`);
  }

  if (checkoutProductId) {
    console.log(`\n=== 为 ${checkoutProductId} 创建测试结账链接 ===`);
    // 参数与 lib/top-up-service/waffo.ts 的 createWaffoTopUpCheckout 保持一致，用来验证真实 API 接受这些字段
    const externalId = crypto.randomUUID();
    const session = await client.checkout.authenticated.create({
      productId: checkoutProductId,
      currency: 'USD',
      buyerIdentity: 'check-waffo-script',
      buyerEmail: 'check-waffo@example.com',
      orderMerchantExternalId: externalId,
      successUrl: `http://localhost:3035/app?topUp=success&provider=waffo&session_id=${externalId}`,
      expiresInSeconds: 3600,
      metadata: { sessionId: externalId, topUpAmount: '10', type: 'wallet_top_up', userId: 'check-waffo-script' },
    });
    console.log(`sessionId: ${session.sessionId}`);
    console.log(`expiresAt: ${session.expiresAt}`);
    // URL 片段 `#token=...` 是客户会话令牌，不打印，只展示不含片段的地址
    console.log(`checkoutUrl（已隐去 #token 片段）: ${session.checkoutUrl.split('#')[0]}`);
  }
}

main().catch((error) => {
  console.error('✗ 执行失败：', error instanceof Error ? error.message : error);
  if (error && typeof error === 'object' && 'errors' in error) {
    console.error(JSON.stringify((error as { errors: unknown }).errors));
  }
  process.exit(1);
});
