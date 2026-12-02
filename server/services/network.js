'use strict';
/**
 * Utilità di rete: IP LAN del PC operatore e sonda di connettività internet
 * (usata per mostrare lo stato in dashboard e far ripartire la coda upload).
 */
const os = require('os');
const dns = require('dns').promises;
const bus = require('../bus');

// Schede virtuali/VPN che i telefoni non possono raggiungere (WSL, Hyper-V, VirtualBox, …)
const VIRTUAL = /vEthernet|WSL|Hyper-V|VirtualBox|vboxnet|VMware|vmnet|docker|br-|veth|Loopback|Bluetooth|utun|tailscale|zerotier|Npcap|TAP-|OpenVPN|WireGuard/i;

function score(name, ip) {
  if (VIRTUAL.test(name)) return 0;
  if (ip.startsWith('169.254.')) return 0;              // nessun DHCP
  let s = 10;
  if (/wi-?fi|wlan|wireless|^en\d|^eth|ethernet/i.test(name)) s += 5;
  if (ip.startsWith('172.20.10.')) s += 4;             // hotspot iPhone
  else if (ip.startsWith('192.168.')) s += 3;          // router domestici / hotspot Android
  else if (ip.startsWith('10.')) s += 2;
  return s;
}

/** IPv4 LAN ordinati: prima le interfacce reali (Wi-Fi/Ethernet), in fondo quelle virtuali */
function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal) out.push({ name, address: a.address, virtual: score(name, a.address) === 0, _s: score(name, a.address) });
    }
  }
  return out.sort((a, b) => b._s - a._s).map(({ _s, ...a }) => a);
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
