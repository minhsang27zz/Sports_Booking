const assert = require('node:assert/strict');
const { test } = require('node:test');
const db = require('../dist/database/ormconfig');
const { BookingsService } = require('../dist/bookings/bookings.service');

function service(holdService) {
  return new BookingsService(null, null, null, null, null, null, holdService);
}

test('payment terms look up only the owning customer and return the database price', async (t) => {
  const terms = { booking_code: 'BOOKING42', total_price: 100000, payment_status: 'pending_payment' };
  const lookup = t.mock.method(db, 'executeQuery', async (statement, parameters) => {
    assert.match(statement, /WHERE id = @id AND user_id = @userId/);
    assert.equal(parameters.id.value, 42);
    return parameters.userId.value === 7 ? [terms] : [];
  });

  assert.deepEqual(await service().getPaymentTerms(42, 7), { success: true, ...terms });
  await assert.rejects(service().getPaymentTerms(42, 8), { status: 404 });
  assert.equal(lookup.mock.callCount(), 2);
});

test('checkout replays the committed booking if the hold is consumed during lookup', async (t) => {
  let consumed = false;
  const holdToken = 'HOLD_AI_' + 'A'.repeat(32);
  const firstRequestResult = { id: 42, booking_code: 'BOOKING42', total_price: 100000, payment_status: 'pending_payment' };
  const lookup = t.mock.method(db, 'executeQuery', async (_, parameters) => {
    assert.equal(parameters.userId.value, 7);
    assert.equal(parameters.holdToken.value, holdToken);
    return consumed ? [firstRequestResult] : [];
  });
  const bookings = service({
    async verifyHoldSnapshot() {
      consumed = true;
      return { valid: false };
    },
  });
  t.mock.method(bookings, 'confirmBooking', async () => assert.fail('retry cannot create another booking'));

  assert.deepEqual(await bookings.checkoutChatHold(7, holdToken), {
    success: true, bookingId: 42, bookingCode: 'BOOKING42', finalPrice: 100000, paymentPath: '/payment',
  });
  assert.equal(lookup.mock.callCount(), 2);
});
