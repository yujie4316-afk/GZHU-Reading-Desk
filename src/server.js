const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { ROOT, validateConfig, loadConfig, saveConfig } = require('./config');
const { importRoom, openLogin, runBooking } = require('./automation');
const { notify } = require('./notifier');
const { recent, log } = require('./logger');
const { installTask, removeTask, taskStatus } = require('./task');
const { saveCredentials, deleteCredentials, credentialStatus } = require('./credential-store');
const { syncAppStartup, appStartupStatus } = require('./app-startup');
const { setRestDay, restDayStatus } = require('./rest-days');
const { acquireRunLock, releaseRunLock, recordAttempt } = require('./run-state');

const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = 41725;
let activeJob = null;
let lastResult = null;

const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function body(req) {
  let value = '';
  for await (const chunk of req) {
    value += chunk;
    if (value.length > 1024 * 1024) throw new Error('请求内容过大');
  }
  return value ? JSON.parse(value) : {};
}

function startJob(name, work) {
  if (activeJob) throw new Error(`正在执行“${activeJob}”，请稍候`);
  activeJob = name;
  Promise.resolve().then(work).then(result => {
    lastResult = result;
    if (name === '预约' && loadConfig().notify) {
      notify(result.ok ? '图书馆预约成功' : result.partial ? '图书馆预约部分成功' : '图书馆预约失败', `${result.targetDate || ''} ${result.message}`.trim());
    }
  }).catch(error => {
    lastResult = { ok: false, message: error.message };
    log('error', `${name}失败`, error.stack || error.message);
    if (loadConfig().notify) notify(`图书馆${name}失败`, error.message);
  }).finally(() => { activeJob = null; });
}

async function handleApi(req, res, pathname) {
  if (req.method === 'GET' && pathname === '/api/status') {
    const config = loadConfig();
    return json(res, 200, { config, task: taskStatus(), appStartup: appStartupStatus(config), restDays: restDayStatus(), credentials: credentialStatus(), activeJob, lastResult, logs: recent.slice(-50) });
  }
  if (req.method === 'POST' && pathname === '/api/room') {
    if (activeJob) throw new Error('请先完成当前操作');
    activeJob = '选择区域';
    try { return json(res, 200, await importRoom()); }
    finally { activeJob = null; }
  }
  if (req.method === 'POST' && pathname === '/api/config') {
    const config = saveConfig(await body(req));
    const appStartup = syncAppStartup(config.launchAtLogin);
    const task = taskStatus().installed ? installTask(config) : taskStatus();
    return json(res, 200, { ok: true, config, task, appStartup });
  }
  if (req.method === 'POST' && pathname === '/api/login') {
    startJob('登录', () => openLogin(loadConfig()));
    return json(res, 202, { ok: true, message: '已打开登录窗口' });
  }
  if (req.method === 'POST' && pathname === '/api/run') {
    startJob('预约', async () => {
      if (!acquireRunLock()) throw new Error('另一个预约任务正在运行');
      try {
        const result = await runBooking(loadConfig(), { headless: false });
        if (result.ok) recordAttempt(result, 'manual');
        return result;
      } finally { releaseRunLock(); }
    });
    return json(res, 202, { ok: true, message: '预约已开始，浏览器窗口会显示执行过程' });
  }
  if (req.method === 'POST' && pathname === '/api/task/install') return json(res, 200, installTask(loadConfig()));
  if (req.method === 'POST' && pathname === '/api/task/remove') return json(res, 200, removeTask());
  if (req.method === 'POST' && pathname === '/api/credentials') {
    const value = await body(req);
    return json(res, 200, { ok: true, credentials: saveCredentials(value.studentId, value.password) });
  }
  if (req.method === 'DELETE' && pathname === '/api/credentials') {
    return json(res, 200, { ok: true, credentials: deleteCredentials() });
  }
  if (req.method === 'POST' && pathname === '/api/rest-day') {
    const value = await body(req);
    const offset = Number(value.offset);
    if (![0, 1].includes(offset)) throw new Error('休息日期只能选择今天或明天');
    const result = setRestDay(offset, value.rest === true);
    log('info', `${result.date} ${result.rest ? '已设为休息日，不自动预约' : '已恢复自动预约'}`);
    return json(res, 200, { ok: true, ...result, restDays: restDayStatus() });
  }
  if (req.method === 'POST' && pathname === '/api/shutdown') {
    if (activeJob) throw new Error(`正在执行“${activeJob}”，完成前不能关闭控制面板`);
    json(res, 200, { ok: true, message: '控制面板已关闭，每日预约任务仍会运行' });
    setTimeout(() => server.close(() => process.exit(0)), 150);
    return;
  }
  return json(res, 404, { ok: false, message: '接口不存在' });
}

function serveFile(res, pathname) {
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\//, '');
  const file = path.resolve(PUBLIC_DIR, relative);
  if (!file.startsWith(PUBLIC_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404); res.end('Not found'); return;
  }
  res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const host = '127.0.0.1:' + PORT;
    if (req.headers.host !== host || (req.method !== 'GET' &&
        (req.headers.origin !== 'http://' + host || req.headers['x-reading-desk'] !== '1'))) {
      return json(res, 403, { message: '请从本机控制面板操作' });
    }
    res.setHeader('X-Frame-Options', 'DENY');
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    if (req.method === 'POST' && ['/api/run', '/api/task/install','/api/login'].includes(url.pathname)) {
      const errors = validateConfig(loadConfig());
      if (errors.length) throw new Error('请先完成使用引导。' + errors.join('，'));
    }
    if (url.pathname.startsWith('/api/')) await handleApi(req, res, url.pathname);
    else serveFile(res, url.pathname);
  } catch (error) {
    json(res, 400, { ok: false, message: error.message });
  }
});

server.on('error', error => {
  if (error.code === 'EADDRINUSE') {
    spawn('cmd.exe', ['/d', '/c', 'start', '', `http://127.0.0.1:${PORT}`], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    process.exit(0);
  }
  throw error;
});

server.listen(PORT, '127.0.0.1', () => {
  log('info', `控制面板已启动：http://127.0.0.1:${PORT}`);
  if (!process.argv.includes('--no-open')) {
    spawn('cmd.exe', ['/d', '/c', 'start', '', `http://127.0.0.1:${PORT}`], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  }
});
