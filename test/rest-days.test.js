const test = require('node:test');
const assert = require('node:assert/strict');
const { dateKey } = require('../src/rest-days');

test('rest-day keys use the local calendar date', () => {
  const now = new Date(2026, 7, 22, 23, 55, 0);
  assert.equal(dateKey(now, 0), '2026-08-22');
  assert.equal(dateKey(now, 1), '2026-08-23');
});
