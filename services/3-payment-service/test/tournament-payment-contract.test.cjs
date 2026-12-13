const assert = require('node:assert/strict');
const { test } = require('node:test');
const axios = require('axios');
const db = require('../dist/database/ormconfig');
const { VietQRController } = require('../dist/vietqr/vietqr.controller');
const {
  VietQRService,
  normalizeTournamentRegistrationCode,
  buildTournamentTransferContent,
} = require('../dist/vietqr/vietqr.service');
const { SepayWebhookService } = require('../dist/sepay-webhook/sepay-webhook.service');
const { PaymentEventPublisher } = require('../dist/messaging/payment-event.publisher');

process.env.BANK_CODE = 'MB';
process.env.BANK_ACCOUNT_NO = '270320057979';
process.env.BANK_ACCOUNT_NAME = 'TRUONG MINH SANG';

test('normalizeTournamentRegistrationCode never double-prefixes REGREG and validates format', () => {
  assert.equal(normalizeTournamentRegistrationCode('REG20261205001'), 'REG20261205001');
  assert.equal(normalizeTournamentRegistrationCode('reg20261205001'), 'REG20261205001');
  assert.equal(normalizeTournamentRegistrationCode('20261205001'), 'REG20261205001');
  assert.throws(() => normalizeTournamentRegistrationCode(''), { status: 400 });
  assert.throws(() => normalizeTournamentRegistrationCode('REG12'), { status: 400 });
  assert.throws(() => normalizeTournamentRegistrationCode('REG2026 1205001'), { status: 400 });
});

test('buildTournamentTransferContent keeps clean REG code without REGREG or duplication', () => {
  assert.equal(buildTournamentTransferContent('REG20261205001'), 'REG20261205001');
  assert.equal(
    buildTournamentTransferContent('REG20261205001', 'Lệ phí giải Bóng đá Mùa Xuân'),
    'REG20261205001 Le phi giai Bong da Mua Xuan',
  );
  assert.equal(
    buildTournamentTransferContent('REG20261205001', 'REG20261205001 Lệ phí giải'),
    'REG20261205001 Le phi giai',
  );
  const longContent = buildTournamentTransferContent(
    'REG20261205001',
    'Thanh toan le phi giai bong da phong trao thanh pho Ho Chi Minh 2026 sieu dai',
  );
  assert.ok(longContent.startsWith('REG20261205001 '));
  assert.ok(longContent.length <= 60);
  assert.ok(!longContent.includes('REGREG'));
});

test('POST /api/payment/tournament-vietqr generates VietQR and persists pending tournament payment', async (t) => {
  const writes = [];
  t.mock.method(db, 'executeQuery', async (query, params) => {
    writes.push({ query, params });
    return [{ id: 88 }];
  });

  const controller = new VietQRController(new VietQRService());
  const expiresAt = '2026-12-05T10:30:00.000Z';
  const res = await controller.createTournamentPaymentRequest({
    registrationCode: 'REG20261205001',
    tournamentId: 12,
    amount: 200000,
    description: 'Lệ phí giải Cầu lông Open',
    expiresAt,
  });

  assert.equal(res.success, true);
  assert.equal(res.paymentId, 88);
  assert.equal(res.paymentType, 'TOURNAMENT');
  assert.equal(res.registrationCode, 'REG20261205001');
  assert.equal(res.tournamentId, 12);
  assert.equal(res.amount, 200000);
  assert.equal(res.bankCode, 'MB');
  assert.equal(res.accountNumber, '270320057979');
  assert.equal(res.accountName, 'TRUONG MINH SANG');
  assert.equal(res.transferContent, 'REG20261205001 Le phi giai Cau long Open');
  assert.equal(res.expiresAt, expiresAt);
  assert.equal(res.qrUrl, res.qrImageUrl);
  assert.equal(res.qrCode, res.qrUrl);
  assert.ok(res.qrUrl.includes('https://img.vietqr.io/image/MB-270320057979-'));
  assert.ok(res.qrUrl.includes('amount=200000'));
  assert.ok(res.qrUrl.includes('REG20261205001'));
  assert.ok(!res.qrUrl.includes('REGREG'));
  assert.equal(writes.length, 1);
  assert.equal(writes[0].params.registrationCode.value, 'REG20261205001');
  assert.equal(writes[0].params.tournamentId.value, 12);
  assert.equal(writes[0].params.amount.value, 200000);
});

test('SePay webhook detects REG... code, records payment, publishes tournament.payment.confirmed, and enforces idempotency', async (t) => {
  const seenRefs = new Set();
  const publishedEvents = [];
  const markedProcessed = [];

  const mockIdempotency = {
    acquireWebhookLock: async (ref) => {
      if (seenRefs.has(ref)) {
        return { isDuplicate: true, message: 'duplicate' };
      }
      seenRefs.add(ref);
      return { isDuplicate: false, transactionId: 501 };
    },
    markTransactionProcessed: async (txLogId, paymentId) => {
      markedProcessed.push({ txLogId, paymentId });
    },
  };

  const mockRabbit = {
    publish: async (routingKey, payload) => {
      publishedEvents.push({ routingKey, payload });
      return true;
    },
  };

  let queryStep = 0;
  t.mock.method(db, 'executeQuery', async () => {
    queryStep++;
    if (queryStep === 1) {
      return [{ id: 88, registration_code: 'REG20261205001', tournament_id: 12, amount: 200000, status: 'Đang xử lý' }];
    }
    return [];
  });

  const publisher = new PaymentEventPublisher(mockRabbit);
  const service = new SepayWebhookService(mockIdempotency, publisher);

  const payload = {
    id: 'SEPAY_TX_9001',
    gateway: 'MBBank',
    transactionDate: '2026-12-05T10:15:00.000Z',
    accountNumber: '270320057979',
    transferType: 'in',
    transferAmount: 200000,
    content: 'MBVCB.998877.REG20261205001.Le phi giai dau',
    referenceCode: 'FT202612050001',
    isSimulation: true,
  };

  const first = await service.handleWebhook(payload, '127.0.0.1');
  assert.equal(first.success, true);
  assert.equal(first.paymentType, 'TOURNAMENT');
  assert.equal(first.registrationCode, 'REG20261205001');
  assert.equal(first.amount, 200000);
  assert.equal(first.transactionId, 'SEPAY_TX_9001');
  assert.equal(first.rawReference, 'FT202612050001');
  assert.equal(first.publishedToRabbitMQ, true);
  assert.equal(publishedEvents.length, 1);
  assert.equal(publishedEvents[0].routingKey, 'tournament.payment.confirmed');
  assert.equal(publishedEvents[0].payload.eventType, 'tournament.payment.confirmed');
  assert.equal(publishedEvents[0].payload.registrationCode, 'REG20261205001');
  assert.equal(publishedEvents[0].payload.gateway, 'SEPAY');
  assert.equal(publishedEvents[0].payload.rawReference, 'FT202612050001');
  assert.deepEqual(markedProcessed, [{ txLogId: 501, paymentId: 88 }]);

  // Duplicate webhook with same transaction id must NOT double-publish or crash
  const second = await service.handleWebhook(payload, '127.0.0.1');
  assert.equal(second.success, true);
  assert.equal(second.duplicate, true);
  assert.equal(publishedEvents.length, 1);
});

test('SePay webhook ignores outgoing transferType=out and ignores English word REGISTRATION without code', async (t) => {
  const publishedEvents = [];
  const mockIdempotency = {
    acquireWebhookLock: async () => ({ isDuplicate: false, transactionId: 777 }),
    markTransactionProcessed: async () => {},
  };
  const mockRabbit = {
    publish: async (routingKey, payload) => {
      publishedEvents.push({ routingKey, payload });
      return true;
    },
  };
  const service = new SepayWebhookService(mockIdempotency, new PaymentEventPublisher(mockRabbit));

  const outRes = await service.handleWebhook({
    id: 'SEPAY_OUT_1',
    transferType: 'out',
    transferAmount: 200000,
    content: 'REG20261205001 hoan tien',
    isSimulation: true,
  });
  assert.equal(outRes.success, true);
  assert.equal(outRes.ignored, true);
  assert.equal(publishedEvents.length, 0);

  // Stopword check: "Tournament registration fee" with no actual REG code must not trigger tournament payment
  assert.equal(
    service.extractRegistrationCode({ content: 'Tournament registration fee received' }),
    null,
  );
  // Stopword followed by real code must extract the real code
  assert.equal(
    service.extractRegistrationCode({ content: 'Tournament registration REG20261205009' }),
    'REG20261205009',
  );
  // Booking SP code still detected intact even if description says registration
  assert.equal(
    service.extractBoundaryBookingCode({ content: 'Court registration SP202604010001' }),
    'SP202604010001',
  );
});

test('PaymentEventPublisher falls back to 2-booking-service REST when RabbitMQ channel is unavailable', async (t) => {
  const restCalls = [];
  t.mock.method(axios, 'post', async (url, body, config) => {
    restCalls.push({ url, body, config });
    return { data: { success: true } };
  });

  const mockRabbitOffline = {
    publish: async () => false,
  };
  const publisher = new PaymentEventPublisher(mockRabbitOffline);
  const res = await publisher.publishTournamentPaymentConfirmed({
    registrationCode: 'REG20261205099',
    tournamentId: 5,
    amount: 250000,
    transactionId: 'TX_OFFLINE_1',
    paidAt: '2026-12-05T12:00:00.000Z',
    transferContent: 'REG20261205099',
    gateway: 'SEPAY',
    rawReference: 'FT_OFFLINE_1',
  });

  assert.equal(res.published, false);
  assert.equal(res.fallbackSynced, true);
  assert.equal(restCalls.length, 1);
  assert.ok(restCalls[0].url.endsWith('/api/internal/tournaments/sync-payment'));
  assert.equal(restCalls[0].body.eventType, 'tournament.payment.confirmed');
  assert.equal(restCalls[0].body.registrationCode, 'REG20261205099');
  assert.ok(restCalls[0].config.headers['x-internal-secret']);
});
