// Headless end-to-end check of an AR page with the simulated camera.
//
//   node tools/e2e.mjs <url> [seconds=40] [outDir=e2e-out]
//
// Opens <url> in headless Chrome (CHROME env or the usual install paths),
// clicks #start, then samples tracking every second: is the anchor visible,
// detection counters, simulated camera angles. Writes log.txt, samples.json
// and screenshots to outDir. Exit code 1 if the target was never found or the
// page threw. No dependencies (Node >= 22 for the global WebSocket).
// Use ?sim=1 in the URL so no real camera is needed.
import {spawn} from 'node:child_process';
import fs from 'node:fs';

const [url, secsArg, outArg] = process.argv.slice(2);
if (!url) { console.error('usage: node tools/e2e.mjs <url> [seconds] [outDir]'); process.exit(2); }
const secs = +secsArg || 40, out = outArg || 'e2e-out';
fs.mkdirSync(out, {recursive: true});
const CHROME = process.env.CHROME || [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].find((p) => fs.existsSync(p));
if (!CHROME) { console.error('Chrome not found; set CHROME'); process.exit(2); }

const port = 9300 + Math.floor(Math.random() * 500);
const ch = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${out}/profile`,
  '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--no-first-run',
  '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--window-size=1280,800',
  ...(process.env.CI ? ['--no-sandbox'] : []), 'about:blank'], {stdio: 'ignore'});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now(), T = () => ((Date.now() - t0) / 1000).toFixed(1);
const log = [];
let ws;
for (let i = 0; i < 60 && !ws; i++) {
  try {
    const l = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const p = l.find((x) => x.type === 'page');
    if (p) ws = new WebSocket(p.webSocketDebuggerUrl);
  } catch {}
  if (!ws) await sleep(250);
}
await new Promise((r) => (ws.onopen = r));
let id = 0, exceptions = 0;
const pend = new Map();
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({id: i, method, params})); });
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result || m.error); pend.delete(m.id); return; }
  if (m.method === 'Runtime.consoleAPICalled') log.push(`[${T()}] ${m.params.type}: ${m.params.args.map((x) => x.value ?? x.description ?? '').join(' ')}`.slice(0, 400));
  if (m.method === 'Runtime.exceptionThrown') { exceptions++; log.push(`[${T()}] EXCEPTION ${m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text}`.slice(0, 600)); }
  if (m.method === 'Network.responseReceived' && m.params.response.status >= 400) log.push(`[${T()}] HTTP ${m.params.response.status} ${m.params.response.url}`);
};
for (const d of ['Runtime', 'Network', 'Page']) await send(d + '.enable');
await send('Page.navigate', {url});
const ev = async (expr) => (await send('Runtime.evaluate', {expression: expr, returnByValue: true}))?.result?.value;
const shot = async (name) => { const r = await send('Page.captureScreenshot', {format: 'jpeg', quality: 70}); if (r?.data) fs.writeFileSync(`${out}/${name}.jpg`, Buffer.from(r.data, 'base64')); };

for (let i = 0; i < 60; i++) { if (await ev(`!!document.getElementById('start') && !document.getElementById('start').hidden`)) break; await sleep(500); }
await shot('00-ready');
log.push(`[${T()}] start: ` + await ev(`(()=>{const b=document.getElementById('start'); if(!b||b.hidden) return 'no start button'; b.click(); return 'clicked'})()`));

const SAMPLE = `(()=>{const a=document.querySelector('[mindar-image-target]'); const d=window.__mindarDet||{}; const s=(window.MINDARC_SIM||{}).state||{};
  return {t:+(performance.now()/1000).toFixed(1), visible: !!(a&&a.object3D.visible), det:{try:d.try,ok:d.ok,nomatch:d.nomatch,nopose:d.nopose},
  yaw: s.yawDeg!==undefined? +s.yawDeg.toFixed(1):null, elev: s.elevDeg!==undefined? +s.elevDeg.toFixed(1):null, dist: s.distMM!==undefined? +s.distMM.toFixed(0):null}})()`;
const samples = [];
let firstFound = null;
for (let s = 1; s <= secs; s++) {
  await sleep(1000);
  const v = await ev(SAMPLE);
  samples.push(v);
  if (v && v.visible && firstFound === null) { firstFound = s; await shot('found'); }
  if (s % 10 === 0) await shot(String(s).padStart(3, '0') + 's');
}
const visibleShare = samples.filter((v) => v && v.visible).length / samples.length;
fs.writeFileSync(`${out}/samples.json`, JSON.stringify(samples, null, 1));
fs.writeFileSync(`${out}/log.txt`, log.join('\n'));
const summary = {url, firstFoundAfterS: firstFound, visibleShare: +visibleShare.toFixed(2), exceptions, lastDet: samples.at(-1)?.det};
console.log(log.filter((l) => /EXCEPTION|HTTP|error/i.test(l)).slice(0, 30).join('\n'));
console.log(JSON.stringify(summary));
ch.kill();
process.exit(firstFound !== null && exceptions === 0 ? 0 : 1);
