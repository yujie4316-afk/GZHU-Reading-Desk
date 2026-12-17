const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {
  beginTransaction,
  recordCreatedBooking,
  loadPendingTransaction,
  clearPendingTransaction
} = require('../src/transaction-state');

test('persists each created booking for crash recovery', () => {
  process.env.GZHU_PENDING_TRANSACTION_PATH = path.join(__dirname, '.transaction-state-test.json');
  try {
    clearPendingTransaction();
    beginTransaction({ targetDate: '2099-01-02', area: 'A', seat: 'A-001', slots: [{ start: '20:00', end: '21:00' }] });
    recordCreatedBooking({ area: 'A', seat: 'A-001', slot: { start: '20:00', end: '21:00' } });
    const pending = loadPendingTransaction();
    assert.equal(pending.targetDate, '2099-01-02');
    assert.equal(pending.createdBookings.length, 1);
  } finally {
    clearPendingTransaction();
    delete process.env.GZHU_PENDING_TRANSACTION_PATH;
  }
});
