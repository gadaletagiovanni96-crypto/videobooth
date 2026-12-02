/**
 * Connessione Socket.IO con riconnessione automatica.
 * Ad ogni (ri)connessione invia `hello` con ruolo e stato corrente, così il server
 * ricostruisce lo stato del client anche dopo un blackout Wi-Fi.
 */
export function connect(role, getInfo = () => ({})) {
  // eslint-disable-next-line no-undef
  const socket = io({
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionDelay: 500,
    reconnectionDelayMax: 3000,
    timeout: 5000,
  });
  socket.on('connect', () => socket.emit('hello', { role, ...getInfo() }));
  return socket;
}

/** Identificativo stabile del dispositivo (persistito in localStorage) */
export function deviceId(prefix) {
  const key = `vb-device-${prefix}`;
  try {
    let v = localStorage.getItem(key);
    if (!v) { v = `${prefix}-${Math.random().toString(36).slice(2, 8)}`; localStorage.setItem(key, v); }
    return v;
  } catch { return `${prefix}-${Math.random().toString(36).slice(2, 8)}`; }
}
