const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./config');

const listeners = new Set();
const recent = [];

function log(level, message, details) {
  const entry = { at: new Date().toISOString(), level, message, ...(details ? { details } : {}) };
  recent.push(entry);
  if (recent.length > 200) recent.shift();
  fs.mkdirSync(path.join(DATA_DIR, 'logs'), { recursive: true });
  const day = entry.at.slice(0, 10);
  fs.appendFileSync(path.join(DATA_DIR, 'logs', `${day}.jsonl`), `${JSON.stringify(entry)}\n`, 'utf8');
  for (const listener of listeners) listener(entry);
  console.log(`[${entry.at}] ${level.toUpperCase()} ${message}`);
  return entry;
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

module.exports = { log, recent, subscribe };
