const { validateConfig, loadConfig, minutes } = require('./config');
const { runBooking } = require('./automation');
const { notify } = require('./notifier');
const { log } = require('./logger');
const { scheduleDecision, recordAttempt, acquireRunLock, releaseRunLock } = require('./run-state');
const { dateKey, isRestDay } = require('./rest-days');
const { loadPendingTransaction } = require('./transaction-state');

async function main() {
  const config = loadConfig();
  if (validateConfig(config).length) {
    log('warn', '请先在控制面板完成设置');
    process.exitCode = 1;
    return;
  }
  const now = new Date();
  const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), Math.floor(minutes(config.runTime) / 60), minutes(config.runTime) % 60, 0);
  const waitMs = target.getTime() - Date.now();
  if (waitMs > 0 && waitMs <= 3 * 60 * 1000) {
    log('info', `等待到 ${config.runTime} 开始预约`);
    await new Promise(resolve => setTimeout(resolve, waitMs));
  }
  const pending = loadPendingTransaction();
  const decision = pending
    ? { run: true, reason: '发现上次中断的预约事务，开始安全恢复' }
    : scheduleDecision(config);
  log('info', decision.reason);
  if (!decision.run) return;
  const targetDate = dateKey(now, config.targetDateOffset);
  if (isRestDay(targetDate, now)) {
    log('info', `${targetDate} 已设为休息日，跳过自动预约`);
    return;
  }
  if (!acquireRunLock()) {
    log('info', '另一个预约任务正在运行，本次跳过');
    return;
  }
  try {
    const result = await runBooking(config, { headless: config.headlessScheduled });
    const state = recordAttempt(result, process.argv[2] || 'scheduled');
    if (config.notify && (result.ok || state.attempts === 1)) {
      const title = result.ok ? '图书馆预约成功' : result.partial ? '图书馆预约部分成功，将继续补约' : '图书馆预约失败，将继续补约';
      notify(title, `${result.targetDate}：${result.message}`);
    }
    if (!result.ok) process.exitCode = 1;
  } finally {
    releaseRunLock();
  }
}

main().catch(error => {
  log('error', '自动预约异常', error.stack || error.message);
  try { recordAttempt({ ok: false, partial: false, message: error.message }, process.argv[2] || 'scheduled'); } catch {}
  try { releaseRunLock(); } catch {}
  notify('图书馆预约失败', error.message);
  process.exitCode = 1;
});
