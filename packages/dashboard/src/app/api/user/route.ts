import { getCloudflareContext } from '@opennextjs/cloudflare';
import { connection, NextResponse } from 'next/server';
import { getFreeQuotaStatus, getGlobalConfig, getKV, getUserData } from '@/lib/kv';
import { withTiming } from '@/lib/request-timing';
import { getSession } from '@/lib/session';
import { getEnabledTopUpProviders } from '@/lib/waffo';

/**
 * GET /api/user — 获取当前登录用户的信息（余额、并发等）
 */
export async function GET() {
  await connection();

  return withTiming('GET /api/user', async () => {
    try {
      const { user } = await getSession();
      if (!user) {
        return NextResponse.json({ error: '未登录' }, { status: 401 });
      }

      const kv = await getKV();
      const { env } = await getCloudflareContext({ async: true });
      const [{ data, metadata }, globalConfig] = await Promise.all([getUserData(kv, user.id), getGlobalConfig(kv)]);

      return NextResponse.json({
        user: {
          userId: user.id,
          email: user.email,
          balance: data?.balance ?? 0,
          concurrency: data?.concurrency ?? 0,
          freeQuota: getFreeQuotaStatus(globalConfig, data),
          isSuspended: data?.isSuspended ?? false,
          maxConcurrency: metadata?.maxConcurrency ?? 3,
          createdAt: metadata?.createdAt ?? null,
          // 前端据此决定充值时展示哪些支付方式；Waffo 配置不全时只有 stripe
          topUpProviders: getEnabledTopUpProviders(env),
        },
      });
    } catch (error) {
      console.error('GET /api/user 错误:', error);
      return NextResponse.json({ error: '服务器内部错误' }, { status: 500 });
    }
  });
}
