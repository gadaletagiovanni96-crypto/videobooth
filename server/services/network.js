'use strict';
/**
 * Utilità di rete: IP LAN del PC operatore e sonda di connettività internet
 * (usata per mostrare lo stato in dashboard e far ripartire la coda upload).
 */
const os = require('os');
const dns = require('dns').promises;
const bus = require('../bus');

function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal) out.push({ name, address: a.address });
    }
  }
  return out;
}

let online = null;
async function probe() {
  let ok;
  try {
    await Promise.race([
      dns.resolve4('www.googleapis.com'),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 4000)),
    ]);
    ok = true;
  } catch { ok = false; }
  if (ok !== online) {
    const wasOffline = online === false;
    online = ok;
    bus.emit('internet', online);
    if (online && wasOffline) bus.emit('internet:restored');
  }
  return online;
}

function startInternetProbe(intervalMs = 15000) {
  probe();
  setInterval(probe, intervalMs).unref();
}

module.exports = { lanAddresses, startInternetProbe, isOnline: () => online };
