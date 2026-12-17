const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { readRoom } = require('../src/catalog');
const { validateConfig } = require('../src/config');
const defaults = require('../data/config.example.json');
const fs = require('node:fs');
const path = require('node:path');

test('first run, official room import, linked seats, save and restart', async () => {
  const browser = await chromium.launch({channel:'msedge'});
  try {
    const page = await browser.newPage({viewport:{width:390,height:844}});
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const source = await browser.newPage();
    await source.route('**/*', route => route.fulfill({contentType:'text/html; charset=utf-8',body:
      '<p>每周开放日</p><h2>三楼南面（A区）</h2><p>座位预约</p><span>3A-010</span><span>3A-002</span><span>2026-08-23</span><span hidden>3A-000</span>'}));
    await source.goto('https://libbooking.gzhu.edu.cn/#/ic/seatPredetermine/12');
    const room = await readRoom(source);
    assert.deepEqual(room.seats,['3A-002','3A-010']);
    assert.equal(room.title,'三楼南面（A区）');
    let config = defaults;
    let imports = 0;
    await page.route('**/*', async route => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname === '/api/status') return route.fulfill({json:{config,task:{installed:false}}});
      if (pathname === '/api/room') return route.fulfill({json:imports++ ? {url:room.url+'3',title:'一楼',seats:['101-001']} : room});
      if (pathname === '/api/config') {
        config = route.request().postDataJSON();
        return route.fulfill({json:{config}});
      }
      if (['/','/styles.css','/app.js','/reading.svg'].includes(pathname)) return route.fulfill({path:path.join(__dirname,'../public',pathname==='/'?'index.html':pathname)});
      errors.push(pathname);
      return route.abort();
    });
    await page.goto('http://127.0.0.1:41725/');
    await page.click('#next');
    assert.equal(await page.innerText('#step'),'01 / 03');
    await page.click('#importRoom');
    await page.selectOption('#preferredSeat','3A-010');
    await page.click('#importRoom');
    await page.selectOption('#backupSeat','101-001');
    await page.click('#addBackup');
    await page.click('#next');
    await page.click('[data-preset=future]');
    await page.click('#next');
    await page.click('#next');
    await page.waitForSelector('#runButton');
    assert.deepEqual(validateConfig(config),[]);
    assert.equal(config.preferredSeat,'3A-010');
    assert.equal(config.alternates[0].seat,'101-001');
    assert.equal(config.timeSlots.at(-1).end,'21:45');
    await page.reload();
    await page.waitForSelector('#runButton');
    assert.equal(await page.innerText('#heroSeat'),'3A-010');
    await page.click('#guide');
    await page.click('#backups button');
    assert.equal(await page.locator('#backups li').count(),0);
    await page.click('#back');
    assert.match(await page.innerText('#backups'),/101-001/);
    await page.click('#saveButton');
    await page.waitForFunction(() => document.querySelector('#toast').textContent === '所有设置已保存');
    assert.equal(config.alternates[0].seat,'101-001');
    await page.selectOption('#area',room.url+'3');
    assert.equal(await page.inputValue('#preferredSeat'),'');
    assert.ok(validateConfig({...config,area:room.url+'3'}).length);
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
});
