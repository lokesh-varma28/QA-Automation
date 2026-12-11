import { chromium } from 'playwright';
import http from 'node:http';

const hits = [];
const server = http.createServer((req, res) => {
  hits.push({
    url: req.url,
    dest: req.headers['sec-fetch-dest'] || '',
    mode: req.headers['sec-fetch-mode'] || '',
    site: req.headers['sec-fetch-site'] || '',
    accept: req.headers.accept || '',
  });
  if ((req.url || '').endsWith('.js')) {
    res.writeHead(200, { 'content-type': 'application/javascript' });
    res.end('/* probe */');
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end('<!doctype html><title>t</title><body><main>ok</main></body>');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext();
const routed = [];
await context.route('**/*', async (route) => {
  const req = route.request();
  routed.push({
    url: req.url().replace(origin, ''),
    type: req.resourceType(),
    dest: req.headers()['sec-fetch-dest'] || '',
    mode: req.headers()['sec-fetch-mode'] || '',
  });
  await route.continue();
});
await context.addInitScript(() => {
  const native = window.Worker;
  const shared = window.SharedWorker;
  const blocker = new Proxy(native, {
    construct() {
      throw new DOMException('blocked', 'SecurityError');
    },
    apply() {
      throw new TypeError('blocked');
    },
  });
  const sharedBlocker = new Proxy(shared, {
    construct() {
      throw new DOMException('blocked', 'SecurityError');
    },
    apply() {
      throw new TypeError('blocked');
    },
  });
  Object.defineProperty(window, 'Worker', {
    value: blocker,
    writable: false,
    configurable: false,
  });
  Object.defineProperty(window, 'SharedWorker', {
    value: sharedBlocker,
    writable: false,
    configurable: false,
  });
});
const page = await context.newPage();
const seen = [];
page.on('request', (req) => {
  seen.push({
    url: req.url().replace(origin, ''),
    type: req.resourceType(),
    dest: req.headers()['sec-fetch-dest'] || '',
    headers: req.headers(),
  });
});
await page.goto(`${origin}/`);
const result = await page.evaluate(async () => {
  const out = {
    workerDirect: '',
    proto: '',
    sharedProto: '',
    audio: '',
    paint: '',
    protoIsNative: Worker.prototype.constructor === Worker,
  };
  try {
    new Worker('/w.js');
    out.workerDirect = 'loaded';
  } catch (e) {
    out.workerDirect = e.name;
  }
  try {
    new Worker.prototype.constructor('/proto-w.js');
    out.proto = 'loaded';
  } catch (e) {
    out.proto = e.name;
  }
  try {
    new SharedWorker.prototype.constructor('/proto-s.js');
    out.sharedProto = 'loaded';
  } catch (e) {
    out.sharedProto = e.name;
  }
  try {
    const ctx = new AudioContext();
    await ctx.audioWorklet.addModule('/audio.js');
    out.audio = 'loaded';
  } catch (e) {
    out.audio = `${e.name}:${e.message}`;
  }
  try {
    await CSS.paintWorklet.addModule('/paint.js');
    out.paint = 'loaded';
  } catch (e) {
    out.paint = `${e.name}:${e.message}`;
  }
  return out;
});
await new Promise((resolve) => setTimeout(resolve, 400));
console.log(JSON.stringify({ result, routed, seen, hits }, null, 2));
await browser.close();
server.close();
