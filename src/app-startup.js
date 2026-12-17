const fs = require('fs');
const path = require('path');
const { ROOT, DATA_DIR } = require('./config');

const STARTUP_DIR = path.join(
  process.env.APPDATA || DATA_DIR,
  'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup'
);
const APP_STARTUP_PATH = path.join(STARTUP_DIR, 'GZHU Reading Desk UI.cmd');
const LEGACY_APP_STARTUP_PATH = path.join(STARTUP_DIR, 'GZHU Reading Desk UI.vbs');

function syncAppStartup(enabled) {
  if (!enabled) {
    fs.rmSync(APP_STARTUP_PATH, { force: true });
    fs.rmSync(LEGACY_APP_STARTUP_PATH, { force: true });
    return { enabled: false, installed: false };
  }
  fs.mkdirSync(path.dirname(APP_STARTUP_PATH), { recursive: true });
  const launcher = path.join(ROOT, 'start-background.vbs');
  // cmd.exe otherwise reads this UTF-8 path using the legacy Chinese code page
  // and corrupts characters such as “图书馆预约”. Switch code pages before the
  // path-containing line is parsed.
  fs.writeFileSync(APP_STARTUP_PATH, `@echo off\r\nchcp 65001 >nul\r\nwscript.exe "${launcher}"\r\n`, 'utf8');
  fs.rmSync(LEGACY_APP_STARTUP_PATH, { force: true });
  return { enabled: true, installed: true };
}

function appStartupStatus(config) {
  return {
    enabled: config.launchAtLogin === true,
    installed: fs.existsSync(APP_STARTUP_PATH)
  };
}

module.exports = { APP_STARTUP_PATH, LEGACY_APP_STARTUP_PATH, syncAppStartup, appStartupStatus };
