// 合成画面だけで、画像（JPEG）と動画（VP9 / VP8）の送る量・画質・1 枚の遅れ・CPU を比べる。
// アプリの送受信の部品をそのまま使う。実機、画面取得、マイク、見た目の判定は行わない。
// CHROME で Chromium の実行ファイルを指定できる。SERVE=1 なら計測ページを配るだけ（他のブラウザで window.bench を呼ぶ）。
// 数値はこの環境の合成画像に限り、実通信量を保証しない。CPU は /proc を読むので Linux のみ。
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { connectCdp, launchChrome, makeProfile, openPage, stopChrome } from './cdp.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = `<!doctype html><html><head></head><body><script type="module">
import { encodeFrame, fitSize, QUALITY_PRESETS } from '/src/lib/call/screen/codec.ts';
import { frameDiff, framePeakDiff } from '/src/lib/call/screen/diff.ts';
import { frameWeight, nextInterval, tuneQuality, SERVER_BUDGET_KBPS } from '/src/lib/call/screen/pacing.ts';
import { splitFrame } from '/src/lib/call/screen/protocol.ts';
import { parseVideoChunk, splitVideo } from '/src/lib/call/screen/video.ts';
import { VideoIncoming, webDecodeEnv } from '/src/lib/call/screen/videoDecode.ts';
import { VideoOutgoing, encoderSettings, evenSize, probeEncoders, webEncodeEnv } from '/src/lib/call/screen/videoEncode.ts';

const SW = 1920, SH = 1080;
const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LINES = [
  'export function nextInterval(o: { fps: number; weight: number; budgetKBps: number }): number {',
  '  const byFps = 1000 / Math.max(o.fps, 0.1);',
  '  return Math.min(MAX_DELAY_MS, Math.max(byFps, byBudget));',
  '画面共有のデータの送受信を減らす方法を調べて、計画を書く。静止した画面、文字のスクロール、動画の 3 つを比べる。',
  '2026-07-24 12:34:56 INFO  server: WebSocket 接続 conn=42 user=alice@example.ts.net',
  'The quick brown fox jumps over the lazy dog. 0123456789 !@#$%^&*() [] {} <> ;:,.',
  '',
];
const SCENES = {
  // Text scrolling in an editor
  scroll(g, t) {
    g.fillStyle = '#2b3440'; g.fillRect(0, 0, SW, SH);
    g.fillStyle = '#eceff4'; g.fillRect(40, 24, 1840, 984);
    g.fillStyle = '#e5e9f0'; g.fillRect(40, 64, 300, 944);
    g.font = '15px sans-serif';
    for (let i = 0; i < 34; i++) { g.fillStyle = i === 7 ? '#3b6ea5' : '#3b4252'; g.fillText('file-' + i + '.svelte', 56, 92 + i * 26); }
    g.save(); g.beginPath(); g.rect(340, 64, 1540, 944); g.clip();
    g.fillStyle = '#ffffff'; g.fillRect(340, 64, 1540, 944);
    const scroll = t * 120, lh = 24, first = Math.floor(scroll / lh);
    g.font = '15px monospace';
    for (let k = 0; k < 42; k++) {
      const n = first + k, y = 88 + k * lh - (scroll % lh);
      g.fillStyle = ['#1f2328', '#0550ae', '#116329', '#1f2328', '#8250df'][n % 5];
      g.fillText((n + 1) + '  ' + LINES[(n * 7 + Math.floor(n / 9)) % LINES.length], 352, y);
    }
    g.restore();
  },
  // A moving gradient with moving discs
  video(g, t) {
    const grad = g.createLinearGradient((t * 60) % SW, 0, SW, SH);
    grad.addColorStop(0, '#1d4e89'); grad.addColorStop(0.5, '#e3a857'); grad.addColorStop(1, '#2f6f4f');
    g.fillStyle = grad; g.fillRect(0, 0, SW, SH);
    for (let i = 0; i < 60; i++) {
      const x = ((t * (40 + (i % 7) * 35) + i * 211) % (SW + 200)) - 100;
      const y = 60 + ((i * 97) % (SH - 120)) + Math.sin(t * 2 + i) * 40;
      const r = 20 + (i % 6) * 14;
      g.fillStyle = 'hsl(' + ((i * 37 + t * 20) % 360) + ' 60% ' + (35 + (i % 5) * 8) + '%)';
      g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
      g.strokeStyle = 'rgba(255,255,255,0.6)'; g.lineWidth = 2;
      for (let k = 1; k < 4; k++) { g.beginPath(); g.arc(x, y, r * k / 4, 0, Math.PI * 2); g.stroke(); }
    }
  },
};
const CASES = { p720: { quality: 'p720', fps: 5 }, p1080: { quality: 'p1080', fps: 20 } };

function lumaOf(source, w, h) {
  const c = canvas(w, h), g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(source, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data, y = new Uint8Array(w * h);
  for (let i = 0, j = 0; j < y.length; i += 4, j++) y[j] = (d[i] * 54 + d[i + 1] * 183 + d[i + 2] * 19) >> 8;
  return y;
}
function ssim(a, b, w, h) {
  const C1 = 6.5025, C2 = 58.5225; let s = 0, n = 0;
  for (let by = 0; by + 8 <= h; by += 8) for (let bx = 0; bx + 8 <= w; bx += 8) {
    let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
    for (let y = by; y < by + 8; y++) for (let x = bx, i = y * w + x; x < bx + 8; x++, i++) { const p = a[i], q = b[i]; sa += p; sb += q; saa += p * p; sbb += q * q; sab += p * q; }
    const ma = sa / 64, mb = sb / 64, va = saa / 64 - ma * ma, vb = sbb / 64 - mb * mb, cov = sab / 64 - ma * mb;
    s += ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2)); n++;
  }
  return s / n;
}
function toBase64(data) {
  let s = '';
  for (let i = 0; i < data.length; i += 0x8000) s += String.fromCharCode(...data.subarray(i, i + 0x8000));
  return btoa(s);
}

/** One sharer and one viewer. step() sends the current picture and resolves when the viewer has drawn it */
function pipeline(mode, c) {
  const preset = QUALITY_PRESETS[c.quality];
  const diff = canvas(64, 36), send = canvas(2, 2), view = canvas(SW, SH);
  const viewCtx = view.getContext('2d');
  let previous = null, tuned = { quality: preset.quality, scale: 1 }, id = 0, painted = null, packet = null, encodeError = null;
  let outgoing = null, incoming = null;
  if (mode !== 'jpeg') {
    outgoing = new VideoOutgoing({
      env: webEncodeEnv(), now: () => performance.now(),
      // What instance.svelte.ts does on Linux (WebKitGTK reads the bitrate per frame)
      perFrameBitrate: !navigator.userAgent.includes('Chrome'),
      onPacket: (data, key, codec) => packet?.(data, key, codec),
      onFail: (reason) => { encodeError = reason; packet?.(null); },
    });
    incoming = new VideoIncoming({
      env: webDecodeEnv(), now: () => performance.now(), requestKey: () => {},
      onPaint: () => painted?.(), onFail: (reason) => { throw new Error(reason); },
    });
    incoming.surface.subscribe((picture) => viewCtx.drawImage(picture, 0, 0));
  }
  return {
    view,
    async step(source) {
      const t0 = performance.now();
      const dctx = diff.getContext('2d', { willReadFrequently: true });
      dctx.drawImage(source, 0, 0, 64, 36);
      const thumb = dctx.getImageData(0, 0, 64, 36).data;
      frameDiff(previous, thumb); framePeakDiff(previous, thumb); previous = thumb;
      let messages, size, interval = 1000 / c.fps;
      if (mode === 'jpeg') {
        size = fitSize(SW, SH, preset.maxEdge, tuned.scale);
        const out = encodeFrame(send, source, size.w, size.h, { quality: tuned.quality });
        messages = splitFrame(++id, out.b64).map((m) => JSON.stringify(m));
        interval = nextInterval({ fps: c.fps, weight: frameWeight(out.b64.length, messages.length), budgetKBps: SERVER_BUDGET_KBPS });
        tuned = tuneQuality(tuned, out.b64.length, preset);
      } else {
        size = evenSize(fitSize(SW, SH, preset.maxEdge));
        send.width = size.w; send.height = size.h;
        send.getContext('2d').drawImage(source, 0, 0, size.w, size.h);
        const made = new Promise((resolve) => { packet = (data, key, codec) => resolve({ data, key, codec }); });
        outgoing.encode(send, mode, encoderSettings(mode, size.w, size.h, preset.webBitrate, c.fps, 'screen'), false);
        const got = await made;
        if (!got.data) throw new Error('encoder: ' + encodeError);
        messages = splitVideo({ f: ++id, q: id - 1, key: got.key, codec: got.codec }, toBase64(got.data)).map((m) => JSON.stringify(m));
      }
      const sent = performance.now();
      if (mode === 'jpeg') {
        const d = messages.map((m) => JSON.parse(m).d).join('');
        const img = new Image();
        img.src = 'data:image/jpeg;base64,' + d;
        await img.decode();
        view.width = img.naturalWidth; view.height = img.naturalHeight;
        viewCtx.drawImage(img, 0, 0);
      } else {
        view.width = size.w; view.height = size.h;
        const drawn = new Promise((resolve) => { painted = resolve; });
        for (const m of messages) incoming.push(parseVideoChunk(JSON.parse(m)));
        await drawn;
      }
      return { size, interval, bytes: messages.reduce((a, m) => a + m.length, 0), sendMs: sent - t0, totalMs: performance.now() - t0 };
    },
  };
}

const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
window.bench = {
  codecs: () => probeEncoders(),
  /** Size, quality and the time from a picture to its appearance, one frame at a time */
  async frames(caseName, sceneName, mode, count) {
    const c = CASES[caseName], source = canvas(SW, SH), g = source.getContext('2d'), p = pipeline(mode, c);
    const rows = [];
    for (let i = 0; i < count; i++) {
      SCENES[sceneName](g, i / c.fps);
      const r = await p.step(source);
      const { w, h } = r.size;
      rows.push({ ...r, ssim: ssim(lumaOf(source, w, h), lumaOf(p.view, w, h), w, h) });
    }
    const rest = rows.slice(1);
    return {
      bytes: Math.round(mean(rest.map((r) => r.bytes))), first: rows[0].bytes, ssim: +mean(rows.map((r) => r.ssim)).toFixed(4),
      sendMs: +mean(rest.map((r) => r.sendMs)).toFixed(1), totalMs: +mean(rest.map((r) => r.totalMs)).toFixed(1),
    };
  },
  /** Runs at the frame rate (images at the pace the app would use). mode 'none' only draws the scene */
  async paced(caseName, sceneName, mode, seconds) {
    const c = CASES[caseName], source = canvas(SW, SH), g = source.getContext('2d');
    const p = mode === 'none' ? null : pipeline(mode, c);
    const start = performance.now();
    let frames = 0, bytes = 0, late = 0, next = start;
    while (performance.now() - start < seconds * 1000) {
      const at = performance.now();
      // The captured screen changes at the frame rate whatever is sent
      SCENES[sceneName](g, Math.floor(((at - start) / 1000) * c.fps) / c.fps);
      let interval = 1000 / c.fps;
      if (p) {
        const r = await p.step(source);
        interval = r.interval;
        bytes += r.bytes;
        if (at - start >= seconds * 500) late += r.bytes;
      }
      frames++;
      next = Math.max(next + interval, performance.now());
      await sleep(next - performance.now());
    }
    const elapsed = (performance.now() - start) / 1000;
    // lateKbPerSec: the second half, after the encoder has settled
    return { fps: +(frames / elapsed).toFixed(1), kbPerSec: +(bytes / elapsed / 1024).toFixed(0), lateKbPerSec: +(late / (elapsed - seconds / 2) / 1024).toFixed(0) };
  },
};
</script></body></html>`;

const vite = await createServer({ root, server: { host: '127.0.0.1', port: 0 }, plugins: [{
  name: 'screen-codec-synthetic-fixture',
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      if (req.url?.split('?')[0] !== '/__screen_codec_fixture') return next();
      try { res.setHeader('Content-Type', 'text/html'); res.end(await server.transformIndexHtml('/__screen_codec_fixture', html)); }
      catch (error) { res.statusCode = 500; res.end(String(error)); }
    });
  },
}] });

/** CPU seconds used by a process and everything under it */
function cpuSeconds(pid) {
  const stats = new Map();
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const fields = readFileSync(`/proc/${name}/stat`, 'utf8').replace(/^.*\) /, '').split(' ');
      stats.set(Number(name), { parent: Number(fields[1]), ticks: Number(fields[11]) + Number(fields[12]) });
    } catch { /* the process ended */ }
  }
  const under = (id) => id === pid || (stats.has(id) && stats.get(id).parent > 1 && under(stats.get(id).parent));
  return [...stats].filter(([id]) => under(id)).reduce((sum, [, s]) => sum + s.ticks, 0) / 100;
}

await vite.listen();
const url = `http://127.0.0.1:${vite.httpServer.address().port}/__screen_codec_fixture`;
if (process.env.SERVE) {
  console.log(url);
} else {
  const profile = makeProfile('disnans-screen-codec-');
  let chrome, ws;
  try {
    const launched = launchChrome(profile);
    chrome = launched.child;
    ws = await connectCdp(await launched.endpoint, { timeoutMs: 120_000 });
    const S = await openPage(ws);
    const evaluate = async (expression) => { const r = await S('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails)); return r.result.value; };
    await S('Page.enable'); await S('Page.navigate', { url });
    for (let i = 0; i < 200 && !(await evaluate('typeof window.bench === "object"')); i++) await new Promise((r) => setTimeout(r, 50));
    const codecs = await evaluate('window.bench.codecs()');
    assert(codecs.includes('vp9'), 'this Chromium cannot encode VP9');
    const modes = ['jpeg', ...codecs];
    const seconds = Number(process.env.SECONDS_PER_RUN ?? 10);
    const rows = [];
    for (const caseName of ['p720', 'p1080']) {
      for (const scene of ['scroll', 'video']) {
        const measure = async (mode) => {
          const before = cpuSeconds(chrome.pid);
          const paced = await evaluate(`window.bench.paced('${caseName}', '${scene}', '${mode}', ${seconds})`);
          return { ...paced, cpu: cpuSeconds(chrome.pid) - before };
        };
        const base = await measure('none');
        for (const mode of modes) {
          const frames = await evaluate(`window.bench.frames('${caseName}', '${scene}', '${mode}', 30)`);
          const paced = await measure(mode);
          // CPU beyond drawing the scene, in percent of one core (sender and viewer together)
          rows.push({ case: caseName, scene, mode, ...frames, fps: paced.fps, kbPerSec: paced.kbPerSec, lateKbPerSec: paced.lateKbPerSec, cpuPercent: +(((paced.cpu - base.cpu) / seconds) * 100).toFixed(1) });
        }
      }
    }
    for (const row of rows.filter((r) => r.mode !== 'jpeg' && r.scene === 'scroll')) {
      const jpeg = rows.find((r) => r.mode === 'jpeg' && r.case === row.case && r.scene === row.scene);
      assert(row.bytes < jpeg.bytes / 2, `${row.case} ${row.mode}: scrolling text is not under half of the JPEG size`);
    }
    console.log(JSON.stringify({ syntheticOnly: true, noMediaCapture: true, rows }, null, 2));
  } finally {
    ws?.close(); stopChrome(chrome, profile); await vite.close();
  }
}
