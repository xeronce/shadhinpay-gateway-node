import { ShadhinpayGatewayError } from './errors';
import type { WebhookPayload } from './types';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function timingSafeEqualString(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function normalizeBody(body: string | Uint8Array | null | undefined): string {
  if (body == null) {
    return '';
  }
  if (typeof body === 'string') {
    return body;
  }
  return decoder.decode(body);
}

/**
 * Verify a ShadhinPay webhook signature (HMAC-SHA256 with replay protection).
 *
 * Uses Web Crypto (`globalThis.crypto.subtle`), so it works in Node.js 18+,
 * Next.js Edge, Cloudflare Workers, Shopify Oxygen (Hydrogen), Bun, and Deno.
 *
 * @param body Raw HTTP request body string or bytes
 * @param header The `X-ShadhinPay-Signature` header value (`t=<unix>,v1=<hex>`)
 * @param secret Webhook signing secret
 * @param toleranceSeconds Timestamp tolerance in seconds (default: 300)
 */
export async function verifyWebhookSignature(
  body: string | Uint8Array | null | undefined,
  header: string | null | undefined,
  secret: string | null | undefined,
  toleranceSeconds = 300
): Promise<boolean> {
  if (!header || !secret) {
    return false;
  }

  let timestamp: number | null = null;
  const signatures: string[] = [];

  for (const part of header.split(',')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex === -1) {
      continue;
    }
    const key = part.slice(0, eqIndex).trim();
    const val = part.slice(eqIndex + 1).trim();

    if (key === 't') {
      const parsed = Number.parseInt(val, 10);
      if (Number.isFinite(parsed)) {
        timestamp = parsed;
      }
    } else if (key === 'v1' && val.length > 0) {
      signatures.push(val);
    }
  }

  if (timestamp === null || signatures.length === 0) {
    return false;
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSeconds - timestamp) > toleranceSeconds) {
    return false;
  }

  const rawBody = normalizeBody(body);
  const cryptoSubtle = globalThis.crypto?.subtle;
  if (!cryptoSubtle) {
    throw new ShadhinpayGatewayError(
      'Web Crypto API (crypto.subtle) is not available in this runtime'
    );
  }

  const key = await cryptoSubtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const mac = await cryptoSubtle.sign(
    'HMAC',
    key,
    encoder.encode(`${timestamp}.${rawBody}`)
  );
  const expected = toHex(mac);

  for (const sig of signatures) {
    if (timingSafeEqualString(expected, sig)) {
      return true;
    }
  }

  return false;
}

/**
 * Verify webhook signature (when a secret is provided) and parse the JSON payload.
 * Throws {@link ShadhinpayGatewayError} with status 400 on invalid signature or malformed JSON.
 */
export async function parseWebhookEvent<T = Record<string, unknown>>(
  body: string | Uint8Array,
  header: string | null | undefined,
  secret?: string | null,
  toleranceSeconds = 300
): Promise<WebhookPayload<T>> {
  if (secret) {
    const valid = await verifyWebhookSignature(body, header, secret, toleranceSeconds);
    if (!valid) {
      throw new ShadhinpayGatewayError('Invalid ShadhinPay webhook signature', 400);
    }
  }

  const rawBody = normalizeBody(body);
  try {
    return JSON.parse(rawBody) as WebhookPayload<T>;
  } catch {
    throw new ShadhinpayGatewayError('Invalid ShadhinPay webhook JSON payload', 400, rawBody);
  }
}
