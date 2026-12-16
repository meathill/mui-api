import { getCloudflareContext } from '@opennextjs/cloudflare';
import { WebhookEventType } from '@waffo/pancake-ts';
import { NextResponse } from 'next/server';
import { fulfillWaffoOrderCompleted } from '@/lib/top-up-service/waffo';
import { getWaffoEnvironment, verifyWaffoWebhook } from '@/lib/waffo';

// POST /api/waffo/webhook — Waffo Pancake 事件入口。

// 状态码约定：签名/店铺/环境不符 → 400；入账出错或会话正在被处理 → 5xx（让 Waffo 重投）；

// 其余（含与充值无关的事件、已付款但校验不通过的订单）→ 200，避免无意义的重试。
export async function POST(request: Request) {
  try {
    const { env } = await getCloudflareContext({ async: true });
    const environment = getWaffoEnvironment(env);
    if (!environment || !env.WAFFO_STORE_ID) {
      return NextResponse.json({ error: 'Waffo 未配置' }, { status: 503 });
    }

    const signature = request.headers.get('x-waffo-signature');
    if (!signature) {
      return NextResponse.json({ error: '缺少 Waffo 签名' }, { status: 400 });
    }

    // 必须读原始文本：request.json() 重新序列化会让签名失效
    const payload = await request.text();

    let event: ReturnType<typeof verifyWaffoWebhook>;
    try {
      event = verifyWaffoWebhook(payload, signature, environment);
    } catch (error) {
      console.error('Waffo webhook 验签失败:', error instanceof Error ? error.message : error);
      return NextResponse.json({ error: 'Waffo 签名校验失败' }, { status: 400 });
    }

    // 验签公钥是平台级共用的：必须再核对店铺与环境，防止其它店铺的合法签名事件冒充
    if (event.storeId !== env.WAFFO_STORE_ID || event.mode !== environment) {
      console.error('Waffo webhook 店铺或环境不匹配:', { mode: event.mode, storeId: event.storeId });
      return NextResponse.json({ error: 'Waffo 店铺或环境不匹配' }, { status: 400 });
    }

    if (event.eventType !== WebhookEventType.OrderCompleted) {
      // 退款/拒付等只记录，不自动扣款（与 Stripe 流程一致，需人工处理）
      if (event.eventType.startsWith('refund.') || event.eventType.startsWith('chargeback.')) {
        console.warn('Waffo 收到需人工关注的事件:', { eventId: event.eventId, eventType: event.eventType });
      }
      return NextResponse.json({ received: true, ignored: true });
    }

    const result = await fulfillWaffoOrderCompleted(event);
    if (result.outcome === 'in_progress') {
      return NextResponse.json({ error: '充值正在处理中，请稍后重试' }, { status: 503 });
    }

    if (result.outcome === 'ignored' || result.outcome === 'rejected') {
      console.warn('Waffo webhook 未入账:', {
        eventId: event.eventId,
        orderId: event.data.orderId,
        outcome: result.outcome,
        reason: result.reason,
        sessionId: event.data.orderMerchantExternalId,
      });
    }

    return NextResponse.json({ received: true, outcome: result.outcome });
  } catch (error) {
    console.error('POST /api/waffo/webhook 错误:', error);
    return NextResponse.json({ error: 'Webhook 处理失败' }, { status: 500 });
  }
}
