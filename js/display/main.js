/**
 * Display QR per gli ospiti (iPad o qualsiasi schermo).
 * Riceve dalla regia logo, nome evento, colori e link della cartella Drive e si aggiorna
 * in tempo reale. L'ultima configurazione resta salvata: se la regia si scollega il QR
 * rimane visibile.
 */
import { connect, parseRoomHash } from '../shared/net.js';
import { keepAwake, goFullscreen } from '../shared/wakelock.js';
import { qrSvg } from '../shared/qr.js';
import { $ } from '../shared/ui.js';

const CACHE_KEY = 'vb-display-cache';
const roomInfo = parseRoomHash();

function render(d) {
  if (!d) return;
  const root = document.documentElement.style;
  root.setProperty('--display-bg', d.bgColor || '#0b0b12');
  root.setProperty('--display-accent', d.accentColor || '#ff3d7f');
  document.querySelector('meta[name="theme-color"]').content = d.bgColor || '#0b0b12';
  $('#eventName').textContent = d.name || '';
  $('#subtitle').textContent = d.subtitle || '';
  document.title = `${d.name || 'Video Booth'} · Display`;
  const logo = $('#logo');
  if (d.logo) { logo.src = d.logo; logo.classList.remove('hidden'); } else logo.classList.add('hidden');
  $('#qrCard').classList.toggle('hidden', !d.qrUrl);
  $('#noQr').classList.toggle('hidden', !!d.qrUrl);
  $('#noQr').textContent = 'Cartella Drive non ancora creata sulla regia';
  if (d.qrUrl) $('#qr').innerHTML = qrSvg(d.qrUrl, { margin: 1 });
}

try { render(JSON.parse(localStorage.getItem(CACHE_KEY))); } catch { /* */ }

if (!roomInfo) {
  $('#noRoom').classList.remove('hidden');
} else {
  const net = connect(roomInfo, 'display');
  let regia = null;
  const dot = $('#status .dot');
  const setDot = () => { dot.className = `dot ${regia ? 'ok' : 'err'}`; };
  setDot();
  net.on('hello', (d, peerId) => { if (d?.role === 'regia') { regia = peerId; setDot(); } });
  net.onPeer((peerId, joined) => { if (!joined && peerId === regia) { regia = null; setDot(); } });
  net.on('display', (d) => {
    render(d);
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(d)); } catch { /* spazio */ }
  });
}

keepAwake();
document.addEventListener('click', () => { goFullscreen(); $('#tapHint').classList.add('gone'); });
setTimeout(() => $('#tapHint').classList.add('gone'), 15000);
