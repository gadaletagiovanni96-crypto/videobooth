/**
 * Mantiene lo schermo acceso.
 * 1) Screen Wake Lock API (Chrome Android, Safari iOS/iPadOS ≥ 16.4) – richiede HTTPS.
 * 2) Fallback: video muto in loop (tecnica "NoSleep") per browser più vecchi.
 * Il lock viene rilasciato dal browser quando la pagina va in background: lo
 * riacquisiamo su visibilitychange e ad ogni tocco dell'utente.
 */
export function keepAwake({ onChange = () => {} } = {}) {
  let lock = null;
  let video = null;

  async function acquire() {
    if (document.visibilityState !== 'visible') return;
    if (lock && !lock.released) return;
    if ('wakeLock' in navigator) {
      try {
        lock = await navigator.wakeLock.request('screen');
        lock.addEventListener('release', () => onChange('released'));
        onChange('wakelock');
        return;
      } catch { /* non concesso: proviamo il fallback */ }
    }
    if (!video) {
      video = document.createElement('video');
      video.src = new URL('../../vendor/nosleep.mp4', import.meta.url).href;
      video.muted = true;
      video.loop = true;
      video.playsInline = true;
      video.setAttribute('playsinline', '');
      video.setAttribute('muted', '');
      Object.assign(video.style, { position: 'fixed', left: '0', bottom: '0', width: '2px', height: '2px', opacity: '0.01', pointerEvents: 'none' });
      document.body.appendChild(video);
    }
    try { await video.play(); onChange('video'); } catch { onChange('none'); }
  }

  document.addEventListener('visibilitychange', acquire);
  document.addEventListener('click', acquire, { passive: true });
  document.addEventListener('touchend', acquire, { passive: true });
  acquire();
  return { acquire };
}

/** Richiede il fullscreen (con prefisso WebKit per iPadOS) */
export async function goFullscreen(el = document.documentElement) {
  try {
    if (document.fullscreenElement || document.webkitFullscreenElement) return;
    if (el.requestFullscreen) await el.requestFullscreen({ navigationUI: 'hide' });
    else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
  } catch { /* non supportato (es. iPhone): usare "Aggiungi a Home" */ }
}
