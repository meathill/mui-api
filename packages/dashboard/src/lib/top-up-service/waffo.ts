import { getCloudflareContext } from '@opennextjs/cloudflare';
import type { WebhookEvent } from '@waffo/pancake-ts';
import { and, eq } from 'drizzle-orm';
import { rechargeLogs } from '@/db/app-schema';
import { getDb } from '@/lib/db';
import { getKV } from '@/lib/kv';
import {
  deriveTopUpStatus,
  parseTopUpAmount,
  TOP_UP_AMOUNT_ERROR_MESSAGE,
  TOP_UP_CURRENCY,
  WAFFO_TOP_UP_SOURCE,
} from '@/lib/top-up';
import { getWaffoClient, getWaffoProductId, isWaffoEnabled } from '@/lib/waffo';
import { addWalletBalance, getWallet } from '@/lib/wallet-do';
import { ensureUserRecord } from './db';
import type { CreateTopUpCheckoutResult, SessionUser, TopUpSessionStatusResult } from './types';
import { buildReturnUrl, resolveLocale, sendRechargeEmailIfConfigured } from './utils';
import {
  claimWaffoTopUpProcessing,
  findWaffoTopUpSession,
  insertWaffoTopUpSession,
  updateWaffoTopUpSession,
  type WaffoTopUpSessionRow,
} from './waffo-db';
import { fetchWaffoVerifiedPaymentForSession, type WaffoVerifiedPayment } from './waffo-reconcile';

export const WAFFO_DISABLED_MESSAGE = 'Waffo 支付暂未启用';
export const WAFFO_CHECKOUT_FAILED_MESSAGE = '创建 Waffo 支付失败，请稍后重试或选择其他支付方式';
export const WAFFO_SESSION_NOT_FOUND_MESSAGE = '充值会话不存在';
export const WAFFO_SESSION_FORBIDDEN_MESSAGE = '无权查看该充值会话';
// 结账会话有效期：超过后用户已无法在该链接上付款
const WAFFO_CHECKOUT_EXPIRES_IN_SECONDS = 3600;

export type WaffoFulfillOutcome =
  // 本次调用完成入账
  | { outcome: 'credited'; balanceAfter: number }
  // 此前已入账，重复投递，不再处理
  | { outcome: 'duplicate' }
  // 有其它调用正在处理同一会话，调用方应让 Waffo 稍后重试
  | { outcome: 'in_progress' }
  // 与本系统无关的订单（找不到对应充值会话）
  | { outcome: 'ignored'; reason: string }
  // 已付款但校验不通过，重试也不会好转；需要人工核对
  | { outcome: 'rejected'; reason: string };

export async function createWaffoTopUpCheckout(params: {
  amount: number;
  locale?: string;
  origin: string;
  user: SessionUser;
}): Promise<CreateTopUpCheckoutResult> {
  const amount = parseTopUpAmount(params.amount);
  if (!amount) {
    throw new Error(TOP_UP_AMOUNT_ERROR_MESSAGE);
  }

  const { env } = await getCloudflareContext({ async: true });
  if (!isWaffoEnabled(env)) {
    throw new Error(WAFFO_DISABLED_MESSAGE);
  }

  const productId = getWaffoProductId(env, amount);
  if (!productId) {
    throw new Error(WAFFO_DISABLED_MESSAGE);
  }

  const locale = resolveLocale(params.locale);
  const kv = await getKV();
  const wallet = await getWallet();
  // 与 Stripe 流程一致：创建结账前确保钱包用户存在，入账时不必再兜底建档
  await ensureUserRecord(kv, wallet, params.user.id, params.user.email);

  const sessionId = crypto.randomUUID();
  await insertWaffoTopUpSession({ amount, id: sessionId, userId: params.user.id });

  const successUrl = buildReturnUrl(params.origin, locale, '/app', {
    provider: 'waffo',
    session_id: sessionId,
    topUp: 'success',
  });

  try {
    const client = getWaffoClient(env);
    const checkout = await client.checkout.authenticated.create({
      productId,
      currency: TOP_UP_CURRENCY,
      buyerIdentity: params.user.id,
      buyerEmail: params.user.email,
      orderMerchantExternalId: sessionId,
      successUrl,
      expiresInSeconds: WAFFO_CHECKOUT_EXPIRES_IN_SECONDS,
      metadata: {
        sessionId,
        topUpAmount: String(amount),
        type: 'wallet_top_up',
        userEmail: params.user.email,
        userId: params.user.id,
      },
    });

    await updateWaffoTopUpSession(sessionId, { waffoSessionId: checkout.sessionId });

    return {
      sessionId,
      url: checkout.checkoutUrl,
    };
  } catch (error) {
    console.error('创建 Waffo 结账会话失败:', error);
    // 没有把链接交给用户，不可能产生付款：标记为 cancelled（不可被 webhook 重新 claim）
    await updateWaffoTopUpSession(sessionId, {
      lastError: error instanceof Error ? error.message : String(error),
      status: 'cancelled',
    }).catch((updateError) => console.error('回写 Waffo 充值会话失败状态出错:', updateError));
    throw new Error(WAFFO_CHECKOUT_FAILED_MESSAGE);
  }
}

export async function getWaffoTopUpSessionStatus(params: {
  sessionId: string;
  userId: string;
}): Promise<TopUpSessionStatusResult> {
  let row = await findWaffoTopUpSession(params.sessionId);
  if (!row) {
    throw new Error(WAFFO_SESSION_NOT_FOUND_MESSAGE);
  }

  if (row.userId !== params.userId) {
    throw new Error(WAFFO_SESSION_FORBIDDEN_MESSAGE);
  }

  if (row.status === 'created' || row.status === 'failed') {
    const reconciled = await reconcileWaffoTopUpSession(row);
    if (reconciled) {
      row = reconciled;
    }
  }

  return {
    amount: row.amount,
    balanceAfter: row.balanceAfter ?? null,
    paymentStatus: row.status === 'credited' ? 'paid' : null,
    sessionId: row.id,
    status: deriveTopUpStatus({
      checkoutStatus: null,
      localStatus: row.status,
      paymentStatus: null,
    }),
  };
}

function toCents(value: string | number | null | undefined): number | null {
  if (value === undefined || value === null) {
    return null;
  }

  if (typeof value === 'string' && value.trim() === '') {
    return null;
  }

  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed * 100) : null;
}

// 校验订单金额与档位一致。Waffo 是 MoR，可能在商品价格之外加收税费，
// 所以只要「税前小计」或「含税总额」之一等于档位金额即可。入账金额始终取自本地会话行。
function matchesTierAmount(candidates: Array<string | number | null | undefined>, amount: number): boolean {
  const expected = Math.round(amount * 100);
  return candidates.some((candidate) => toCents(candidate) === expected);
}

async function reconcileWaffoTopUpSession(row: WaffoTopUpSessionRow): Promise<WaffoTopUpSessionRow | null> {
  try {
    const { env } = await getCloudflareContext({ async: true });
    if (!isWaffoEnabled(env) || !env.WAFFO_STORE_ID) {
      return null;
    }

    const client = getWaffoClient(env);
    if (!client) {
      return null;
    }

    const verified = await fetchWaffoVerifiedPaymentForSession({
      client,
      row,
      storeId: env.WAFFO_STORE_ID,
    });
    if (!verified) {
      return null;
    }

    await creditWaffoTopUpSession(row, verified);
    return (await findWaffoTopUpSession(row.id)) ?? null;
  } catch (error) {
    console.warn(`Waffo 主动对账失败（会话 ${row.id}）:`, error);
    return null;
  }
}

// 共享入账路径：校验 → 原子 claim → 流水幂等检查 → 加余额 → 记流水 → 标记 credited → 发邮件。
// Webhook 与回跳主动查单共用此路径，依靠 D1 原子 claim 与 recharge_logs 唯一索引防止重复入账。
async function creditWaffoTopUpSession(
  row: WaffoTopUpSessionRow,
  payment: WaffoVerifiedPayment,
): Promise<WaffoFulfillOutcome> {
  if (row.status === 'credited') {
    return { outcome: 'duplicate' };
  }

  const { id: rowId } = row;
  async function reject(reason: string): Promise<WaffoFulfillOutcome> {
    console.error(`Waffo 充值校验失败（会话 ${rowId}，订单 ${payment.orderId}）：${reason}`);
    await updateWaffoTopUpSession(rowId, { lastError: reason, status: 'failed' });
    return { outcome: 'rejected', reason };
  }

  if (payment.buyerIdentity !== row.userId) {
    return reject('买家身份与充值会话用户不一致');
  }

  if ((payment.currency ?? '').toUpperCase() !== row.currency) {
    return reject('币种校验失败');
  }

  const paymentId = payment.paymentId;
  if (!paymentId) {
    return reject('事件缺少 paymentId');
  }

  if (payment.paymentStatus && payment.paymentStatus !== 'succeeded') {
    return reject(`支付状态不是 succeeded：${payment.paymentStatus}`);
  }

  if (!matchesTierAmount(payment.amountCandidates, row.amount)) {
    return reject('订单金额与充值档位不一致');
  }

  const { env } = await getCloudflareContext({ async: true });
  const db = await getDb();
  const kv = await getKV();

  const claimed = await claimWaffoTopUpProcessing({ id: row.id, paymentId, waffoOrderId: payment.orderId });
  if (!claimed) {
    const latest = await findWaffoTopUpSession(row.id);
    return latest?.status === 'credited' ? { outcome: 'duplicate' } : { outcome: 'in_progress' };
  }

  try {
    const existingRecharge = await db.query.rechargeLogs.findFirst({
      where: and(eq(rechargeLogs.source, WAFFO_TOP_UP_SOURCE), eq(rechargeLogs.sourceId, paymentId)),
    });

    if (existingRecharge) {
      await updateWaffoTopUpSession(row.id, {
        balanceAfter: existingRecharge.balanceAfter ?? null,
        completedAt: new Date(),
        status: 'credited',
      });
      return { outcome: 'duplicate' };
    }

    await ensureUserRecord(kv, env.WALLET, row.userId, payment.userEmail);
    const { data: walletData } = await addWalletBalance(env.WALLET, row.userId, row.amount);
    const newBalance = walletData.balance;

    await db.insert(rechargeLogs).values({
      id: crypto.randomUUID(),
      userId: row.userId,
      operatorId: null,
      amount: row.amount,
      balanceAfter: newBalance,
      source: WAFFO_TOP_UP_SOURCE,
      sourceId: paymentId,
      note: 'Waffo Pancake 自动充值',
    });

    await updateWaffoTopUpSession(row.id, {
      balanceAfter: newBalance,
      completedAt: new Date(),
      lastError: null,
      status: 'credited',
    });

    // 邮件只是通知：失败不应让 webhook 报错（钱已入账，重投只会得到 duplicate）
    await sendRechargeEmailIfConfigured(payment.userEmail, row.amount, newBalance).catch((error) =>
      console.error('Waffo 充值成功邮件发送失败:', error),
    );

    return { outcome: 'credited', balanceAfter: newBalance };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Waffo 充值处理失败';
    await updateWaffoTopUpSession(row.id, { lastError: message, status: 'failed' }).catch((updateError) =>
      console.error('回写 Waffo 充值失败状态出错:', updateError),
    );
    throw error;
  }
}

// 处理 `order.completed`：校验 → 原子 claim → 加余额 → 记流水 → 标记 credited → 发邮件。
// 调用方需先完成验签，并确认 mode / storeId 与本环境一致。
// 抛出的错误视为可重试（路由应返回 5xx 让 Waffo 重投）。
export async function fulfillWaffoOrderCompleted(event: WebhookEvent): Promise<WaffoFulfillOutcome> {
  const data = event.data;
  const sessionId = data.orderMerchantExternalId;
  if (!sessionId) {
    return { outcome: 'ignored', reason: '订单没有 orderMerchantExternalId' };
  }

  const row = await findWaffoTopUpSession(sessionId);
  if (!row) {
    return { outcome: 'ignored', reason: '找不到对应的充值会话' };
  }

  return creditWaffoTopUpSession(row, {
    amountCandidates: [data.listPrice?.subtotal, data.listPrice?.total, data.subtotal, data.total],
    buyerIdentity: data.merchantProvidedBuyerIdentity,
    currency: data.currency,
    orderId: data.orderId,
    paymentId: data.paymentId,
    paymentStatus: data.paymentStatus,
    userEmail: data.orderMetadata?.userEmail ?? data.buyerEmail ?? '',
  });
}
