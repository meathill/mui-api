import { getCloudflareContext } from '@opennextjs/cloudflare';
import { eq } from 'drizzle-orm';
import { waffoTopupSessions } from '@/db/app-schema';
import { getDb } from '@/lib/db';
import { TOP_UP_CURRENCY, TOP_UP_PROCESSING_STALE_SECONDS, type TopUpSessionState } from '@/lib/top-up';

export type WaffoTopUpSessionRow = typeof waffoTopupSessions.$inferSelect;

export async function insertWaffoTopUpSession(params: { amount: number; id: string; userId: string }): Promise<void> {
  const db = await getDb();

  await db.insert(waffoTopupSessions).values({
    id: params.id,
    userId: params.userId,
    amount: params.amount,
    currency: TOP_UP_CURRENCY,
    status: 'created',
  });
}

export async function findWaffoTopUpSession(id: string): Promise<WaffoTopUpSessionRow | undefined> {
  // 读主库：webhook 与轮询都可能紧跟在写入之后，避免读副本滞后
  const db = await getDb({ consistentReads: true });

  return db.query.waffoTopupSessions.findFirst({
    where: eq(waffoTopupSessions.id, id),
  });
}

export async function updateWaffoTopUpSession(
  id: string,
  patch: {
    balanceAfter?: number | null;
    completedAt?: Date | null;
    lastError?: string | null;
    paymentId?: string | null;
    status?: TopUpSessionState;
    waffoOrderId?: string | null;
    waffoSessionId?: string | null;
  },
): Promise<void> {
  const db = await getDb();

  await db
    .update(waffoTopupSessions)
    .set({
      balanceAfter: patch.balanceAfter,
      completedAt: patch.completedAt ?? undefined,
      lastError: patch.lastError,
      paymentId: patch.paymentId,
      status: patch.status,
      updatedAt: new Date(),
      waffoOrderId: patch.waffoOrderId,
      waffoSessionId: patch.waffoSessionId,
    })
    .where(eq(waffoTopupSessions.id, id));
}

/**
 * 原子地把会话从 created / failed（或超时残留的 processing）抢占为 processing，
 * 同时记录 Waffo 订单与支付 ID。返回 false 表示已被他人入账或正在处理。
 */
export async function claimWaffoTopUpProcessing(params: {
  id: string;
  paymentId: string;
  waffoOrderId: string;
}): Promise<boolean> {
  const { env } = await getCloudflareContext({ async: true });
  const result = await env.DB.prepare(
    `
      UPDATE waffo_topup_sessions
      SET status = 'processing',
          waffo_order_id = ?,
          payment_id = ?,
          updated_at = unixepoch(),
          last_error = NULL
      WHERE id = ?
        AND (
          status IN ('created', 'failed')
          OR (status = 'processing' AND updated_at <= unixepoch() - ?)
        )
    `,
  )
    .bind(params.waffoOrderId, params.paymentId, params.id, TOP_UP_PROCESSING_STALE_SECONDS)
    .run();

  return (result.meta?.changes ?? 0) > 0;
}
