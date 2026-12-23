import { ShadhinpayGatewayError } from './errors';
import type {
  ApiResponse,
  CreatePaymentParams,
  PaymentCreateData,
  PaymentVerifyData,
  RefundCreateData,
  RefundPaymentParams,
  ShadhinpayGatewayConfig,
  WebhookPayload,
} from './types';
import { parseWebhookEvent, verifyWebhookSignature } from './webhook';

const DEFAULT_BASE_URL = 'https://request.shadhinpay.com';
const DEFAULT_TIMEOUT_MS = 30_000;

function readEnv(key: string): string | undefined {
  if (typeof process !== 'undefined' && process?.env) {
    return process.env[key];
  }
  return undefined;
}

function generateIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `sp_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
}

export class ShadhinpayGateway {
  private readonly baseUrl: string;
  private readonly clientId: string;
  private readonly businessId: string;
  private readonly apiKey: string;
  private readonly webhookSecret: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof globalThis.fetch;

  constructor(config: ShadhinpayGatewayConfig = {}) {
    const rawBaseUrl =
      config.baseUrl ?? readEnv('SHADHINPAY_GATEWAY_BASE_URL') ?? DEFAULT_BASE_URL;

    this.baseUrl = rawBaseUrl.replace(/\/+$/, '');
    this.clientId = config.clientId ?? readEnv('SHADHINPAY_GATEWAY_CLIENT_ID') ?? '';
    this.businessId = config.businessId ?? readEnv('SHADHINPAY_GATEWAY_BUSINESS_ID') ?? '';
    this.apiKey = config.apiKey ?? readEnv('SHADHINPAY_GATEWAY_API_KEY') ?? '';
    this.webhookSecret =
      config.webhookSecret ?? readEnv('SHADHINPAY_GATEWAY_WEBHOOK_SECRET') ?? '';
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = config.fetch ?? globalThis.fetch;

    if (typeof this.fetchImpl !== 'function') {
      throw new ShadhinpayGatewayError(
        'Fetch API is not available. Use Node.js 18+ or pass a custom fetch implementation in config.'
      );
    }
  }

  private buildHeaders(extra?: Record<string, string>): Record<string, string> {
    return {
      'Client-Id': this.clientId,
      'Business-Id': this.businessId,
      'X-Api-Key': this.apiKey,
      Accept: 'application/json',
      ...extra,
    };
  }

  private async request<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: Record<string, unknown>,
    extraHeaders?: Record<string, string>
  ): Promise<ApiResponse<T>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const headers = this.buildHeaders(
        method === 'POST'
          ? { 'Content-Type': 'application/json', ...extraHeaders }
          : extraHeaders
      );

      const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
        signal: controller.signal,
      });

      const responseText = await response.text();

      if (!response.ok) {
        throw new ShadhinpayGatewayError(
          `ShadhinpayGateway API Error: ${responseText}`,
          response.status,
          responseText
        );
      }

      if (!responseText) {
        return {} as ApiResponse<T>;
      }

      try {
        return JSON.parse(responseText) as ApiResponse<T>;
      } catch {
        throw new ShadhinpayGatewayError(
          `ShadhinpayGateway returned invalid JSON: ${responseText}`,
          response.status,
          responseText
        );
      }
    } catch (error) {
      if (error instanceof ShadhinpayGatewayError) {
        throw error;
      }
      if (error instanceof Error && error.name === 'AbortError') {
        throw new ShadhinpayGatewayError(
          `ShadhinpayGateway request timed out after ${this.timeoutMs}ms`,
          408
        );
      }
      throw new ShadhinpayGatewayError(
        `ShadhinpayGateway network error: ${error instanceof Error ? error.message : String(error)}`
      );
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Create a payment and get the hosted checkout `paymentUrl`.
   *
   * `POST /api/v1/payment/create`
   */
  async pay(
    params: CreatePaymentParams,
    idempotencyKey?: string
  ): Promise<ApiResponse<PaymentCreateData>> {
    const {
      idempotency_key: bodyIdempotencyKey,
      'X-Idempotency-Key': headerIdempotencyKey,
      ...payload
    } = params;

    const resolvedKey =
      idempotencyKey ?? bodyIdempotencyKey ?? headerIdempotencyKey ?? generateIdempotencyKey();

    return this.request<PaymentCreateData>('POST', '/api/v1/payment/create', payload, {
      'X-Idempotency-Key': resolvedKey,
    });
  }

  /**
   * Verify payment status by `paymentId`.
   *
   * `GET /api/v1/payment/{paymentId}`
   */
  async verify(paymentId: string): Promise<ApiResponse<PaymentVerifyData>> {
    return this.request<PaymentVerifyData>(
      'GET',
      `/api/v1/payment/${encodeURIComponent(paymentId)}`
    );
  }

  /**
   * Request a refund for a completed payment.
   *
   * `POST /api/v1/payment/{paymentId}/refund/create`
   */
  async refund(
    paymentId: string,
    params: RefundPaymentParams,
    idempotencyKey?: string
  ): Promise<ApiResponse<RefundCreateData>> {
    const {
      idempotency_key: bodyIdempotencyKey,
      'X-Idempotency-Key': headerIdempotencyKey,
      ...payload
    } = params;

    const resolvedKey =
      idempotencyKey ?? bodyIdempotencyKey ?? headerIdempotencyKey ?? generateIdempotencyKey();

    return this.request<RefundCreateData>(
      'POST',
      `/api/v1/payment/${encodeURIComponent(paymentId)}/refund/create`,
      payload,
      { 'X-Idempotency-Key': resolvedKey }
    );
  }

  /**
   * Verify webhook signature (`X-ShadhinPay-Signature`).
   * Uses the instance's configured `webhookSecret` if `secret` is omitted.
   */
  async verifyWebhookSignature(
    body: string | Uint8Array | null | undefined,
    header: string | null | undefined,
    secret?: string,
    toleranceSeconds = 300
  ): Promise<boolean> {
    return verifyWebhookSignature(body, header, secret ?? this.webhookSecret, toleranceSeconds);
  }

  /**
   * Verify webhook signature (if a secret is configured) and parse the JSON event payload.
   */
  async parseWebhookEvent<T = Record<string, unknown>>(
    body: string | Uint8Array,
    header: string | null | undefined,
    secret?: string,
    toleranceSeconds = 300
  ): Promise<WebhookPayload<T>> {
    return parseWebhookEvent<T>(body, header, secret ?? this.webhookSecret, toleranceSeconds);
  }
}
