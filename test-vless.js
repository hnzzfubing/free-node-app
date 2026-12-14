'use strict';
/* Local acceptance test: VLESS over WS -> api.ipify.org:80, print exit IP.
   Usage: UUID=<uuid> node test-vless.js [ws://127.0.0.1:8080/ws] */
const WebSocket = require('ws');
const uuid = (process.env.UUID || '').replace(/-/g, '');
if (!/^[0-9a-f]{32}$/i.test(uuid)) { console.error('set UUID env'); process.exit(2); }
const url = process.argv[2] || 'ws://127.0.0.1:8080/ws';
const host = process.env.TARGET_HOST || 'api.ipify.org';
const targetPort = Number(process.env.TARGET_PORT || 80);
const header = Buffer.concat([
  Buffer.from([0]),                       // version
  Buffer.from(uuid, 'hex'),               // uuid
  Buffer.from([0]),                       // addons length
  Buffer.from([1]),                       // command: TCP
  Buffer.from([(targetPort >> 8) & 0xff, targetPort & 0xff]),
  Buffer.from([2, host.length]),          // address type domain + length
  Buffer.from(host),
  Buffer.from(`GET / HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`),
]);
const ws = new WebSocket(url);
let out = Buffer.alloc(0);
const timer = setTimeout(() => { console.error('TIMEOUT'); process.exit(1); }, 15000);
ws.on('open', () => ws.send(header));
ws.on('message', (d) => { out = Buffer.concat([out, d]); });
ws.on('error', (e) => { clearTimeout(timer); console.error('WS ERROR', e.message); process.exit(1); });
ws.on('close', () => {
  clearTimeout(timer);
  const text = out.subarray(2).toString('utf8'); // skip VLESS response header
  console.log(text);
  const ip = text.split('\r\n\r\n')[1];
  if (ip && /^\d+\.\d+\.\d+\.\d+$/.test(ip.trim())) {
    console.log('EXIT_IP=' + ip.trim());
  } else if (/^HTTP\/1\.[01] 200/.test(text)) {
    console.log('VLESS_FORWARD_OK (HTTP 200 from target)');
  } else {
    console.error('NO EXIT IP / NO HTTP 200 IN RESPONSE');
    process.exit(1);
  }
});
