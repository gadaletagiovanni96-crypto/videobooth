'use strict';
/**
 * Event bus interno: i servizi (render, upload, takes) emettono eventi,
 * il modulo realtime li inoltra ai client Socket.IO. Evita dipendenze circolari.
 */
const { EventEmitter } = require('events');
const bus = new EventEmitter();
bus.setMaxListeners(50);
module.exports = bus;
