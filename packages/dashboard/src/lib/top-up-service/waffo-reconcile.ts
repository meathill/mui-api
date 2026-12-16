import type { WaffoPancake } from '@waffo/pancake-ts';
import type { WaffoTopUpSessionRow } from './waffo-db';

interface WaffoGraphqlOnetimeOrder {
  buyerEmail?: string;
  currency?: string;
  id: string;
  metadata?: string | Record<string, string> | null;
  orderMerchantExternalId?: string | null;
  priceSnapshot?: {
    currency?: string;
    subtotal?: number | string | null;
    total?: number | string | null;
  } | null;
  status?: string;
}

interface WaffoGraphqlPayment {
  id: string;
  orderId?: string;
  orderMerchantExternalId?: string | null;
  snapshotAmountDetails?: {
    currency?: string;
    listTotal?: number | string | null;
    subtotal?: number | string | null;
    total?: number | string | null;
  } | null;
  status?: string;
}

export interface WaffoVerifiedPayment {
  amountCandidates: Array<string | number | null | undefined>;
  buyerIdentity?: string;
  currency?: string;
  orderId: string;
  paymentId?: string;
  paymentStatus?: string;
  userEmail: string;
}

const RECONCILE_WAFFO_TOPUP_QUERY = `
  query ReconcileWaffoTopUp($storeId: String!, $ref: String!) {
    onetimeOrders(storeId: $storeId, filter: { orderMerchantExternalId: { eq: $ref } }, limit: 10) {
      id
      buyerEmail
      currency
      status
      metadata
      orderMerchantExternalId
      priceSnapshot {
        currency
        subtotal
        total
      }
    }
    payments(filter: { orderMerchantExternalId: { eq: $ref } }, limit: 10) {
      id
      orderId
      status
      orderMerchantExternalId
      snapshotAmountDetails {
        currency
        subtotal
        listTotal
        total
      }
    }
  }
`;

function parseOrderMetadata(raw: WaffoGraphqlOnetimeOrder['metadata']): Record<string, string> {
  if (!raw) {
    return {};
  }

  if (typeof raw === 'object') {
    return raw;
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, string>;
    }
  } catch {
    // 非法 JSON 元数据直接视为空对象，交给后续身份校验拦截
  }

  return {};
}

// 通过 Waffo GraphQL 按 orderMerchantExternalId 主动查单，供回跳轮询在 webhook 漏送/延迟时兜底入账。
export async function fetchWaffoVerifiedPaymentForSession(params: {
  client: WaffoPancake;
  row: WaffoTopUpSessionRow;
  storeId: string;
}): Promise<WaffoVerifiedPayment | null> {
  if (!params.client.graphql?.query) {
    return null;
  }

  const response = await params.client.graphql.query<{
    onetimeOrders?: WaffoGraphqlOnetimeOrder[];
    payments?: WaffoGraphqlPayment[];
  }>({
    query: RECONCILE_WAFFO_TOPUP_QUERY,
    variables: { ref: params.row.id, storeId: params.storeId },
  });

  if (response.errors && response.errors.length > 0) {
    throw new Error(response.errors.map((err) => err.message).join('; '));
  }

  const orders = response.data?.onetimeOrders ?? [];
  const payments = response.data?.payments ?? [];
  const completedOrder = orders.find((order) => order.status === 'completed');
  if (!completedOrder) {
    return null;
  }

  const succeededPayment = payments.find(
    (payment) => payment.status === 'succeeded' && (!payment.orderId || payment.orderId === completedOrder.id),
  );
  if (!succeededPayment) {
    return null;
  }

  const metadata = parseOrderMetadata(completedOrder.metadata);
  const amountDetails = succeededPayment.snapshotAmountDetails;
  const snapshot = completedOrder.priceSnapshot;

  return {
    amountCandidates: [
      amountDetails?.subtotal,
      amountDetails?.listTotal,
      amountDetails?.total,
      snapshot?.subtotal,
      snapshot?.total,
    ],
    buyerIdentity: metadata.userId,
    currency: amountDetails?.currency ?? completedOrder.currency ?? snapshot?.currency,
    orderId: completedOrder.id,
    paymentId: succeededPayment.id,
    paymentStatus: succeededPayment.status,
    userEmail: metadata.userEmail ?? completedOrder.buyerEmail ?? '',
  };
}
