const fs = require('fs');
const path = require('path');
const { DATA_DIR, minutes } = require('./config');

const STATE_PATH = path.join(DATA_DIR, 'run-state.json');
const LOCK_PATH = path.join(DATA_DIR, 'run.lock');

function dayKey(date = new Date()) {
  const pad = value => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function loadRunState() {
  try { return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')); }
  catch { return {}; }
}

function saveRunState(value) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(STATE_PATH, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  return value;
}

function recordAttempt(result, trigger = 'scheduled') {
  const today = dayKey();
  const previous = loadRunState();
  const attempts = previous.day === today ? Number(previous.attempts || 0) + 1 : 1;
  return saveRunState({
    day: today,
    targetDate: result.targetDate,
    success: result.ok === true,
    partial: result.partial === true,
    attempts,
    trigger,
    message: result.message,
    lastAttemptAt: new Date().toISOString(),
    successAt: result.ok ? new Date().toISOString() : null
  });
}

function scheduleDecision(config, now = new Date(), state = loadRunState()) {
  if (!(config.weekdays || []).includes(now.getDay())) return { run: false, reason: '今天未启用自动预约' };
  const current = now.getHours() * 60 + now.getMinutes();
  const start = minutes(config.runTime);
  const until = minutes(config.retryUntil);
  if (current < start) return { run: false, waitUntil: start, reason: '尚未到预约时间' };
  if (current > until) return { run: false, reason: '已超过补约截止时间' };
  if (state.day === dayKey(now) && state.success) return { run: false, reason: '今天已经完整预约成功' };
  if (!config.catchUpEnabled && state.day === dayKey(now) && state.attempts > 0) return { run: false, reason: '补约功能已关闭' };
  return { run: true, reason: state.day === dayKey(now) && state.attempts > 0 ? '上次未完整成功，开始补约' : '开始今日预约' };
}

function acquireRunLock() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  try {
    const fd = fs.openSync(LOCK_PATH, 'wx');
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }));
    fs.closeSync(fd);
    return true;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    try {
      const lock = JSON.parse(fs.readFileSync(LOCK_PATH, 'utf8'));
      if (Date.now() - Number(lock.at || 0) < 30 * 60 * 1000) return false;
      fs.rmSync(LOCK_PATH, { force: true });
      return acquireRunLock();
    } catch {
      fs.rmSync(LOCK_PATH, { force: true });
      return acquireRunLock();
    }
  }
}

function releaseRunLock() {
  fs.rmSync(LOCK_PATH, { force: true });
}

module.exports = { STATE_PATH, LOCK_PATH, dayKey, loadRunState, saveRunState, recordAttempt, scheduleDecision, acquireRunLock, releaseRunLock };
