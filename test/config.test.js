const test = require('node:test');
const assert = require('node:assert/strict');
const { validateConfig } = require('../src/config');
const { taskStartTime, repetitionDuration } = require('../src/task');
const { friendlyAutomationError, chooseAllDaySeat, transactionSlotOrder } = require('../src/automation');
const { maskStudentId, runDpapi } = require('../src/credential-store');
const { scheduleDecision, dayKey } = require('../src/run-state');

function validConfig() {
  return {
    siteUrl: 'https://libbooking.gzhu.edu.cn/#/ic/home',
    weekdays: [1],
    runTime: '07:15',
    retryUntil: '23:00',
    retryIntervalMinutes: 10,
    catchUpEnabled: true,
    targetDateOffset: 1,
    building: '图书馆三楼',
    area: 'https://libbooking.gzhu.edu.cn/#/ic/seatPredetermine/123',
    rooms: [{url:'https://libbooking.gzhu.edu.cn/#/ic/seatPredetermine/123', seats:['301-012']}],
    preferredSeat: '301-012',
    timeSlots: [
      { start: '08:00', end: '12:00' },
      { start: '12:00', end: '16:00' }
    ]
  };
}

test('accepts valid four-hour slots', () => {
  assert.deepEqual(validateConfig(validConfig()), []);
});

test('rejects slots longer than four hours', () => {
  const config = validConfig();
  config.timeSlots = [{ start: '08:00', end: '12:01' }];
  assert.match(validateConfig(config).join('；'), /超过单次 4 小时限制/);
});

test('rejects overlapping slots', () => {
  const config = validConfig();
  config.timeSlots = [{ start: '08:00', end: '12:00' }, { start: '11:30', end: '15:30' }];
  assert.match(validateConfig(config).join('；'), /不能重叠/);
});

test('scheduler starts one minute before booking time', () => {
  assert.equal(taskStartTime('07:15'), '07:14');
  assert.equal(taskStartTime('00:00'), '23:59');
  assert.equal(repetitionDuration('07:14', '23:00'), '15:46');
});

test('turns browser failures into short user-facing messages', () => {
  assert.match(friendlyAutomationError(new Error('page.goto: net::ERR_NETWORK_ACCESS_DENIED\nCall log')), /访问网络/);
  assert.match(friendlyAutomationError(new Error('Target page, context or browser has been closed')), /专用登录窗口/);
});

test('masks student ids and protects secrets with Windows DPAPI', () => {
  assert.equal(maskStudentId('1234567890'), '123****890');
  const secret = JSON.stringify({ studentId: '1234567890', password: 'test-only-secret' });
  const cipher = runDpapi('protect', secret, 'LocalMachine');
  assert.notEqual(cipher, secret);
  assert.equal(runDpapi('unprotect', cipher, 'LocalMachine'), secret);
});

test('chooses exactly one seat for the whole day before booking', () => {
  assert.deepEqual(chooseAllDaySeat(true, { area: '走廊', seat: '4A-001' }), { kind: 'preferred' });
  assert.deepEqual(chooseAllDaySeat(false, { area: '走廊', seat: '4A-001' }), { kind: 'fallback', area: '走廊', seat: '4A-001' });
  assert.equal(chooseAllDaySeat(false, null), null);
});

test('submits later slots first so known late conflicts stop early', () => {
  const slots = [{ start: '08:00', end: '12:00' }, { start: '20:00', end: '21:00' }, { start: '12:00', end: '16:00' }];
  assert.deepEqual(transactionSlotOrder(slots).map(x => x.start), ['20:00', '12:00', '08:00']);
});

test('catch-up runs after a miss and stops after success', () => {
  const config = validConfig();
  config.weekdays = [6];
  const morning = new Date(2026, 7, 22, 8, 0, 0);
  assert.equal(scheduleDecision(config, morning, {}).run, true);
  assert.equal(scheduleDecision(config, morning, { day: dayKey(morning), attempts: 1, success: false }).run, true);
  assert.equal(scheduleDecision(config, morning, { day: dayKey(morning), attempts: 1, success: true }).run, false);
  const late = new Date(2026, 7, 22, 23, 30, 0);
  assert.equal(scheduleDecision(config, late, {}).run, false);
});
