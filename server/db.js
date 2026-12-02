'use strict';
/**
 * Database JSON persistente, con scrittura atomica (tmp + rename) e debounce.
 * Sufficiente per centinaia/migliaia di record e zero dipendenze native.
 */
const fs = require('fs');
const path = require('path');
const { DB_FILE } = require('./config');

const DEFAULTS = () => ({
  version: 1,
  settings: { activeEventId: null },
  events: [],
  assets: [], // { id, type: 'overlay'|'audio'|'logo', name, file, createdAt }
  takes: [],
});

let data = DEFAULTS();
let timer = null;

function load() {
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
  if (fs.existsSync(DB_FILE)) {
    try {
      data = { ...DEFAULTS(), ...JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) };
    } catch (err) {
      const backup = `${DB_FILE}.corrupt-${Date.now()}`;
      fs.copyFileSync(DB_FILE, backup);
      console.error(`[db] db.json illeggibile, backup in ${backup}:`, err.message);
      data = DEFAULTS();
    }
  }
  flush();
  return data;
}

function flush() {
  clearTimeout(timer);
  timer = null;
  const tmp = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, DB_FILE);
}

function save() {
  if (!timer) timer = setTimeout(flush, 150);
}

module.exports = {
  load,
  save,
  flush,
  get data() { return data; },
};
