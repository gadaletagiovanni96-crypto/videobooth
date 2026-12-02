/**
 * Display QR (iPad). Riceve `display:update` dal server e si aggiorna in tempo reale.
 * L'ultima configurazione è salvata in localStorage: se il server non è raggiungibile
 * dopo un ricaricamento il QR resta visibile.
 */
import { connect, deviceId } from '/shared/socket.js';
import { keepAwake, goFullscreen } from '/shared/wakelock.js';
import { $ } from '/shared/ui.js';

const CACHE_KEY = 'vb-display-cache';

function render(d) {
  if (!d) return;
  document.documentElement.style.setProperty('--display-bg', d.bgColor || '#0b0b12');
  document.documentElement.style.setProperty('--display-accent', d.accentColor || '#ff3d7f');
  document.querySelector('meta[name="theme-color"]').content = d.bgColor || '#0b0b12';
  $('#eventName').textContent = d.name || '';
  $('#subtitle').textContent = d.subtitle || '';
  document.title = `${d.name || 'Video Booth'} · Display`;

  const logo = $('#logo');
  if (d.logoUrl) { logo.src = d.logoUrl; logo.classList.remove('hidden'); } else logo.classList.add('hidden');

  const hasQr = !!d.qrSvg;
  $('#qrCard').classList.toggle('hidden', !hasQr);
  $('#noQr').classList.toggle('hidden', hasQr);
  if (hasQr) $('#qr').innerHTML = d.qrSvg; // SVG generato dal server (fidato)
}

try { render(JSON.parse(localStorage.getItem(CACHE_KEY))); } catch { /* nessuna cache */ }

const socket = connect('display', () => ({ deviceId: deviceId('display') }));
const dot = $('#status .dot');
socket.on('connect', () => { dot.className = 'dot ok'; });
socket.on('disconnect', () => { dot.className = 'dot err'; });
socket.on('connect_error', () => { dot.className = 'dot err'; });
socket.on('display:update', (d) => {
  render(d);
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(d)); } catch { /* quota */ }
});

keepAwake();
document.addEventListener('click', () => {
  goFullscreen();
  $('#tapHint').classList.add('gone');
});
setTimeout(() => $('#tapHint').classList.add('gone'), 15000);
