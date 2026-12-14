'use strict';

// تست‌های لایه‌ی اتصال (brain-adapter) — بدون شبکه، بدون Electron.
// اجرا: npm test

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const { createRoutedBrain, ALL_SERVICES_FAILED } = require('../electron/brain-adapter.js');

function tmpDir(files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-adapter-test-'));
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), content, 'utf8');
  }
  return dir;
}

function writeRouterConfig(dir, extra = {}) {
  fs.writeFileSync(path.join(dir, 'brain-router.json'), JSON.stringify(extra), 'utf8');
}

function writeKeys(dir) {
  for (const name of ['gemini-key.txt', 'groq-key.txt', 'openrouter-key.txt', 'cohere-key.txt']) {
    fs.writeFileSync(path.join(dir, name), `${name}-test-key-123456`);
  }
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

// --- BrainService جعلی با همان قرارداد brain.js ---

class FakeLegacyBrain extends EventEmitter {
  constructor(answer = 'جواب قبلی') {
    super();
    this.answer = answer;
    this.askCalls = 0;
    this.stopped = false;
  }
  async ask({ text }) {
    this.askCalls += 1;
    const id = `legacy-${this.askCalls}`;
    setImmediate(() => {
      this.emit('event', { type: 'start', id });
      this.emit('event', { type: 'delta', id, text: this.answer });
      this.emit('event', { type: 'sentence', id, text: this.answer, index: 1 });
      this.emit('event', { type: 'done', id, text: this.answer });
    });
    return { ok: true, id };
  }
  stop() { this.stopped = true; return { ok: true }; }
  async check() { return { ok: true, mode: 'ollama', message: 'قبلی آماده است.' }; }
  getKeyStatus() { return { hasKey: true }; }
  saveApiKey() { return { ok: true, hasKey: true }; }
  clearApiKey() { return { ok: true, hasKey: false }; }
}

function collectEvents(adapter) {
  const events = [];
  adapter.on('event', (e) => events.push(e));
  return events;
}

function fakeRouter(behavior = {}) {
  const calls = [];
  return {
    calls,
    async askBrainDetailed(text, options) {
      calls.push({ text, options });
      if (behavior.throw) throw new Error('router boom');
      if (behavior.fail) return { ok: false, text: ALL_SERVICES_FAILED, provider: null, attempts: [] };
      return { ok: true, text: behavior.answer || 'جواب مسیریاب', provider: behavior.provider || 'ollama', attempts: [] };
    },
    async transcribeAudio(input, options) {
      if (behavior.audioThrow) throw new Error('audio boom');
      if (behavior.audioFail) return { ok: false, text: '', provider: null, message: 'audio fail' };
      return { ok: true, text: behavior.audioText || 'سلام شنیده شد', provider: 'groq' };
    },
    availableProviders() { return behavior.providers || ['ollama']; },
    status() { return { services: [] }; },
  };
}

// --- ۴) خاموش بودن: نبودن فایل تنظیمات = مسیر قبلی ---

test('نبودن brain-router.json یعنی مسیر قبلی (brain.js) استفاده می‌شود', async () => {
  const dir = tmpDir({});
  writeKeys(dir);
  const legacy = new FakeLegacyBrain('جواب مسیر قبلی');
  const router = fakeRouter({ answer: 'نباید استفاده شود' });
  const adapter = createRoutedBrain({ dataDir: dir, legacyBrain: legacy, router });

  assert.equal(adapter.isRouterEnabled(), false);
  const events = collectEvents(adapter);
  const res = await adapter.ask({ text: 'سلام' });
  assert.equal(res.ok, true);
  await delay(30);
  assert.equal(legacy.askCalls, 1);
  assert.equal(router.calls.length, 0);
  assert.ok(events.some((e) => e.type === 'done' && e.text === 'جواب مسیر قبلی'));
});

test('routerEnabled:false در فایل یعنی مسیر قبلی، حتی با وجود فایل', async () => {
  const dir = tmpDir({});
  writeRouterConfig(dir, { routerEnabled: false });
  const legacy = new FakeLegacyBrain('قبلی');
  const router = fakeRouter({ answer: 'مسیریاب' });
  const adapter = createRoutedBrain({ dataDir: dir, legacyBrain: legacy, router });

  assert.equal(adapter.isRouterEnabled(), false);
  const res = await adapter.ask({ text: 'سلام' });
  assert.equal(res.ok, true);
  await delay(30);
  assert.equal(legacy.askCalls, 1);
  assert.equal(router.calls.length, 0);
});

// --- ۱ و ۲) مسیر جدید با همان API قبلی ---

test('با وجود فایل تنظیمات، درخواست از مسیریاب می‌رود و رویدادها همان شکل قبلی است', async () => {
  const dir = tmpDir({});
  writeRouterConfig(dir, {});
  writeKeys(dir);
  const legacy = new FakeLegacyBrain();
  const router = fakeRouter({ answer: 'جواب جدید از مسیریاب.' });
  const adapter = createRoutedBrain({ dataDir: dir, legacyBrain: legacy, router });
  const events = collectEvents(adapter);

  const res = await adapter.ask({ text: 'ساعت چنده؟' });
  assert.equal(res.ok, true);
  assert.ok(res.id);
  await delay(30);

  assert.equal(router.calls.length, 1);
  assert.equal(legacy.askCalls, 0);
  const types = events.map((e) => e.type);
  assert.deepEqual(types.filter((t) => ['start', 'done'].includes(t)), ['start', 'done']);
  assert.ok(events.some((e) => e.type === 'done' && e.text === 'جواب جدید از مسیریاب.'));
  assert.ok(events.some((e) => e.type === 'sentence' && e.text.includes('جواب جدید')));
});

test('askText جواب متنی ساده می‌دهد (همان چیزی که صدا می‌خواند)', async () => {
  const dir = tmpDir({});
  writeRouterConfig(dir, {});
  const adapter = createRoutedBrain({
    dataDir: dir,
    legacyBrain: new FakeLegacyBrain(),
    router: fakeRouter({ answer: 'متن ساده' }),
  });
  assert.equal(await adapter.askText('سلام'), 'متن ساده');
});

test('مسیریاب واقعی (بدون تزریق) با کلیدهای آزمایشی به Ollama جعلی می‌رسد', async () => {
  const dir = tmpDir({});
  writeRouterConfig(dir, {});
  writeKeys(dir);
  const adapter = createRoutedBrain({
    dataDir: dir,
    legacyBrain: new FakeLegacyBrain('قبلی'),
    providers: { ollama: async () => 'از local واقعی تزریقی' },
  });
  const text = await adapter.askText('ساعت چنده؟');
  assert.equal(text, 'از local واقعی تزریقی');
});

// --- ۳ و ۴) خطا / جواب ندادن مسیریاب = برگشت به مسیر قبلی، بدون کرش ---

test('اگر مسیریاب throw کند، همان درخواست روی مسیر قبلی می‌رود', async () => {
  const dir = tmpDir({});
  writeRouterConfig(dir, {});
  const legacy = new FakeLegacyBrain('نجات از مسیر قبلی');
  const adapter = createRoutedBrain({
    dataDir: dir, legacyBrain: legacy, router: fakeRouter({ throw: true }),
  });
  const events = collectEvents(adapter);
  const res = await adapter.ask({ text: 'سلام' });
  assert.equal(res.ok, true);
  await delay(30);
  assert.equal(legacy.askCalls, 1);
  assert.ok(events.some((e) => e.type === 'done' && e.text === 'نجات از مسیر قبلی'));
});

test('اگر مسیریاب جواب ندهد (ok=false)، مسیر قبلی امتحان می‌شود', async () => {
  const dir = tmpDir({});
  writeRouterConfig(dir, {});
  const legacy = new FakeLegacyBrain('قبلی جواب داد');
  const adapter = createRoutedBrain({
    dataDir: dir, legacyBrain: legacy, router: fakeRouter({ fail: true }),
  });
  const text = await adapter.askText('سلام');
  assert.equal(text, 'قبلی جواب داد');
});

// --- ۳) شکست کامل هر دو مسیر: پیام فارسی، بدون throw/کرش ---

test('شکست کامل مسیریاب و مسیر قبلی: پیام فارسی «هیچ سرویسی جواب نداد...» و بدون کرش', async () => {
  const dir = tmpDir({});
  writeRouterConfig(dir, {});
  class BrokenLegacy extends FakeLegacyBrain {
    async ask() { return { ok: false, message: 'Ollama در دسترس نیست.' }; }
  }
  const adapter = createRoutedBrain({
    dataDir: dir, legacyBrain: new BrokenLegacy(), router: fakeRouter({ fail: true }),
  });
  const events = collectEvents(adapter);
  const text = await adapter.askText('سلام، یک سوال نسبتاً طولانی');
  assert.equal(text, ALL_SERVICES_FAILED);
  assert.equal(text, 'هیچ سرویسی جواب نداد، اتصال اینترنت را چک کن');
  assert.ok(events.some((e) => e.type === 'error' && e.message === ALL_SERVICES_FAILED));
});

test('شکست کامل در ask() رویداد error فارسی می‌دهد و اپ زنده می‌ماند', async () => {
  const dir = tmpDir({});
  writeRouterConfig(dir, {});
  class BrokenLegacy extends EventEmitter {
    async ask() { throw new Error('legacy boom'); }
    stop() { return { ok: true }; }
  }
  const adapter = createRoutedBrain({
    dataDir: dir, legacyBrain: new BrokenLegacy(), router: fakeRouter({ throw: true }),
  });
  const events = collectEvents(adapter);
  const res = await adapter.ask({ text: 'سلام' });
  assert.equal(res.ok, true); // شروع ok بود؛ خطا از رویداد می‌آید، مثل brain.js قبلی
  await delay(30);
  assert.ok(events.some((e) => e.type === 'error'));
  // اپ هنوز زنده است:
  assert.equal(await adapter.askText(''), 'پیام خالی است.');
});

test('ساختن مسیریاب خطا بدهد: خودکار مسیر قبلی (بدون کرش در ساختار)', async () => {
  const dir = tmpDir({});
  writeRouterConfig(dir, {});
  const legacy = new FakeLegacyBrain('نجات قبلی');
  const adapter = createRoutedBrain({
    dataDir: dir,
    legacyBrain: legacy,
    routerFactory: () => { throw new Error('factory boom'); },
  });
  const events = collectEvents(adapter);
  const res = await adapter.ask({ text: 'سلام' });
  assert.equal(res.ok, true);
  await delay(30);
  assert.equal(legacy.askCalls, 1);
  assert.ok(events.some((e) => e.type === 'done'));
  assert.equal(adapter.status().routerEnabled, true);
  assert.ok(adapter.status().routerError.includes('factory boom'));
});

// --- API های دیگر brain.js بدون تغییر می‌مانند ---

test('stop / check / getKeyStatus / saveApiKey به مسیر قبلی پاس داده می‌شوند', async () => {
  const dir = tmpDir({});
  const legacy = new FakeLegacyBrain();
  const adapter = createRoutedBrain({ dataDir: dir, legacyBrain: legacy, router: fakeRouter() });

  assert.deepEqual(adapter.getKeyStatus(), { hasKey: true });
  assert.deepEqual(adapter.saveApiKey('k'), { ok: true, hasKey: true });
  assert.deepEqual(adapter.clearApiKey(), { ok: true, hasKey: false });
  assert.deepEqual(adapter.stop(), { ok: true });
  assert.equal(legacy.stopped, true);

  const check = await adapter.check({});
  assert.equal(check.mode, 'ollama'); // فایل نیست -> مسیر قبلی
});

test('check با مسیریاب روشن، آماده بودن مسیریاب را می‌گوید', async () => {
  const dir = tmpDir({});
  writeRouterConfig(dir, {});
  const adapter = createRoutedBrain({
    dataDir: dir, legacyBrain: new FakeLegacyBrain(), router: fakeRouter({ providers: ['ollama', 'groq'] }),
  });
  const check = await adapter.check({});
  assert.equal(check.ok, true);
  assert.equal(check.mode, 'router');
  assert.deepEqual(check.providers, ['ollama', 'groq']);
});

// --- صدا ---

test('transcribeAudio از مسیریاب می‌رود؛ شکست مسیریاب به شنیدن قبلی برمی‌گردد', async () => {
  const dir = tmpDir({});
  writeRouterConfig(dir, {});
  const legacyTranscriber = async () => 'متن از مسیر قبلی صدا';
  const adapter = createRoutedBrain({
    dataDir: dir,
    legacyBrain: new FakeLegacyBrain(),
    legacyTranscriber,
    router: fakeRouter({ audioFail: true }),
  });
  const out = await adapter.transcribeAudio(Buffer.from('fake'));
  assert.equal(out.ok, true);
  assert.equal(out.text, 'متن از مسیر قبلی صدا');
});

test('transcribeAudio بدون مسیریاب و بدون مسیر صدای قبلی کرش نمی‌کند', async () => {
  const dir = tmpDir({});
  const adapter = createRoutedBrain({ dataDir: dir, legacyBrain: new FakeLegacyBrain(), router: fakeRouter() });
  const out = await adapter.transcribeAudio(Buffer.from('fake'));
  assert.equal(out.ok, false);
  assert.ok(String(out.message || '').length > 0);
});

// --- پیام خالی / مشغول (همان قرارداد قبلی) ---

test('پیام خالی همان {ok:false} قبلی را می‌دهد', async () => {
  const dir = tmpDir({});
  writeRouterConfig(dir, {});
  const adapter = createRoutedBrain({ dataDir: dir, legacyBrain: new FakeLegacyBrain(), router: fakeRouter() });
  assert.deepEqual(await adapter.ask({ text: '  ' }), { ok: false, message: 'پیام خالی است.' });
});
