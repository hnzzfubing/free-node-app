'use strict';
/**
 * free-node-app
 *  GET /     -> "ok"
 *  GET /sub  -> base64(vless://...US...\nvless://...SG...)
 *  WS  /ws   -> VLESS over WebSocket (TCP command only)
 *
 * Required env:
 *  UUID            VLESS user UUID (never hard-code it in a public repo)
 * Optional env:
 *  PORT            extra port to listen on (8080 is always listened on too)
 *  NODE_US_HOST    public hostname of the US (California) service
 *  NODE_SG_HOST    public hostname of the Singapore service
 *  SUB_TOKEN       if set, /sub requires ?token=<SUB_TOKEN>
 */
const http = require('http');
const net = require('net');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const UUID = (process.env.UUID || '').trim().toLowerCase();
const NODE_US_HOST = (process.env.NODE_US_HOST || '').trim();
const NODE_SG_HOST = (process.env.NODE_SG_HOST || '').trim();
const SUB_TOKEN = (process.env.SUB_TOKEN || '').trim();

if (!UUID) {
  console.warn('[warn] UUID env is not set: /ws will reject every client and /sub will be empty. Set UUID before deploying.');
}

function uuidToBytes(uuid) {
  const hex = uuid.replace(/-/g, '');
  if (!/^[0-9a-f]{32}$/.test(hex)) return null;
  return Buffer.from(hex, 'hex');
}
const UUID_BYTES = UUID ? uuidToBytes(UUID) : null;

function buildNodeLink(host, remark) {
  const q = new URLSearchParams({
    encryption: 'none',
    security: 'tls',
    type: 'ws',
    host,
    path: '/ws',
    sni: host,
  });
  return `vless://${UUID}@${host}:443?${q.toString()}#${encodeURIComponent(remark)}`;
}

function subscriptionBody(req) {
  if (!UUID) return '';
  const lines = [];
  if (NODE_US_HOST) lines.push(buildNodeLink(NODE_US_HOST, '美国加利福尼亚机房'));
  if (NODE_SG_HOST) lines.push(buildNodeLink(NODE_SG_HOST, '新加坡机房'));
  if (lines.length === 0) {
    // Before both hostnames are known, fall back to this service's own host.
    const host = (req.headers.host || '').split(':')[0];
    if (host) lines.push(buildNodeLink(host, '节点'));
  }
  return Buffer.from(lines.join('\n'), 'utf8').toString('base64');
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://localhost');
  if (url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('ok');
    return;
  }
  if (url.pathname === '/sub') {
    if (SUB_TOKEN && url.searchParams.get('token') !== SUB_TOKEN) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('forbidden');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(subscriptionBody(req));
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('not found');
});

// ---- VLESS over WebSocket -------------------------------------------------
const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url || '/', 'http://localhost');
  if (url.pathname !== '/ws') {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

function isPrivateHost(host) {
  const h = host.toLowerCase();
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (net.isIP(h)) {
    if (h.startsWith('10.') || h.startsWith('127.') || h.startsWith('192.168.') ||
        h.startsWith('169.254.') || h === '0.0.0.0' || h === '::1') return true;
    const m = h.match(/^172\.(\d+)\./);
    if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
    if (h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80')) return true;
  }
  return false;
}

/**
 * Parse a VLESS request header from `buf`.
 * Returns null if more bytes are needed, throws on a malformed header,
 * otherwise { version, host, port, payload } where payload is the rest.
 */
function parseVlessHeader(buf) {
  if (buf.length < 18) return null;
  const version = buf[0];
  const uuid = buf.subarray(1, 17);
  if (!UUID_BYTES || !crypto.timingSafeEqual(uuid, UUID_BYTES)) {
    throw new Error('invalid uuid');
  }
  const addonsLen = buf[17];
  let off = 18 + addonsLen;
  if (buf.length < off + 1) return null;
  const command = buf[off]; off += 1;
  if (command !== 1) throw new Error('only TCP command (1) is supported');
  if (buf.length < off + 2) return null;
  const port = buf.readUInt16BE(off); off += 2;
  if (buf.length < off + 1) return null;
  const addrType = buf[off]; off += 1;
  let host;
  if (addrType === 1) {           // IPv4
    if (buf.length < off + 4) return null;
    host = [...buf.subarray(off, off + 4)].join('.'); off += 4;
  } else if (addrType === 2) {    // domain
    if (buf.length < off + 1) return null;
    const len = buf[off]; off += 1;
    if (buf.length < off + len) return null;
    host = buf.subarray(off, off + len).toString('utf8'); off += len;
  } else if (addrType === 3) {    // IPv6
    if (buf.length < off + 16) return null;
    const parts = [];
    for (let i = 0; i < 16; i += 2) parts.push(buf.readUInt16BE(off + i).toString(16));
    host = parts.join(':'); off += 16;
  } else {
    throw new Error('unknown address type ' + addrType);
  }
  return { version, host, port, payload: buf.subarray(off) };
}

wss.on('connection', (ws) => {
  let headerBuf = Buffer.alloc(0);
  let upstream = null;
  let closed = false;

  const closeAll = () => {
    if (closed) return;
    closed = true;
    try { ws.close(); } catch (_) {}
    if (upstream) upstream.destroy();
  };

  ws.on('message', (data) => {
    const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (upstream) {
      upstream.write(chunk);
      return;
    }
    headerBuf = Buffer.concat([headerBuf, chunk]);
    let parsed;
    try {
      parsed = parseVlessHeader(headerBuf);
    } catch (e) {
      closeAll();
      return;
    }
    if (!parsed) return; // wait for the rest of the header
    if (isPrivateHost(parsed.host)) { closeAll(); return; }

    upstream = net.connect(parsed.port, parsed.host, () => {
      if (closed) { upstream.destroy(); return; }
      // VLESS response header: version + addons length 0
      ws.send(Buffer.from([parsed.version, 0]));
      if (parsed.payload.length) upstream.write(parsed.payload);
    });
    upstream.on('data', (d) => { if (ws.readyState === ws.OPEN) ws.send(d); });
    upstream.on('error', closeAll);
    upstream.on('close', closeAll);
  });

  ws.on('close', closeAll);
  ws.on('error', closeAll);
});

// Listen on 8080 (as specified) and also on $PORT when the platform sets a
// different one, so a generated domain works whichever target port is picked.
const ports = new Set([8080]);
if (process.env.PORT) ports.add(Number(process.env.PORT));
let first = true;
for (const port of ports) {
  if (first) {
    server.listen(port, '0.0.0.0', () => console.log(`listening on ${port}`));
    first = false;
  } else {
    const extra = http.createServer(server.listeners('request')[0]);
    extra.on('upgrade', (req, socket, head) => server.emit('upgrade', req, socket, head));
    extra.listen(port, '0.0.0.0', () => console.log(`listening on ${port}`));
  }
}
