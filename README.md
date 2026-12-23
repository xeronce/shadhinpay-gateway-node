# @xeronce/shadhinpay-gateway-node

Official Node.js & TypeScript server SDK for **ShadhinPay Payment Gateway**.

> [!IMPORTANT]
> **Server-side only.** Never import this package in browser/client code or expose `SHADHINPAY_GATEWAY_API_KEY` / `SHADHINPAY_GATEWAY_WEBHOOK_SECRET` with `NEXT_PUBLIC_` or `VITE_` prefixes.

Zero runtime dependencies — built on standard `fetch` and Web Crypto (`crypto.subtle`), so it works cleanly in **Node.js 18+**, **Next.js (App Router / Pages)**, **Express**, **NestJS**, **Shopify Hydrogen (Oxygen)**, **Cloudflare Workers**, **Bun**, and **Deno**.

---

## Installation

```bash
npm install @xeronce/shadhinpay-gateway-node
```

---

## Configuration

Add the following environment variables to your `.env` (or hosting provider environment settings):

```env
SHADHINPAY_GATEWAY_CLIENT_ID=your_client_id
SHADHINPAY_GATEWAY_BUSINESS_ID=your_business_id
SHADHINPAY_GATEWAY_API_KEY=your_x_api_key_access_key
SHADHINPAY_GATEWAY_WEBHOOK_SECRET=your_webhook_signing_secret_optional
SHADHINPAY_GATEWAY_BASE_URL=https://request.shadhinpay.com
```

Initialize the client (reads `process.env.SHADHINPAY_GATEWAY_*` automatically, or pass explicit config):

```ts
import { ShadhinpayGateway } from '@xeronce/shadhinpay-gateway-node';

// Reads from process.env automatically
const shadhinpay = new ShadhinpayGateway();

// Or pass config explicitly (recommended for Cloudflare Workers / Shopify Oxygen)
const shadhinpay = new ShadhinpayGateway({
  clientId: env.SHADHINPAY_GATEWAY_CLIENT_ID,
  businessId: env.SHADHINPAY_GATEWAY_BUSINESS_ID,
  apiKey: env.SHADHINPAY_GATEWAY_API_KEY,
  webhookSecret: env.SHADHINPAY_GATEWAY_WEBHOOK_SECRET,
  baseUrl: env.SHADHINPAY_GATEWAY_BASE_URL,
});
```

---

## Usage

### 1. Create a Payment

```ts
const response = await shadhinpay.pay({
  amount: 500.0,
  currency: 'BDT',
  merchantTxnId: `TXN-${Date.now()}`,
  callbackUrl: 'https://your-site.com/payment/callback',
  customerPhone: '01700000000',
  customerEmail: 'customer@example.com',
  description: 'Buying Premium Plan',
});

if (response.data?.paymentUrl) {
  // Redirect customer to response.data.paymentUrl
}
```

### 2. Verify a Payment

```ts
const response = await shadhinpay.verify(paymentId);

if (response.data?.status === 'COMPLETED') {
  // Mark order as paid
}
```

### 3. Refund a Payment

```ts
const response = await shadhinpay.refund(paymentId, {
  amount: 500.0,
  reason: 'Customer requested cancellation',
  merchantRef: `REF-${Date.now()}`,
});
```

### 4. Verify & Handle Webhooks

Always pass the **raw** request body string (before JSON parsing) and the `X-ShadhinPay-Signature` header:

```ts
const event = await shadhinpay.parseWebhookEvent(
  rawBody,
  request.headers.get('x-shadhinpay-signature')
);

if (event.eventType === 'PAYMENT.COMPLETED') {
  const { paymentId, merchantTxnId } = event.data ?? {};
  // Update your order status
}
```

Or check the signature directly:

```ts
const isValid = await shadhinpay.verifyWebhookSignature(
  rawBody,
  req.headers['x-shadhinpay-signature'] as string
);
```

---

## Framework Examples

### Next.js App Router (Webhook Route)

```ts
// app/api/shadhinpay/webhook/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { ShadhinpayGateway, ShadhinpayGatewayError } from '@xeronce/shadhinpay-gateway-node';

const shadhinpay = new ShadhinpayGateway();

export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    const signature = req.headers.get('x-shadhinpay-signature');
    const event = await shadhinpay.parseWebhookEvent(rawBody, signature);

    if (event.eventType === 'PAYMENT.COMPLETED') {
      // Update order in your database
    }

    return NextResponse.json({ received: true });
  } catch (err) {
    if (err instanceof ShadhinpayGatewayError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode || 400 });
    }
    return NextResponse.json({ error: 'Webhook error' }, { status: 500 });
  }
}
```

### Express.js (Webhook Route)

```ts
import express from 'express';
import { ShadhinpayGateway } from '@xeronce/shadhinpay-gateway-node';

const app = express();
const shadhinpay = new ShadhinpayGateway();

// Use express.raw() on the webhook route so signature verification gets the exact raw body
app.post('/shadhinpay/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  const isValid = await shadhinpay.verifyWebhookSignature(
    req.body,
    req.header('X-ShadhinPay-Signature')
  );

  if (!isValid) {
    return res.status(400).json({ error: 'Invalid signature' });
  }

  const payload = JSON.parse(req.body.toString('utf8'));
  // Handle payload.eventType === 'PAYMENT.COMPLETED'
  return res.json({ received: true });
});
```

### Headless Shopify (Next.js / Hydrogen)

For custom Shopify storefronts, create the ShadhinPay payment on your server, then create a paid order in Shopify via the **Shopify Admin GraphQL API** once `shadhinpay.verify(paymentId)` or the `PAYMENT.COMPLETED` webhook confirms payment:

```env
# ShadhinPay (server-side only)
SHADHINPAY_GATEWAY_CLIENT_ID=your_client_id
SHADHINPAY_GATEWAY_BUSINESS_ID=your_business_id
SHADHINPAY_GATEWAY_API_KEY=your_x_api_key_access_key
SHADHINPAY_GATEWAY_WEBHOOK_SECRET=your_webhook_signing_secret

# Shopify Admin API (server-side only)
SHOPIFY_STORE_DOMAIN=your-store.myshopify.com
SHOPIFY_ADMIN_ACCESS_TOKEN=shpat_xxxxxxxxxxxx
```

```ts
// After shadhinpay.verify(paymentId) confirms status === 'COMPLETED':
await fetch(`https://${process.env.SHOPIFY_STORE_DOMAIN}/admin/api/2025-01/graphql.json`, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'X-Shopify-Access-Token': process.env.SHOPIFY_ADMIN_ACCESS_TOKEN!,
  },
  body: JSON.stringify({
    query: `
      mutation orderCreate($order: OrderCreateOrderInput!) {
        orderCreate(order: $order) {
          order { id name }
          userErrors { field message }
        }
      }
    `,
    variables: {
      order: {
        currency: 'BDT',
        financialStatus: 'PAID',
        email: customerEmail,
        lineItems: [{ variantId: 'gid://shopify/ProductVariant/123456', quantity: 1 }],
        transactions: [
          {
            kind: 'SALE',
            status: 'SUCCESS',
            amountSet: { shopMoney: { amount: '500.00', currencyCode: 'BDT' } },
            gateway: 'ShadhinPay',
          },
        ],
      },
    },
  }),
});
```

---

## Publishing to npm

```bash
npm install
npm run typecheck
npm run build
npm publish --access public
```

## License

MIT — see [LICENSE](LICENSE).
