import { connection, type NextRequest, NextResponse } from 'next/server';
import { getSession } from '@/lib/session';
import { isInvalidTopUpSessionId, parseTopUpProvider } from '@/lib/top-up';
import { getTopUpSessionStatus } from '@/lib/top-up-service';
import { getWaffoTopUpSessionStatus } from '@/lib/top-up-service/waffo';

export async function GET(request: NextRequest) {
  await connection();

  try {
    const { user } = await getSession();
    if (!user) {
      return NextResponse.json({ error: '未登录' }, { status: 401 });
    }

    const sessionId = request.nextUrl.searchParams.get('sessionId');
    if (!sessionId) {
      return NextResponse.json({ error: '缺少 sessionId' }, { status: 400 });
    }

    if (isInvalidTopUpSessionId(sessionId)) {
      return NextResponse.json({ error: '无效的 sessionId' }, { status: 400 });
    }

    // provider 缺省为 stripe，兼容旧回跳链接
    const provider = parseTopUpProvider(request.nextUrl.searchParams.get('provider'));
    if (!provider) {
      return NextResponse.json({ error: '不支持的支付方式' }, { status: 400 });
    }

    const result =
      provider === 'waffo'
        ? await getWaffoTopUpSessionStatus({ sessionId, userId: user.id })
        : await getTopUpSessionStatus({ checkoutSessionId: sessionId, userId: user.id });

    return NextResponse.json(result);
  } catch (error) {
    console.error('GET /api/user/top-up/session 错误:', error);
    const message = error instanceof Error ? error.message : '服务器内部错误';
    const status = message === '充值会话不存在' ? 404 : message === '无权查看该充值会话' ? 403 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
