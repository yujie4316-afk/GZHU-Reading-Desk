const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { ROOT, DATA_DIR, minutes } = require('./config');

const TASK_NAME = 'GZHU Reading Desk';
const CATCHUP_TASK_NAME = 'GZHU Reading Desk Catch-up';
const TASK_STATE_PATH = path.join(DATA_DIR, 'task-state.json');
const STARTUP_DIR = path.join(process.env.APPDATA || DATA_DIR, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
const STARTUP_FALLBACK_PATH = path.join(STARTUP_DIR, 'GZHU Reading Desk Catch-up.vbs');
const LEGACY_STARTUP_FALLBACK_PATH = path.join(STARTUP_DIR, 'GZHU Reading Desk Catch-up.cmd');
const COMMAND_TIMEOUT_MS = 10000;

function writeUnicodeVbs(filePath, source) {
  const bom = Buffer.from([0xff, 0xfe]);
  fs.writeFileSync(filePath, Buffer.concat([bom, Buffer.from(source, 'utf16le')]));
}

function runTaskCommand(args) {
  return spawnSync('schtasks.exe', args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: COMMAND_TIMEOUT_MS
  });
}

function saveTaskState(value) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(TASK_STATE_PATH, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function loadTaskState() {
  try { return JSON.parse(fs.readFileSync(TASK_STATE_PATH, 'utf8')); }
  catch { return {}; }
}

function taskStartTime(runTime) {
  const value = (minutes(runTime) + 24 * 60 - 1) % (24 * 60);
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}

function repetitionDuration(startTime, retryUntil) {
  const value = Math.max(10, minutes(retryUntil) - minutes(startTime));
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}

function installTask(config) {
  const runner = path.join(ROOT, 'run-scheduled.vbs');
  const start = taskStartTime(config.runTime);
  const command = `wscript.exe "${runner}" daily`;
  const result = runTaskCommand([
    '/Create', '/F', '/SC', 'DAILY', '/ST', start,
    ...(config.catchUpEnabled ? ['/RI', String(config.retryIntervalMinutes), '/DU', repetitionDuration(start, config.retryUntil)] : []),
    '/TN', TASK_NAME, '/TR', command, '/RL', 'LIMITED'
  ]);
  if (result.status !== 0) {
    throw new Error('Windows 没有允许创建每日任务。请关闭控制面板，右键 start.cmd，选择“以管理员身份运行”，再点击安装。');
  }

  let catchUpInstalled = false;
  let startupFallbackInstalled = false;
  let catchUpWarning = null;
  if (config.catchUpEnabled) {
    // ONLOGON task creation is commonly blocked on managed student accounts.
    // A per-user Startup entry is permission-free and provides the same catch-up
    // behaviour as soon as the user signs in after the computer was off.
    runTaskCommand(['/Delete', '/F', '/TN', CATCHUP_TASK_NAME]);
    try {
      fs.mkdirSync(path.dirname(STARTUP_FALLBACK_PATH), { recursive: true });
      const escapedRunner = runner.replace(/"/g, '""');
      const startupScript = `Option Explicit\r\nCreateObject("WScript.Shell").Run "wscript.exe ""${escapedRunner}"" logon", 0, False\r\n`;
      writeUnicodeVbs(STARTUP_FALLBACK_PATH, startupScript);
      fs.rmSync(LEGACY_STARTUP_FALLBACK_PATH, { force: true });
      startupFallbackInstalled = true;
    } catch {
      startupFallbackInstalled = fs.existsSync(STARTUP_FALLBACK_PATH);
      if (!startupFallbackInstalled) catchUpWarning = '开机登录补约未能安装，但当天定时重试仍然有效。';
    }
  } else {
    runTaskCommand(['/Delete', '/F', '/TN', CATCHUP_TASK_NAME]);
    fs.rmSync(STARTUP_FALLBACK_PATH, { force: true });
    fs.rmSync(LEGACY_STARTUP_FALLBACK_PATH, { force: true });
  }

  // WakeToRun is best-effort: some managed Windows accounts block the
  // ScheduledTasks PowerShell provider even though schtasks.exe can create a task.
  const safeName = TASK_NAME.replace(/'/g, "''");
  const wakeScript = `$ErrorActionPreference='Stop'; $task=Get-ScheduledTask -TaskName '${safeName}'; $settings=New-ScheduledTaskSettingsSet -WakeToRun -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 25); Set-ScheduledTask -InputObject $task -Settings $settings | Out-Null`;
  const encoded = Buffer.from(wakeScript, 'utf16le').toString('base64');
  const wake = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: COMMAND_TIMEOUT_MS
  });
  const state = {
    installed: true,
    catchUpInstalled,
    startupFallbackInstalled,
    startTime: start,
    retryIntervalMinutes: config.retryIntervalMinutes,
    retryUntil: config.retryUntil,
    hiddenRunner: true,
    wakeEnabled: wake.status === 0,
    warning: catchUpWarning || (wake.status === 0 ? null : '每日任务已安装；系统未允许睡眠唤醒，开机登录后将自动补约。')
  };
  saveTaskState(state);
  return state;
}

function removeTask() {
  const result = runTaskCommand(['/Delete', '/F', '/TN', TASK_NAME]);
  runTaskCommand(['/Delete', '/F', '/TN', CATCHUP_TASK_NAME]);
  fs.rmSync(STARTUP_FALLBACK_PATH, { force: true });
  fs.rmSync(LEGACY_STARTUP_FALLBACK_PATH, { force: true });
  if (result.status !== 0 && !/cannot find|找不到/i.test(`${result.stderr} ${result.stdout}`)) {
    throw new Error((result.stderr || result.stdout || '删除每日任务失败').trim());
  }
  fs.rmSync(TASK_STATE_PATH, { force: true });
  return { installed: false };
}

function taskStatus() {
  const result = runTaskCommand(['/Query', '/TN', TASK_NAME, '/FO', 'LIST']);
  const catchUp = runTaskCommand(['/Query', '/TN', CATCHUP_TASK_NAME, '/FO', 'LIST']);
  const saved = loadTaskState();
  const startupFallbackInstalled = fs.existsSync(STARTUP_FALLBACK_PATH) || fs.existsSync(LEGACY_STARTUP_FALLBACK_PATH);
  return { installed: result.status === 0, catchUpInstalled: catchUp.status === 0, startupFallbackInstalled, catchUpReady: catchUp.status === 0 || startupFallbackInstalled, wakeEnabled: saved.wakeEnabled === true, hiddenRunner: saved.hiddenRunner === true, raw: result.status === 0 ? result.stdout : '' };
}

module.exports = { TASK_NAME, CATCHUP_TASK_NAME, STARTUP_FALLBACK_PATH, installTask, removeTask, taskStatus, taskStartTime, repetitionDuration };
