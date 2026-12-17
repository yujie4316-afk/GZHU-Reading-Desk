const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { checkSelection, submitDialog } = require('../src/automation');

let browser;
before(async () => { browser = await chromium.launch({ channel: 'msedge' }); });
after(async () => { await browser?.close(); });

async function fixture(context, content) {
  const page = await browser.newPage();
  context.after(() => page.close());
  await page.setContent('<div id="apply"><p>图书馆一楼/1E-012</p>' + content + '<button>提交</button></div>');
  return { page, dialog: page.locator('#apply') };
}

test('a delayed receipt is acknowledged and dismissed exactly once', async context => {
  const { page, dialog } = await fixture(context, '');
  await page.evaluate(() => {
    window.clicks = 0;
    document.querySelector('button').onclick = () => {
      window.clicks++;
      setTimeout(() => {
        const notice = document.createElement('div');
        notice.className = 'notice_dialog';
        notice.innerHTML = '预约提交成功<button>取消</button>';
        notice.querySelector('button').onclick = () => notice.remove();
        document.body.append(notice);
      }, 1500);
    };
  });
  assert.equal((await submitDialog(page, dialog)).created, true);
  assert.equal(await page.locator('.notice_dialog').count(), 0);
  assert.equal(await page.evaluate(() => window.clicks), 1);
});

test('no receipt stops submission and explicit conflicts remain failures', async context => {
  const { page, dialog } = await fixture(context, '');
  await assert.rejects(submitDialog(page, dialog, 150), { code: 'SUBMISSION_UNKNOWN' });
  await page.evaluate(() => {
    document.querySelector('button').onclick = () => {
      document.body.insertAdjacentHTML('beforeend','<div role="alert">预约冲突</div>');
    };
  });
  assert.equal((await submitDialog(page, dialog)).ok, false);
});

test('only the selected start and end in order authorize an ordinary booking', async context => {
  const { dialog } = await fixture(context, '<p>当前时间 08:00</p><input hidden value="08:00"><input value="09:00"><input value="12:00">');
  const verify = () => checkSelection(dialog, '1E-012', {start:'08:00',end:'12:00'});
  await assert.rejects(verify(), {code:'DATE_MISMATCH'});
  await dialog.locator('input:visible').first().fill('08:00');
  await verify();
  await assert.rejects(checkSelection(dialog,'1E-012',{start:'12:00',end:'08:00'}));
});

test('copy dialogs require a single unambiguous range', async context => {
  const { dialog } = await fixture(context, '<p>申请时间 08:00 - 12:00</p>');
  const slot = {start:'08:00',end:'12:00'};
  await checkSelection(dialog, '1E-012', slot, true);
  await assert.rejects(checkSelection(dialog, '1E-012', slot));
  await dialog.evaluate(element => element.append(' 09:00 - 13:00'));
  await assert.rejects(checkSelection(dialog, '1E-012', slot, true));
});
