const assert = require('node:assert/strict');
const { test } = require('node:test');
const axios = require('axios');
const db = require('../dist/database/ormconfig');
const { VietQRController } = require('../dist/vietqr/vietqr.controller');
const { VietQRService } = require('../dist/vietqr/vietqr.service');

const jwt = 'Bearer test-credential';
process.env.BANK_CODE = 'TEST';
process.env.BANK_ACCOUNT_NO = '000000000';
process.env.BANK_ACCOUNT_NAME = 'TEST ACCOUNT';

const order = { success: true, booking_code: 'BOOKING42', total_price: 100000, payment_status: 'pending_payment' };

function setup(t, answer) {
  const lookups = [];
  const writes = [];
  t.mock.method(axios, 'get', async (url, options) => {
    lookups.push({ url, options });
    return answer();
  });
  t.mock.method(db, 'executeQuery', async (sql, parameters) => {
    writes.push({ sql, parameters });
    return [{ id: 7 }];
  });
  return { controller: new VietQRController(new VietQRService()), lookups, writes };
}

test('QR terms and written amount come from the authenticated booking lookup', async (t) => {
  const { controller, lookups, writes } = setup(t, () => ({ data: order }));
  const response = await controller.createPaymentRequest({ bookingId: 42, amount: 1, bookingCode: 'BROWSER42' }, jwt);
  assert.equal(response.amount, 100000);
  assert.equal(response.bookingCode, 'BOOKING42');
  assert.equal(lookups[0].options.headers.Authorization, jwt);
  assert.equal(writes.at(-1).parameters.amount.value, 100000);
});

test('booking unavailable fails closed without creating QR or writing a payment', async (t) => {
  const { controller, writes } = setup(t, () => { throw new Error('offline'); });
  await assert.rejects(controller.createPaymentRequest({ bookingId: 42, amount: 1 }, jwt), { status: 503 });
  assert.equal(writes.length, 0);
});

test('owner rejection is preserved and cannot trigger an unprotected fallback', async (t) => {
  const { controller, lookups, writes } = setup(t, () => {
    throw Object.assign(new Error('resource unavailable'), { response: { status: 404 } });
  });
  await assert.rejects(controller.createPaymentRequest({ bookingId: 42 }, jwt), { status: 404 });
  assert.equal(lookups.length, 1);
  assert.equal(writes.length, 0);
});

test('paid booking cannot create a new QR request', async (t) => {
  const { controller, writes } = setup(t, () => ({ data: { ...order, payment_status: 'paid' } }));
  await assert.rejects(controller.createPaymentRequest({ bookingId: 42 }, jwt), { status: 409 });
  assert.equal(writes.length, 0);
});

test('missing Authorization is rejected before lookup or payment write', async (t) => {
  const { controller, lookups, writes } = setup(t, () => ({ data: order }));
  await assert.rejects(controller.createPaymentRequest({ bookingId: 42 }), { status: 401 });
  assert.equal(lookups.length, 0);
  assert.equal(writes.length, 0);
});
