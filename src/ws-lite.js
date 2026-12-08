// Minimal WebSocket client for Node/Electron main (no dependencies).
// Supports wss:// text frames, ping/pong, close, fragmented messages. No compression.
const tls = require('tls');
const crypto = require('crypto');
const { EventEmitter } = require('events');

class WSLite extends EventEmitter {
  constructor(url, headers = {}) {
    super();
    const u = new URL(url);
    this.host = u.hostname;
    this.port = +u.port || 443;
    this.path = (u.pathname || '/') + (u.search || '');
    this.headers = headers;
    this.buf = Buffer.alloc(0);
    this.frags = [];
    this.open = false;
    this.closed = false;
    this._connect();
  }

  _connect() {
    const key = crypto.randomBytes(16).toString('base64');
    this.sock = tls.connect({ host: this.host, port: this.port, servername: this.host }, () => {
      const extra = Object.entries(this.headers).map(([k, v]) => `${k}: ${v}\r\n`).join('');
      this.sock.write(
        `GET ${this.path} HTTP/1.1\r\nHost: ${this.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
        `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\nUser-Agent: MidnightMarket\r\n${extra}\r\n`);
    });
    let handshake = true;
    this.sock.on('data', (chunk) => {
      this.buf = Buffer.concat([this.buf, chunk]);
      if (handshake) {
        const end = this.buf.indexOf('\r\n\r\n');
        if (end < 0) return;
        const head = this.buf.slice(0, end).toString();
        this.buf = this.buf.slice(end + 4);
        if (!/^HTTP\/1\.1 101/.test(head)) { this._fail(new Error('Handshake failed: ' + head.split('\r\n')[0])); return; }
        handshake = false;
        this.open = true;
        this.emit('open');
      }
      this._parse();
    });
    this.sock.on('error', (e) => this._fail(e));
    this.sock.on('close', () => this._closed(1006, 'socket closed'));
    this.sock.setKeepAlive(true, 30000);
  }

  _parse() {
    for (;;) {
      if (this.buf.length < 2) return;
      const b0 = this.buf[0], b1 = this.buf[1];
      const fin = (b0 & 0x80) !== 0, op = b0 & 0x0f, masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f, off = 2;
      if (len === 126) { if (this.buf.length < 4) return; len = this.buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (this.buf.length < 10) return; len = Number(this.buf.readBigUInt64BE(2)); off = 10; }
      let mask = null;
      if (masked) { if (this.buf.length < off + 4) return; mask = this.buf.slice(off, off + 4); off += 4; }
      if (this.buf.length < off + len) return;
      let payload = this.buf.slice(off, off + len);
      this.buf = this.buf.slice(off + len);
      if (mask) { payload = Buffer.from(payload); for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3]; }
      if (op === 0x8) { const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005; this._send(0x8, payload.slice(0, 2)); this._closed(code, payload.slice(2).toString()); return; }
      if (op === 0x9) { this._send(0xA, payload); continue; }
      if (op === 0xA) continue;
      if (op === 0x1 || op === 0x2 || op === 0x0) {
        this.frags.push(payload);
        if (fin) { const msg = Buffer.concat(this.frags); this.frags = []; this.emit('message', msg.toString('utf8')); }
      }
    }
  }

  _send(op, payload) {
    if (!this.sock || this.sock.destroyed) return;
    const len = payload.length;
    let head;
    if (len < 126) { head = Buffer.alloc(2); head[1] = 0x80 | len; }
    else if (len < 65536) { head = Buffer.alloc(4); head[1] = 0x80 | 126; head.writeUInt16BE(len, 2); }
    else { head = Buffer.alloc(10); head[1] = 0x80 | 127; head.writeBigUInt64BE(BigInt(len), 2); }
    head[0] = 0x80 | op;
    const mask = crypto.randomBytes(4);
    const body = Buffer.from(payload);
    for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
    this.sock.write(Buffer.concat([head, mask, body]));
  }

  send(text) { if (this.open) this._send(0x1, Buffer.from(String(text), 'utf8')); }

  close(code = 1000) {
    if (this.closed) return;
    try { const b = Buffer.alloc(2); b.writeUInt16BE(code, 0); this._send(0x8, b); } catch {}
    setTimeout(() => { try { this.sock.destroy(); } catch {} }, 500);
    this._closed(code, 'client close');
  }

  _fail(e) { this.emit('error', e); this._closed(1006, e.message); }
  _closed(code, reason) {
    if (this.closed) return;
    this.closed = true; this.open = false;
    try { this.sock.destroy(); } catch {}
    this.emit('close', code, reason);
  }
}

module.exports = WSLite;
