// Relay Nostr minimale SOLO PER TEST LOCALI (nessuna verifica firme, eventi in memoria per 5 minuti).
// In produzione l'app usa i relay Nostr pubblici predefiniti di Trystero.
// Uso: node tools/test-relay.mjs [porta]  → ws://localhost:7777
import { WebSocketServer } from 'ws';

const port = Number(process.argv[2] || 7777);
const wss = new WebSocketServer({ port });
const events = [];
const subs = new Map(); // ws → Map(subId → filter)

const matches = (f, ev) =>
  (!f.kinds || f.kinds.includes(ev.kind)) &&
  (!f.since || ev.created_at >= f.since) &&
  Object.entries(f).filter(([k]) => k.startsWith('#')).every(([k, vals]) =>
    ev.tags.some((t) => t[0] === k.slice(1) && vals.includes(t[1])));

wss.on('connection', (ws) => {
  subs.set(ws, new Map());
  ws.on('message', (raw) => {
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    const [type, a, b] = msg;
    if (type === 'REQ') {
      subs.get(ws).set(a, b || {});
      for (const ev of events) if (matches(b || {}, ev)) ws.send(JSON.stringify(['EVENT', a, ev]));
      ws.send(JSON.stringify(['EOSE', a]));
    } else if (type === 'CLOSE') {
      subs.get(ws).delete(a);
    } else if (type === 'EVENT') {
      const ev = a;
      events.push(ev);
      while (events.length && events[0].created_at < Date.now() / 1000 - 300) events.shift();
      ws.send(JSON.stringify(['OK', ev.id, true, '']));
      for (const [client, s] of subs) for (const [id, f] of s) if (matches(f, ev)) client.send(JSON.stringify(['EVENT', id, ev]));
    }
  });
  ws.on('close', () => subs.delete(ws));
});
console.log(`Relay di test su ws://localhost:${port}`);
