const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./config');

const PENDING_TRANSACTION_PATH = path.join(DATA_DIR, 'pending-transaction.json');

function pendingTransactionPath() {
  return process.env.GZHU_PENDING_TRANSACTION_PATH || PENDING_TRANSACTION_PATH;
}

function loadPendingTransaction() {
  try { return JSON.parse(fs.readFileSync(pendingTransactionPath(), 'utf8')); }
  catch { return null; }
}

function savePendingTransaction(value) {
  const file = pendingTransactionPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  return value;
}

function beginTransaction({ targetDate, area, seat, slots }) {
  return savePendingTransaction({
    targetDate,
    area,
    seat,
    slots,
    createdBookings: [],
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  });
}

function recordCreatedBooking(booking) {
  const pending = loadPendingTransaction();
  if (!pending) return null;
  const key = item => `${item.slot.start}-${item.slot.end}-${item.seat}`;
  const createdBookings = [...(pending.createdBookings || [])];
  if (!createdBookings.some(item => key(item) === key(booking))) createdBookings.push(booking);
  return savePendingTransaction({ ...pending, createdBookings, updatedAt: new Date().toISOString() });
}

function keepFailedRollbacks(failed) {
  const pending = loadPendingTransaction();
  if (!pending) return null;
  const createdBookings = failed.map(item => item.booking);
  if (!createdBookings.length) return clearPendingTransaction();
  return savePendingTransaction({ ...pending, createdBookings, updatedAt: new Date().toISOString(), recoveryRequired: true });
}

function clearPendingTransaction() {
  fs.rmSync(pendingTransactionPath(), { force: true });
  return null;
}

module.exports = {
  PENDING_TRANSACTION_PATH,
  pendingTransactionPath,
  loadPendingTransaction,
  savePendingTransaction,
  beginTransaction,
  recordCreatedBooking,
  keepFailedRollbacks,
  clearPendingTransaction
};
