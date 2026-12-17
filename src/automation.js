const { roomPattern, readRoom, seatLabels } = require('./catalog');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');
const { DATA_DIR, minutes } = require('./config');
const { log } = require('./logger');
const { loadCredentials } = require('./credential-store');
const {
  loadPendingTransaction,
  beginTransaction,
  recordCreatedBooking,
  keepFailedRollbacks,
  clearPendingTransaction
} = require('./transaction-state');

const PROFILE_DIR = path.join(DATA_DIR, 'browser-profile');
const EDGE_PATHS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
];

function localDate(offset = 0) {
  const now = new Date();
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, 12, 0, 0);
  const pad = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function edgePath() {
  const found = EDGE_PATHS.find(fs.existsSync);
  if (!found) throw new Error('没有找到 Microsoft Edge，请先安装 Edge');
  return found;
}

async function launch(headless = false) {
  fs.mkdirSync(PROFILE_DIR, { recursive: true });
  return chromium.launchPersistentContext(PROFILE_DIR, {
    executablePath: edgePath(),
    headless,
    viewport: { width: 1440, height: 960 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai'
  });
}

async function getPage(context) {
  const pages = context.pages();
  return pages[0] || context.newPage();
}

async function gotoSite(page, url) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(1200);
}

function authRequired(page) {
  const origin = new URL(page.url()).origin;
  if (origin === 'https://libbooking.gzhu.edu.cn') return false;
  if (origin === 'https://newcas.gzhu.edu.cn') return true;
  throw new Error('页面不属于已支持的学校站点，已停止自动登录');
}

function friendlyAutomationError(error) {
  const message = String(error?.message || error || '未知错误');
  if (/ERR_NETWORK_ACCESS_DENIED/.test(message)) return '当前启动方式没有访问网络的权限，请关闭控制面板后双击 start.cmd 重新打开';
  if (/Target page, context or browser has been closed|existing browser session|会话.*打开/.test(message)) return '专用登录窗口仍被占用，请关闭刚才打开的预约浏览器窗口后重试';
  if (/Timeout|超时/i.test(message)) return '等待页面响应超时，请检查网络后重试';
  return message.split('\n')[0].slice(0, 240);
}

async function captchaVisible(page) {
  const selectors = [
    'input[name*="captcha" i]', 'input[id*="captcha" i]',
    '[class*="captcha"] input', '[class*="slider"][role="button"]',
    'iframe[src*="captcha" i]'
  ];
  for (const selector of selectors) {
    const item = page.locator(selector).filter({ visible: true });
    if (await item.count()) return true;
  }
  return false;
}

async function attemptAutomaticLogin(page) {
  let credentials;
  try { credentials = loadCredentials(); }
  catch (error) { return { ok: false, manual: true, message: error.message }; }
  if (!credentials) return { ok: false, manual: true, message: '尚未保存自动登录信息' };
  if (await captchaVisible(page)) return { ok: false, manual: true, message: '统一认证要求验证码，请手动完成本次登录' };

  const username = page.locator('input[name="username"], input[id="username"]').or(page.getByPlaceholder(/教工号|学号/)).filter({ visible: true }).first();
  const password = page.locator('input[type="password"], input[name="password"]').filter({ visible: true }).first();
  if (!(await username.count()) || !(await password.count())) {
    return { ok: false, manual: true, message: '统一认证页面已变化，请手动登录' };
  }

  if (!authRequired(page)) throw new Error('登录页已变化');
  await username.fill(credentials.studentId);
  if (!authRequired(page)) throw new Error('登录页已变化');
  await password.fill(credentials.password);
  if (await captchaVisible(page)) return { ok: false, manual: true, message: '统一认证要求验证码，请手动完成本次登录' };

  const submitCandidates = page.locator('button[type="submit"], input[type="submit"], #login_submit, .login-btn, [class*="login-button"]').filter({ visible: true });
  if (await submitCandidates.count()) await submitCandidates.first().click();
  else await page.getByText('登录', { exact: true }).filter({ visible: true }).first().click();

  await page.waitForTimeout(1800);
  if (!authRequired(page)) return { ok: true, message: '已使用加密保存的登录信息完成认证' };
  if (await captchaVisible(page)) return { ok: false, manual: true, message: '统一认证触发验证码，请手动完成本次登录' };
  const errorText = page.locator('.error, .login-error, #errorMsg, [class*="error-msg"]').filter({ visible: true }).first();
  const detail = await errorText.count() ? (await errorText.innerText()).trim() : '';
  return { ok: false, manual: true, message: detail || '自动登录未通过，请检查学号密码或手动登录' };
}

async function openLogin(config) {
  let context;
  try {
    context = await launch(false);
    const page = await getPage(context);
    await gotoSite(page, config.siteUrl);
    if (!authRequired(page)) {
      log('success', '登录状态有效，可以开始预约');
      return { ok: true, alreadyLoggedIn: true };
    }
    const automatic = await attemptAutomaticLogin(page);
    if (automatic.ok) {
      log('success', automatic.message);
      return { ok: true, automatic: true };
    }
    log('info', automatic.message);
    log('info', '已打开统一身份认证，请在浏览器中完成登录');
    await page.waitForURL(url => new URL(url).hostname === 'libbooking.gzhu.edu.cn', { timeout: 10 * 60 * 1000 });
    await page.waitForTimeout(1500);
    log('success', '登录成功，状态已保存在本机');
    return { ok: true };
  } catch (error) {
    throw new Error(friendlyAutomationError(error));
  } finally {
    if (context) await context.close().catch(() => {});
  }
}

async function clickText(page, text, timeout = 7000) {
  const target = page.getByText(text, { exact: true }).filter({ visible: true }).first();
  await target.waitFor({ state: 'visible', timeout });
  await target.click();
}

async function setInputValue(input, value) {
  await input.evaluate((element, next) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(element, next);
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
    element.dispatchEvent(new Event('blur', { bubbles: true }));
  }, value);
}

function dateParts(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || '');
  if (!match) throw new Error(`日期格式无效：${value}`);
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

function dateMismatch(message) {
  return Object.assign(new Error(message), { code: 'DATE_MISMATCH' });
}

async function pickerYearMonth(panel) {
  const labels = await panel.locator('.el-date-picker__header-label').allTextContents();
  const text = labels.join(' ');
  const year = /(\d{4})\s*年/.exec(text);
  const month = /(\d{1,2})\s*月/.exec(text);
  return year && month ? Number(year[1]) * 12 + Number(month[1]) - 1 : null;
}

async function chooseDateOption(page, input, targetDate) {
  if (await input.inputValue().catch(() => '') === targetDate) return;
  const target = dateParts(targetDate);
  await input.click();
  const panel = page.locator('.el-picker-panel.el-date-picker, .el-date-picker').filter({ visible: true }).last();
  try { await panel.waitFor({ state: 'visible', timeout: 2500 }); }
  catch { throw dateMismatch(`网站日期选择器没有打开，无法确认 ${targetDate}`); }

  const targetMonth = target.year * 12 + target.month - 1;
  for (let step = 0; step < 14; step += 1) {
    const currentMonth = await pickerYearMonth(panel);
    if (currentMonth === null || currentMonth === targetMonth) break;
    const selector = currentMonth < targetMonth
      ? '.el-date-picker__next-btn.el-icon-arrow-right'
      : '.el-date-picker__prev-btn.el-icon-arrow-left';
    const move = panel.locator(selector).filter({ visible: true });
    if (!(await move.count())) throw dateMismatch(`日期选择器无法切换到 ${targetDate}`);
    await move.first().click();
    await page.waitForTimeout(180);
  }
  const shownMonth = await pickerYearMonth(panel);
  if (shownMonth !== null && shownMonth !== targetMonth) throw dateMismatch(`日期选择器没有显示 ${target.year} 年 ${target.month} 月`);

  const cells = panel.locator('td.available:not(.prev-month):not(.next-month), td:not(.disabled):not(.prev-month):not(.next-month)');
  const targetCell = cells.filter({ hasText: new RegExp(`^\\s*${target.day}\\s*$`) });
  if (!(await targetCell.count())) throw dateMismatch(`日期选择器中找不到 ${targetDate}`);
  await targetCell.first().click();
  await page.waitForTimeout(700);
  const actual = await input.inputValue().catch(() => '');
  if (actual !== targetDate) throw dateMismatch(`网站实际日期仍为 ${actual || '未知'}，目标是 ${targetDate}`);
}

async function assertDialogDate(dialog, targetDate) {
  const text = await dialog.innerText().catch(() => '');
  const inputValues = await dialog.locator('input').evaluateAll(inputs => inputs.map(input => input.value));
  const dates = [...new Set(`${text}\n${inputValues.join('\n')}`.match(/\d{4}-\d{2}-\d{2}/g) || [])];
  if (dates.includes(targetDate)) return true;
  throw dateMismatch(`申请弹窗日期校验失败：显示 ${dates.join('、') || '未知日期'}，目标应为 ${targetDate}`);
}

async function setDialogDate(dialog, targetDate) {
  const candidates = dialog.locator('input').filter({ visible: true });
  const count = await candidates.count();
  for (let i = 0; i < count; i += 1) {
    const input = candidates.nth(i);
    const value = await input.inputValue().catch(() => '');
    const placeholder = await input.getAttribute('placeholder').catch(() => '');
    if (/^\d{4}-\d{2}-\d{2}$/.test(value) || /日期|date/i.test(placeholder || '')) {
      if (await input.isEditable().catch(() => false)) {
        await input.fill(targetDate);
        await input.press('Enter').catch(() => {});
        await input.blur().catch(() => {});
      }
      return true;
    }
  }
  return false;
}

function resultToast(page) {
  return page.locator('.el-message, .el-notification, [role="alert"]')
    .filter({ visible: true, hasText: /成功|失败|冲突|重复|已预约|已有预约|不可预约|已取消|已撤销|不允许|超出/ }).last();
}

async function resultMessage(page, timeout = 15000) {
  const successPrompt = page.locator('.notice_dialog, .el-message-box__wrapper, [role="dialog"]')
    .filter({ visible: true })
    .filter({ hasText: /预约提交成功/ })
    .last();
  const toast = resultToast(page);
  try {
    await successPrompt.or(toast).first().waitFor({ state: 'visible', timeout });
  } catch (error) {
    if (error.name !== 'TimeoutError') throw error;
    return null;
  }
  if (await successPrompt.count()) {
    const dismiss = successPrompt.getByRole('button', { name: '取消', exact: true })
      .or(successPrompt.getByText('取消', { exact: true }))
      .filter({ visible: true })
      .last();
    await dismiss.click({ timeout: 5000 });
    await successPrompt.waitFor({ state: 'hidden', timeout: 5000 });
    return '预约提交成功，成功提示已关闭';
  }
  return (await toast.innerText({ timeout: 1000 })).trim();
}

function resultIsSuccess(message) {
  return /预约提交成功|预约成功|申请提交成功/.test(message) && !/失败|冲突|重复|已预约|已有|不可|不能/.test(message);
}

async function checkSelection(dialog, seat, slot, copy = false) {
  const text = await dialog.innerText();
  const fields = text.split(/[^\p{L}\d_－-]+/u);
  const times = await dialog.locator('input:visible, select:visible').evaluateAll(inputs =>
    inputs.map(input => input.value.trim()).filter(value => /^\d{2}:\d{2}$/.test(value)));
  if (copy && !times.length) {
    const ranges = [...text.matchAll(/\b(\d{2}:\d{2})\s*[-–—~～至]\s*(\d{2}:\d{2})\b/g)];
    if (ranges.length === 1) times.push(ranges[0][1], ranges[0][2]);
  }
  if (!fields.includes(seat) || times.length !== 2 || times[0] !== slot.start || times[1] !== slot.end) {
    throw dateMismatch('申请窗口的座号或时段无法确认，已停止提交');
  }
}

async function submitDialog(page, dialog, timeout = 15000) {
  const submit = dialog.getByRole('button', { name: '提交', exact: true }).or(dialog.getByText('提交', { exact: true })).last();
  await resultToast(page).waitFor({ state: 'hidden', timeout: 5000 });
  let message;
  try {
    await submit.click({ timeout: 7000 });
    message = await resultMessage(page, timeout);
  } catch {
    message = null;
  }
  if (!message) throw Object.assign(new Error('提交结果未确认，已停止本轮预约，请到个人中心核对'), { code: 'SUBMISSION_UNKNOWN' });
  const ok = resultIsSuccess(message);
  return { ok, created: ok && !/已有|重复/.test(message), message };
}

async function openPersonalCenter(page) {
  const direct = page.getByText('个人中心', { exact: true }).filter({ visible: true });
  if (await direct.count()) {
    await direct.first().click();
    await page.waitForTimeout(1800);
    return;
  }
  await page.goto('https://libbooking.gzhu.edu.cn/#/ic/personalCenter', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(1800);
}

async function findReservationRow(page, booking, targetDate) {
  await page.getByText(targetDate, { exact: false }).filter({ visible: true }).first()
    .waitFor({ state: 'visible', timeout: 8000 }).catch(() => {});
  const rows = page.locator('tr, .el-table__row, [class*="reservation-item"], [class*="booking-item"]')
    .filter({ hasText: booking.seat })
    .filter({ hasText: targetDate })
    .filter({ hasText: booking.slot.start })
    .filter({ hasText: booking.slot.end });
  if (await rows.count()) return rows.first();
  return null;
}

async function tryCopySlot(page, config, slot, targetDate) {
  await openPersonalCenter(page);
  const sourceDate = localDate(config.targetDateOffset - 1);
  const rows = page.locator('tr').filter({ hasText: config.preferredSeat }).filter({ hasText: sourceDate }).filter({ hasText: slot.start }).filter({ hasText: slot.end });
  if (!(await rows.count())) return { ok: false, reason: '没有找到可复制的上一日预约' };

  const row = rows.first();
  const more = row.getByText('更多功能', { exact: true }).or(row.getByRole('button', { name: /更多功能/ }));
  await more.first().click();
  await clickText(page, '复制预约');
  const dialog = page.getByText('申请预约', { exact: true }).locator('..').locator('..').or(page.locator('[role="dialog"]')).filter({ visible: true }).last();
  await dialog.waitFor({ state: 'visible', timeout: 7000 });
  await setDialogDate(dialog, targetDate);
  await assertDialogDate(dialog, targetDate);
  await checkSelection(dialog, config.preferredSeat, slot, true);
  const result = await submitDialog(page, dialog);
  return { ...result, reason: result.message, verifiedDate: targetDate };
}

async function cancelCreatedReservation(page, config, booking, targetDate) {
  await openPersonalCenter(page);
  const row = await findReservationRow(page, booking, targetDate);
  if (!row) return { ok: false, message: `个人中心未找到 ${targetDate} ${booking.slot.start}–${booking.slot.end} ${booking.seat}` };
  let cancel = row.getByText(/取消预约|撤销预约|取消/, { exact: false }).filter({ visible: true });
  if (!(await cancel.count())) {
    const more = row.getByText('更多功能', { exact: true }).or(row.getByRole('button', { name: /更多功能/ })).filter({ visible: true });
    if (!(await more.count())) return { ok: false, message: '没有找到取消入口' };
    await more.first().click();
    cancel = page.getByText(/取消预约|撤销预约/, { exact: false }).filter({ visible: true });
  }
  if (!(await cancel.count())) return { ok: false, message: '没有找到取消预约操作' };
  await cancel.last().click();
  await page.waitForTimeout(250);
  const dialog = page.locator('[role="dialog"]').filter({ visible: true }).last();
  if (await dialog.count()) {
    const confirm = dialog.getByRole('button', { name: /确定|确认/ }).or(dialog.getByText(/确定|确认/, { exact: true })).filter({ visible: true });
    if (!(await confirm.count())) return { ok: false, message: '取消确认按钮不可用' };
    await confirm.last().click();
  }
  const message = await resultMessage(page) || '未确认撤回结果';
  return { ok: /成功|已取消|已撤销/.test(message) && !/失败/.test(message), message };
}

async function rollbackCreatedReservations(page, config, bookings, targetDate) {
  const rolledBack = [];
  const failed = [];
  for (const booking of [...bookings].reverse()) {
    const result = await cancelCreatedReservation(page, config, booking, targetDate).catch(error => ({ ok: false, message: error.message }));
    if (result.ok) {
      rolledBack.push(booking);
      log('success', `已撤回本轮预约：${booking.slot.start}–${booking.slot.end} ${booking.seat}`);
    } else {
      failed.push({ booking, message: result.message });
      log('error', `自动撤回失败：${booking.slot.start}–${booking.slot.end} ${booking.seat}`, result.message);
    }
  }
  return { rolledBack, failed };
}

async function recoverPendingTransaction(page, config) {
  const pending = loadPendingTransaction();
  if (!pending) return;
  const bookings = pending.createdBookings || [];
  if (!bookings.length) {
    clearPendingTransaction();
    return;
  }
  log('warn', `发现上次中断的预约事务，先撤回 ${bookings.length} 个已创建时段`);
  const rollback = await rollbackCreatedReservations(page, config, bookings, pending.targetDate);
  if (rollback.failed.length) {
    keepFailedRollbacks(rollback.failed);
    throw new Error(`上次中断事务仍有 ${rollback.failed.length} 个时段无法自动撤回，本次停止以避免混合预约`);
  }
  clearPendingTransaction();
  log('success', '上次中断事务已清理，可以重新执行全天预约');
}

async function setTopFilters(page, targetDate, slot) {
  const inputs = page.locator('input').filter({ visible: true });
  const count = await inputs.count();
  const timeInputs = [];
  let dateInput = null;
  for (let i = 0; i < count; i += 1) {
    const input = inputs.nth(i);
    const value = await input.inputValue().catch(() => '');
    if (/^\d{4}-\d{2}-\d{2}$/.test(value) && !dateInput) dateInput = input;
    if (/^\d{2}:\d{2}$/.test(value)) timeInputs.push(input);
  }
  if (dateInput && await dateInput.inputValue() !== targetDate) await chooseDateOption(page, dateInput, targetDate);
  if (!dateInput || await dateInput.inputValue() !== targetDate) throw new Error(`日期筛选未切换到 ${targetDate}`);
  if (timeInputs.length < 2) throw new Error('没有找到开始和结束时间控件');
  await chooseTimeOption(page, timeInputs[0], slot.start);
  const refreshedInputs = [];
  const refreshed = page.locator('input').filter({ visible: true });
  for (let i = 0; i < await refreshed.count(); i += 1) {
    const item = refreshed.nth(i);
    if (/^\d{2}:\d{2}$/.test(await item.inputValue().catch(() => ''))) refreshedInputs.push(item);
  }
  if (refreshedInputs.length < 2) throw new Error('结束时间控件在页面刷新后不可用');
  await chooseTimeOption(page, refreshedInputs[1], slot.end);
  await page.waitForTimeout(700);
}

async function chooseTimeOption(page, input, value) {
  if (await input.inputValue() === value) return;
  await input.click();
  await page.waitForTimeout(150);
  const dropdowns = page.locator('.el-select-dropdown, [role="listbox"]').filter({ visible: true });
  let option = dropdowns.getByText(value, { exact: true }).filter({ visible: true });
  if (!(await option.count())) option = page.getByText(value, { exact: true }).filter({ visible: true });
  if (!(await option.count())) throw new Error(`时间选项 ${value} 不可用`);
  await option.last().click();
  await page.waitForTimeout(250);
  if (await input.inputValue() !== value) throw new Error(`时间筛选未切换到 ${value}`);
}

async function importRoom() {
  const context = await launch(false);
  try {
    const page = await getPage(context);
    await page.goto('https://libbooking.gzhu.edu.cn/#/ic/home', { waitUntil: 'domcontentloaded' });
    const deadline = Date.now() + 600000;
    while (Date.now() < deadline && context.pages().length) {
      for (const tab of context.pages()) {
        if (!roomPattern.test(tab.url())) continue;
        const room = await readRoom(tab).catch(() => null);
        if (room) {
          await tab.waitForTimeout(900);
          const confirmed = await readRoom(tab).catch(() => null);
          if (confirmed?.url === room.url && confirmed.seats.length === room.seats.length) return confirmed;
        }
      }
      await new Promise(resolve => setTimeout(resolve, 600));
    }
    throw new Error('未读取到座位图，请重新选择区域');
  } finally {
    await context.close().catch(() => {});
  }
}

async function openArea(page, config, area) {
  if (!roomPattern.test(area)) throw new Error('请重新从官网选择区域');
  if (page.url() === area) await page.goto('about:blank');
  await gotoSite(page, area);
  if (authRequired(page)) throw Object.assign(new Error('登录状态已失效'), { code: 'AUTH_REQUIRED' });
  if (page.url() !== area) throw new Error('无法确认目标区域');
  await page.locator('input:visible').first().waitFor({timeout:12000});
}

async function clickSeatById(page, seatId) {
  const exact = page.getByText(seatId, { exact: true }).filter({ visible: true });
  if (await exact.count() > 1) throw new Error("座号不唯一");
  if (await exact.count()) {
    await exact.first().click();
    return true;
  }
  return page.evaluate(id => {
    const all = [...document.querySelectorAll('*')];
    const label = all.find(el => el.textContent?.trim() === id);
    if (!label) return false;
    const clickable = label.closest('button,a,[role="button"],[onclick],svg g') || label;
    clickable.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
    return true;
  }, seatId);
}

async function trySpecificSeatSlot(page, config, slot, targetDate, area, seat) {
  try {
    await openArea(page, config, area);
    await setTopFilters(page, targetDate, slot);
    if (!(await clickSeatById(page, seat))) return { ok: false, message: `${seat} 未出现在座位图中`, area, seat };
    const dialog = page.locator('[role="dialog"]').filter({ visible: true }).last();
    await dialog.waitFor({ state: 'visible', timeout: 1800 });
    await assertDialogDate(dialog, targetDate);
    await checkSelection(dialog, seat, slot);
    const result = await submitDialog(page, dialog);
    return { ...result, area, seat, verifiedDate: targetDate };
  } catch (error) {
    if (['AUTH_REQUIRED', 'DATE_MISMATCH', 'SUBMISSION_UNKNOWN'].includes(error.code)) throw error;
    return { ok: false, message: `${seat} 当前时段不可预约`, area, seat };
  }
}

async function collectSeatIds(page) {
  return page.evaluate(seatLabels);
}

async function dismissProbeDialog(page, dialog) {
  const cancel = dialog.getByRole('button', { name: '取消', exact: true }).or(dialog.getByText('取消', { exact: true })).filter({ visible: true });
  if (await cancel.count()) await cancel.last().click();
  else {
    const close = dialog.locator('.el-dialog__close, [aria-label="Close"], [aria-label="关闭"]').filter({ visible: true });
    if (await close.count()) await close.first().click();
  }
  await page.waitForTimeout(200);
}

async function probeSeatAvailability(page, config, area, seat, slot, targetDate) {
  try {
    await openArea(page, config, area);
    await setTopFilters(page, targetDate, slot);
    if (!(await clickSeatById(page, seat))) return false;
    const dialog = page.locator('[role="dialog"]').filter({ visible: true }).last();
    await dialog.waitFor({ state: 'visible', timeout: 2200 });
    await assertDialogDate(dialog, targetDate);
    await checkSelection(dialog, seat, slot);
    await dismissProbeDialog(page, dialog);
    return true;
  } catch (error) {
    if (error.code === 'AUTH_REQUIRED' || error.code === 'DATE_MISMATCH') throw error;
    return false;
  }
}

async function findContinuousFallback(page, config, slots, targetDate) {
  for (const { url: area, seat: chosen } of config.alternates) {
    let candidates = [chosen];
    if (!chosen) {
      await openArea(page, config, area);
      await setTopFilters(page, targetDate, slots[0]);
      candidates = (await collectSeatIds(page)).slice(0,24);
    }
    for (const seat of candidates) {
      if (area === config.area && seat === config.preferredSeat) continue;
      if (await seatCoversAllSlots(page, config, area, seat, slots, targetDate)) return { area, seat };
    }
  }
  return null;
}

async function seatCoversAllSlots(page, config, area, seat, slots, targetDate) {
  for (const slot of slots) {
    if (!(await probeSeatAvailability(page, config, area, seat, slot, targetDate))) return false;
  }
  return true;
}

function chooseAllDaySeat(preferredCoversAll, fallback) {
  if (preferredCoversAll) return { kind: 'preferred' };
  if (fallback) return { kind: 'fallback', ...fallback };
  return null;
}

function transactionSlotOrder(slots) {
  return [...slots].sort((a, b) => minutes(b.start) - minutes(a.start));
}

async function diagnosePreferredSeat(config) {
  const targetDate = localDate(config.targetDateOffset);
  let context;
  try {
    context = await launch(true);
    const page = await getPage(context);
    await gotoSite(page, config.siteUrl);
    if (authRequired(page)) {
      const automatic = await attemptAutomaticLogin(page);
      if (!automatic.ok) throw new Error(automatic.message);
      await gotoSite(page, config.siteUrl);
    }
    const slots = [...config.timeSlots].sort((a, b) => minutes(a.start) - minutes(b.start));
    const checks = [];
    for (const slot of slots) {
      const available = await probeSeatAvailability(page, config, config.area, config.preferredSeat, slot, targetDate);
      checks.push({ slot, available });
    }
    return { ok: true, targetDate, seat: config.preferredSeat, checks };
  } finally {
    if (context) await context.close().catch(() => {});
  }
}

async function inspectDateControl(config) {
  let context;
  try {
    context = await launch(true);
    const page = await getPage(context);
    await gotoSite(page, config.siteUrl);
    if (authRequired(page)) {
      const automatic = await attemptAutomaticLogin(page);
      if (!automatic.ok) throw new Error(automatic.message);
      await gotoSite(page, config.siteUrl);
    }
    await openArea(page, config, config.area);
    const dateInput = page.locator('input').filter({ visible: true });
    const inputs = await dateInput.all();
    let target = null;
    for (const input of inputs) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(await input.inputValue().catch(() => ''))) { target = input; break; }
    }
    if (!target) return { found: false };
    const before = await target.evaluate(element => ({
      value: element.value,
      readOnly: element.readOnly,
      disabled: element.disabled,
      type: element.type,
      className: element.className,
      parentHtml: (element.closest('.el-date-editor') || element.parentElement)?.outerHTML?.slice(0, 2500)
    }));
    let clickError = null;
    try { await target.click({ timeout: 3000 }); } catch (error) { clickError = error.message.split('\n')[0]; }
    await page.waitForTimeout(400);
    const overlays = await page.evaluate(() => [...document.querySelectorAll('body *')].filter(element => {
      const style = getComputedStyle(element);
      const name = String(element.className || '');
      return style.display !== 'none' && style.visibility !== 'hidden' && /date|picker|calendar|laydate/i.test(name);
    }).slice(0, 30).map(element => ({ tag: element.tagName, className: String(element.className || ''), text: (element.textContent || '').trim().slice(0, 300) })));
    let selection = null;
    try {
      await target.press('Escape').catch(() => {});
      await page.waitForTimeout(150);
      await chooseDateOption(page, target, localDate(config.targetDateOffset));
      selection = { ok: true, value: await target.inputValue() };
    } catch (error) {
      selection = { ok: false, message: error.message };
    }
    return { found: true, before, clickError, overlays, selection };
  } finally {
    if (context) await context.close().catch(() => {});
  }
}

async function runBooking(config, options = {}) {
  const targetDate = localDate(config.targetDateOffset);
  const results = [];
  let context;
  log('info', `开始预约 ${targetDate}，共 ${config.timeSlots.length} 个时段`);
  try {
    context = await launch(options.headless ?? config.headlessScheduled);
    const page = await getPage(context);
    await gotoSite(page, config.siteUrl);
    if (authRequired(page)) {
      const automatic = await attemptAutomaticLogin(page);
      if (!automatic.ok) throw Object.assign(new Error(automatic.message), { code: 'AUTH_REQUIRED' });
      log('success', automatic.message);
      await gotoSite(page, config.siteUrl);
    }
    await recoverPendingTransaction(page, config);

    const slots = [...config.timeSlots].sort((a, b) => minutes(a.start) - minutes(b.start));
    log('info', `先检查 ${config.preferredSeat} 是否能覆盖全天所有时段`);
    const preferredCoversAll = slots.length > 0 && await seatCoversAllSlots(page, config, config.area, config.preferredSeat, slots, targetDate);
    let fallback = null;
    if (!preferredCoversAll) {
      log('info', `${config.preferredSeat} 不能覆盖全天，开始寻找全天可用的同一备选座位`);
      fallback = await findContinuousFallback(page, config, slots, targetDate);
    }
    const selection = chooseAllDaySeat(preferredCoversAll, fallback);
    if (!selection) {
      for (const slot of slots) results.push({ slot, ok: false, message: '没有任何一个座位能覆盖全天所有时段' });
      log('error', '未找到全天唯一座位，本次没有提交任何预约');
    } else {
      const selectedArea = selection.kind === 'preferred' ? config.area : selection.area;
      const selectedSeat = selection.kind === 'preferred' ? config.preferredSeat : selection.seat;
      log('success', `全天唯一座位已锁定：${selectedArea} ${selectedSeat}`);
      const createdBookings = [];
      beginTransaction({ targetDate, area: selectedArea, seat: selectedSeat, slots });
      const attempted = new Set();
      for (const slot of transactionSlotOrder(slots)) {
        const label = `${slot.start}–${slot.end}`;
        attempted.add(label);
        let result = null;
        if (selection.kind === 'preferred' && config.copyFirst) {
          try {
            result = await tryCopySlot(page, config, slot, targetDate);
            if (result.ok) log('success', `${label} 已通过复制预约完成`);
            else log('info', `${label} 无法复制，改用普通选座`, result.reason);
          } catch (error) {
            if (error.code === 'SUBMISSION_UNKNOWN') throw error;
            log('warn', `${label} 复制预约失败，改用普通选座`, error.message);
          }
        }
        if (!result?.ok) result = await trySpecificSeatSlot(page, config, slot, targetDate, selectedArea, selectedSeat);
        results.push({ slot, ...result, area: selectedArea, seat: selectedSeat });
        const audit = result.verifiedDate ? `${result.message}；弹窗日期已确认 ${result.verifiedDate}` : result.message;
        log(result.ok ? 'success' : 'error', `${label} ${selectedSeat} ${result.ok ? '预约成功' : '预约失败'}`, audit);
        if (result.ok && result.created) {
          const booking = { slot, area: selectedArea, seat: selectedSeat };
          createdBookings.push(booking);
          recordCreatedBooking(booking);
        }
        if (!result.ok) {
          if (createdBookings.length) {
            log('warn', '全天方案未完整成功，开始撤回本轮已创建预约');
            const rollback = await rollbackCreatedReservations(page, config, createdBookings, targetDate);
            keepFailedRollbacks(rollback.failed);
            for (const item of results) {
              if (rollback.rolledBack.some(x => x.slot.start === item.slot.start && x.slot.end === item.slot.end)) {
                item.ok = false;
                item.rolledBack = true;
                item.message = '后续时段失败，本段已自动撤回';
              }
            }
          }
          if (!createdBookings.length) clearPendingTransaction();
          break;
        }
      }
      for (const slot of slots) {
        const label = `${slot.start}–${slot.end}`;
        if (!attempted.has(label)) results.push({ slot, ok: false, area: selectedArea, seat: selectedSeat, message: '全天方案失败，未继续提交本时段' });
      }
      results.sort((a, b) => minutes(a.slot.start) - minutes(b.slot.start));
      if (results.length === slots.length && results.every(item => item.ok)) clearPendingTransaction();
    }
  } catch (error) {
    const message = friendlyAutomationError(error);
    log('error', message, error.stack);
    return { ok: false, code: error.code || 'RUN_FAILED', message, targetDate, results };
  } finally {
    if (context) await context.close().catch(() => {});
  }
  const successCount = results.filter(x => x.ok).length;
  return {
    ok: successCount === config.timeSlots.length,
    partial: successCount > 0 && successCount < config.timeSlots.length,
    message: `${successCount}/${config.timeSlots.length} 个时段预约成功`,
    targetDate,
    results
  };
}

module.exports = { importRoom, openLogin, runBooking, localDate, PROFILE_DIR, friendlyAutomationError, chooseAllDaySeat, transactionSlotOrder, diagnosePreferredSeat, inspectDateControl, checkSelection, submitDialog };
