export interface ShadhinpayGatewayConfig {
  /** ShadhinPay Client ID (defaults to SHADHINPAY_GATEWAY_CLIENT_ID) */
  clientId?: string;
  /** ShadhinPay Business ID (defaults to SHADHINPAY_GATEWAY_BUSINESS_ID) */
  businessId?: string;
  /** ShadhinPay X-Api-Key access key (defaults to SHADHINPAY_GATEWAY_API_KEY) */
  apiKey?: string;
  /** Webhook signing secret (defaults to SHADHINPAY_GATEWAY_WEBHOOK_SECRET) */
  webhookSecret?: string;
  /** API base URL (defaults to SHADHINPAY_GATEWAY_BASE_URL or https://request.shadhinpay.com) */
  baseUrl?: string;
  /** Request timeout in milliseconds (default: 30000) */
  timeoutMs?: number;
  /** Optional custom fetch implementation (defaults to globalThis.fetch) */
  fetch?: typeof globalThis.fetch;
}

export interface CreatePaymentParams {
  amount: number | string;
  currency?: string;
  merchantTxnId: string;
  callbackUrl: string;
  customerPhone?: string;
  customerEmail?: string;
  customerName?: string;
  description?: string;
  idempotency_key?: string;
  'X-Idempotency-Key'?: string;
  [key: string]: unknown;
}

export interface RefundPaymentParams {
  amount: number | string;
  reason?: string;
  merchantRef?: string;
  idempotency_key?: string;
  'X-Idempotency-Key'?: string;
  [key: string]: unknown;
}

export interface ApiResponse<T = Record<string, unknown>> {
  success?: boolean;
  message?: string;
  data?: T;
  [key: string]: unknown;
}

export interface PaymentCreateData {
  paymentId?: string;
  paymentUrl?: string;
  status?: string;
  [key: string]: unknown;
}

export interface PaymentVerifyData {
  paymentId?: string;
  merchantTxnId?: string;
  status?: string;
  amount?: number | string;
  currency?: string;
  [key: string]: unknown;
}

export interface RefundCreateData {
  refundId?: string;
  paymentId?: string;
  status?: string;
  amount?: number | string;
  [key: string]: unknown;
}

export interface WebhookPayload<T = Record<string, unknown>> {
  eventType?: string;
  data?: T;
  [key: string]: unknown;
}
