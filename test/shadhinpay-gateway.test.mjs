import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import {
  ShadhinpayGateway,
  ShadhinpayGatewayError,
  verifyWebhookSignature,
  parseWebhookEvent,
} from '../dist/index.js';

function signWebhook(body, secret, timestamp = Math.floor(Date.now() / 1000)) {
  const sig = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${body}`)
    .digest('hex');
  return `t=${timestamp},v1=${sig}`;
}

function mockFetch(handler) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    return handler(url, init);
  };
  fn.calls = calls;
  return fn;
}

test('pay() sends auth headers, auto X-Idempotency-Key, and strips idempotency_key from body', async () => {
  const fetchMock = mockFetch(async () =>
    new Response(
      JSON.stringify({
        success: true,
        data: { paymentId: 'PAY_123', paymentUrl: 'https://pay.shadhinpay.com/PAY_123' },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )
  );

  const client = new ShadhinpayGateway({
    clientId: 'cli_1',
    businessId: 'biz_1',
    apiKey: 'key_secret',
    baseUrl: 'https://request.shadhinpay.com/',
    fetch: fetchMock,
  });

  const res = await client.pay({
    amount: 500,
    currency: 'BDT',
    merchantTxnId: 'TXN-1',
    callbackUrl: 'https://merchant.test/cb',
    idempotency_key: 'idem-from-body',
  });

  assert.equal(res.data?.paymentId, 'PAY_123');
  assert.equal(fetchMock.calls.length, 1);

  const { url, init } = fetchMock.calls[0];
  assert.equal(url, 'https://request.shadhinpay.com/api/v1/payment/create');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers['Client-Id'], 'cli_1');
  assert.equal(init.headers['Business-Id'], 'biz_1');
  assert.equal(init.headers['X-Api-Key'], 'key_secret');
  assert.equal(init.headers['X-Idempotency-Key'], 'idem-from-body');

  const sentBody = JSON.parse(init.body);
  assert.equal(sentBody.amount, 500);
  assert.equal(sentBody.idempotency_key, undefined);
});

test('verify() calls GET /api/v1/payment/{paymentId}', async () => {
  const fetchMock = mockFetch(async () =>
    new Response(
      JSON.stringify({ success: true, data: { paymentId: 'PAY_99', status: 'COMPLETED' } }),
      { status: 200 }
    )
  );

  const client = new ShadhinpayGateway({
    clientId: 'cli_1',
    businessId: 'biz_1',
    apiKey: 'key_1',
    fetch: fetchMock,
  });

  const res = await client.verify('PAY_99');
  assert.equal(res.data?.status, 'COMPLETED');
  assert.equal(fetchMock.calls[0].url, 'https://request.shadhinpay.com/api/v1/payment/PAY_99');
  assert.equal(fetchMock.calls[0].init.method, 'GET');
});

test('refund() calls POST /api/v1/payment/{paymentId}/refund/create with explicit idempotency key', async () => {
  const fetchMock = mockFetch(async () =>
    new Response(
      JSON.stringify({ success: true, data: { refundId: 'REF_1', status: 'PENDING' } }),
      { status: 200 }
    )
  );

  const client = new ShadhinpayGateway({
    clientId: 'cli_1',
    businessId: 'biz_1',
    apiKey: 'key_1',
    fetch: fetchMock,
  });

  const res = await client.refund(
    'PAY_99',
    { amount: 250, reason: 'Customer request', merchantRef: 'REF-1' },
    'explicit-idem-key'
  );

  assert.equal(res.data?.refundId, 'REF_1');
  assert.equal(
    fetchMock.calls[0].url,
    'https://request.shadhinpay.com/api/v1/payment/PAY_99/refund/create'
  );
  assert.equal(fetchMock.calls[0].init.headers['X-Idempotency-Key'], 'explicit-idem-key');
});

test('non-2xx response throws ShadhinpayGatewayError with statusCode and responseBody', async () => {
  const fetchMock = mockFetch(async () =>
    new Response(JSON.stringify({ message: 'Unauthorized' }), { status: 401 })
  );

  const client = new ShadhinpayGateway({
    clientId: 'cli_1',
    businessId: 'biz_1',
    apiKey: 'bad_key',
    fetch: fetchMock,
  });

  await assert.rejects(
    () => client.verify('PAY_99'),
    (err) => {
      assert.ok(err instanceof ShadhinpayGatewayError);
      assert.equal(err.statusCode, 401);
      assert.match(err.responseBody, /Unauthorized/);
      return true;
    }
  );
});

test('verifyWebhookSignature() validates HMAC-SHA256, multiple v1 signatures, and replay tolerance', async () => {
  const secret = 'whsec_test_12345';
  const body = JSON.stringify({ eventType: 'PAYMENT.COMPLETED', data: { paymentId: 'PAY_1' } });
  const now = Math.floor(Date.now() / 1000);

  const validHeader = signWebhook(body, secret, now);
  assert.equal(await verifyWebhookSignature(body, validHeader, secret), true);

  // Multiple v1 signatures (e.g. during secret rotation)
  const validSigOnly = validHeader.split('v1=')[1];
  const rotatedHeader = `t=${now},v1=deadbeef,v1=${validSigOnly}`;
  assert.equal(await verifyWebhookSignature(body, rotatedHeader, secret), true);

  // Tampered body
  assert.equal(await verifyWebhookSignature(body + ' ', validHeader, secret), false);

  // Wrong secret
  assert.equal(await verifyWebhookSignature(body, validHeader, 'whsec_wrong'), false);

  // Expired timestamp (> 300s)
  const oldHeader = signWebhook(body, secret, now - 600);
  assert.equal(await verifyWebhookSignature(body, oldHeader, secret, 300), false);

  // Missing header/secret
  assert.equal(await verifyWebhookSignature(body, null, secret), false);
  assert.equal(await verifyWebhookSignature(body, validHeader, ''), false);
});

test('parseWebhookEvent() verifies signature and parses payload, or throws 400 on invalid signature', async () => {
  const secret = 'whsec_parse_test';
  const body = JSON.stringify({ eventType: 'PAYMENT.COMPLETED', data: { paymentId: 'PAY_77' } });
  const header = signWebhook(body, secret);

  const client = new ShadhinpayGateway({ webhookSecret: secret });
  const event = await client.parseWebhookEvent(body, header);
  assert.equal(event.eventType, 'PAYMENT.COMPLETED');
  assert.equal(event.data?.paymentId, 'PAY_77');

  await assert.rejects(
    () => parseWebhookEvent(body, 't=123,v1=invalid', secret),
    (err) => err instanceof ShadhinpayGatewayError && err.statusCode === 400
  );
});

test('reads SHADHINPAY_GATEWAY_* credentials automatically from process.env', async () => {
  const prev = {
    clientId: process.env.SHADHINPAY_GATEWAY_CLIENT_ID,
    businessId: process.env.SHADHINPAY_GATEWAY_BUSINESS_ID,
    apiKey: process.env.SHADHINPAY_GATEWAY_API_KEY,
    baseUrl: process.env.SHADHINPAY_GATEWAY_BASE_URL,
  };

  process.env.SHADHINPAY_GATEWAY_CLIENT_ID = 'env_cli';
  process.env.SHADHINPAY_GATEWAY_BUSINESS_ID = 'env_biz';
  process.env.SHADHINPAY_GATEWAY_API_KEY = 'env_key';
  process.env.SHADHINPAY_GATEWAY_BASE_URL = 'https://sandbox.shadhinpay.com';

  try {
    const fetchMock = mockFetch(async () =>
      new Response(JSON.stringify({ success: true, data: { status: 'COMPLETED' } }), { status: 200 })
    );
    const client = new ShadhinpayGateway({ fetch: fetchMock });
    await client.verify('PAY_ENV');

    assert.equal(fetchMock.calls[0].url, 'https://sandbox.shadhinpay.com/api/v1/payment/PAY_ENV');
    assert.equal(fetchMock.calls[0].init.headers['Client-Id'], 'env_cli');
    assert.equal(fetchMock.calls[0].init.headers['Business-Id'], 'env_biz');
    assert.equal(fetchMock.calls[0].init.headers['X-Api-Key'], 'env_key');
  } finally {
    for (const [k, envKey] of [
      ['clientId', 'SHADHINPAY_GATEWAY_CLIENT_ID'],
      ['businessId', 'SHADHINPAY_GATEWAY_BUSINESS_ID'],
      ['apiKey', 'SHADHINPAY_GATEWAY_API_KEY'],
      ['baseUrl', 'SHADHINPAY_GATEWAY_BASE_URL'],
    ]) {
      if (prev[k] === undefined) delete process.env[envKey];
      else process.env[envKey] = prev[k];
    }
  }
});

test('CommonJS bundle (dist/index.cjs) exports expected API', () => {
  const require = createRequire(import.meta.url);
  const cjs = require('../dist/index.cjs');
  assert.equal(typeof cjs.ShadhinpayGateway, 'function');
  assert.equal(typeof cjs.ShadhinpayGatewayError, 'function');
  assert.equal(typeof cjs.verifyWebhookSignature, 'function');
  assert.equal(typeof cjs.parseWebhookEvent, 'function');
});
