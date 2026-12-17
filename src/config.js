const { roomPattern } = require('./catalog');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const EXAMPLE_PATH = path.join(DATA_DIR, 'config.example.json');

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function defaults() {
  return JSON.parse(fs.readFileSync(EXAMPLE_PATH, 'utf8'));
}

function loadConfig() {
  ensureDataDir();
  if (!fs.existsSync(CONFIG_PATH)) return defaults();
  return { ...defaults(), ...JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) };
}

function minutes(value) {
  const match = /^(\d{2}):(\d{2})$/.exec(value || '');
  if (!match) return NaN;
  return Number(match[1]) * 60 + Number(match[2]);
}

function validateConfig(config) {
  const errors = [];
  if (config.siteUrl !== defaults().siteUrl) errors.push('仅支持广州大学图书馆预约官网');
  if (config.targetDateOffset !== 1) errors.push('仅支持次日预约');
  if (!config.building?.trim()) errors.push('请填写楼层');
  if (!config.weekdays?.length) errors.push('请至少选择一个运行日');
  const rooms = config.rooms || [];
  if (rooms.some(room => !roomPattern.test(room.url) || !Array.isArray(room.seats))) errors.push('区域数据异常，请重新选择');
  if (!rooms.some(room => room.url === config.area && room.seats.includes(config.preferredSeat))) errors.push('请选择本区域的座位');
  for (const item of config.alternates || []) {
    if (!rooms.some(room => room.url === item.url && (!item.seat || room.seats.includes(item.seat)))) errors.push('请重新选择备选座位');
  }
  if (!config.area?.trim()) errors.push('请填写预约区域');
  if (!config.preferredSeat?.trim()) errors.push('请填写固定座位');
  if (!Array.isArray(config.timeSlots) || config.timeSlots.length === 0) errors.push('至少需要一个预约时段');
  for (const [index, slot] of (config.timeSlots || []).entries()) {
    const start = minutes(slot.start);
    const end = minutes(slot.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) errors.push(`第 ${index + 1} 个时段无效`);
    else if (end >= 1440 || Number(slot.start.slice(-2)) > 59 || Number(slot.end.slice(-2)) > 59) errors.push('时间格式无效');
    else if (end - start < 60) errors.push('单次预约至少 60 分钟');
    else if (end - start > 240) errors.push(`第 ${index + 1} 个时段超过单次 4 小时限制`);
  }
  const ordered = [...(config.timeSlots || [])].sort((a, b) => minutes(a.start) - minutes(b.start));
  for (let i = 1; i < ordered.length; i += 1) {
    if (minutes(ordered[i].start) < minutes(ordered[i - 1].end)) errors.push('预约时段不能重叠');
  }
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(config.runTime || '')) errors.push('每日运行时间无效');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(config.retryUntil || '')) errors.push('补约截止时间无效');
  if (!Number.isInteger(config.retryIntervalMinutes) || config.retryIntervalMinutes < 5 || config.retryIntervalMinutes > 120) errors.push('补约间隔必须是 5–120 分钟');
  if (minutes(config.retryUntil) <= minutes(config.runTime)) errors.push('补约截止时间必须晚于每日运行时间');
  return errors;
}

function saveConfig(config) {
  ensureDataDir();
  const normalized = {
    ...defaults(),
    ...Object.fromEntries(Object.keys(defaults()).filter(key => Object.hasOwn(config, key)).map(key => [key, config[key]])),
    fallbackAreas: [...new Set((config.alternates || []).map(item => item.url))],
    timeSlots: (config.timeSlots || []).map(x => ({ start: x.start, end: x.end })),
    weekdays: (config.weekdays || []).map(Number).filter(x => x >= 0 && x <= 6)
  };
  const errors = validateConfig(normalized);
  if (errors.length) throw new Error(errors.join('；'));
  fs.writeFileSync(CONFIG_PATH, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8');
  return normalized;
}

module.exports = { ROOT, DATA_DIR, CONFIG_PATH, loadConfig, saveConfig, validateConfig, minutes };
