const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./config');

const REST_DAYS_PATH = path.join(DATA_DIR, 'rest-days.json');

function dateKey(date = new Date(), offset = 0) {
  const value = new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset, 12, 0, 0);
  const pad = number => String(number).padStart(2, '0');
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

function loadRestDays(now = new Date()) {
  let dates = [];
  try { dates = JSON.parse(fs.readFileSync(REST_DAYS_PATH, 'utf8')).dates || []; }
  catch {}
  const today = dateKey(now);
  return [...new Set(dates.map(String).filter(date => date >= today))].sort();
}

function saveRestDays(dates) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(REST_DAYS_PATH, `${JSON.stringify({ dates: [...new Set(dates)].sort() }, null, 2)}\n`, 'utf8');
}

function setRestDay(offset, rest, now = new Date()) {
  const date = dateKey(now, offset);
  const dates = loadRestDays(now).filter(item => item !== date);
  if (rest) dates.push(date);
  saveRestDays(dates);
  return { date, rest: Boolean(rest), dates: dates.sort() };
}

function isRestDay(date, now = new Date()) {
  return loadRestDays(now).includes(date);
}

function restDayStatus(now = new Date()) {
  const dates = loadRestDays(now);
  const today = dateKey(now, 0);
  const tomorrow = dateKey(now, 1);
  return {
    dates,
    today: { date: today, rest: dates.includes(today) },
    tomorrow: { date: tomorrow, rest: dates.includes(tomorrow) }
  };
}

module.exports = { REST_DAYS_PATH, dateKey, loadRestDays, setRestDay, isRestDay, restDayStatus };
