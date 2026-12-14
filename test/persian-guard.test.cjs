'use strict';

// تست‌های نگهبان فارسی: مسیریاب باید جواب فارسی را بر انگلیسی ترجیح بدهد
// و لایه‌ی اتصال نباید جواب انگلیسی یا کد را بخواند.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createBrainRouter, ALL_SERVICES_FAILED } = require('../electron/brain-router.js');
const { createRoutedBrain, UNCLEAR_MESSAGE } = require('../electron/brain-adapter.js');

function tmpDataDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-fa-test-'));
  for (const name of ['gemini', 'groq', 'openrouter', 'cohere']) {
    fs.writeFileSync(path.join(dir, name + '-key.txt'), name + '-test-key-123456', 'utf8');
  }
  // برای فعال شدن مسیریاب، وجود این فایل لازم است.
  fs.writeFileSync(path.join(dir, 'brain-router.json'), '{}\n', 'utf8');
  return dir;
}

function routerWith(providers, config) {
  return createBrainRouter({ dataDir: tmpDataDir(), providers: providers, config: config || {} });
}

test('جواب فارسی بر جواب انگلیسی بلندتر ترجیح دارد', async () => {
  const router = routerWith(
    {
      groq: () => 'This is a long English answer about the weather today.',
      gemini: () => 'هوا امروز آفتابی است.',
    },
    { parallelCount: 2 },
  );
  const detail = await router.askBrainDetailed('هوا امروز چطوره؟ این را تحلیل کن');
  assert.equal(detail.ok, true);
  assert.equal(detail.provider, 'gemini');
  assert.match(detail.text, /[\u0600-\u06FF]/);
});

test('زنجیره‌ی ترتیبی: اولین جواب انگلیسی رد می‌شود و جواب فارسی برمی‌گردد', async () => {
  const router = routerWith(
    {
      groq: () => 'Sure. Here you go.',
      gemini: () => 'حتماً، الان انجام می‌دهم.',
    },
    { enabled: { ollama: false }, order: ['groq', 'gemini'] },
  );
  const detail = await router.askBrainDetailed('این متن را خلاصه کن');
  assert.equal(detail.ok, true);
  assert.equal(detail.provider, 'gemini');
  assert.match(detail.text, /انجام/);
});

test('برای سؤال فارسی به مدل گفته می‌شود فقط فارسی جواب بدهد', async () => {
  let seen = null;
  const router = routerWith(
    {
      groq: (text, options) => {
        seen = options;
        return 'جواب فارسی.';
      },
    },
    { enabled: { ollama: false, gemini: false, openrouter: false, cohere: false }, order: ['groq'] },
  );
  await router.askBrainDetailed('یک سوال فارسی');
  assert.ok(seen);
  assert.match(String(seen.system || ''), /فقط فارسی/);
});

test('لایه‌ی اتصال جواب انگلیسی را برای سؤال فارسی نمی‌خواند', async () => {
  const router = {
    availableProviders: () => ['groq'],
    askBrainDetailed: async () => ({ ok: true, text: 'This is English only.', provider: 'groq' }),
  };
  const brain = createRoutedBrain({ dataDir: tmpDataDir(), router: router, brainHelpers: null });
  const events = [];
  brain.on('event', (event) => events.push(event));
  const result = await brain.ask({ text: 'سلام، چطوری؟' });
  assert.equal(result.ok, true);
  await new Promise((resolve) => setTimeout(resolve, 80));
  const error = events.find((event) => event.type === 'error');
  assert.ok(error, 'رویداد خطا باید بیاید');
  assert.equal(error.message, UNCLEAR_MESSAGE);
  assert.equal(events.some((event) => event.type === 'done'), false);
});

test('لایه‌ی اتصال برای سؤال فارسی جواب فارسی را می‌خواند', async () => {
  const router = {
    availableProviders: () => ['groq'],
    askBrainDetailed: async () => ({ ok: true, text: 'سلام، خوبم. تو چطوری؟', provider: 'groq' }),
  };
  const brain = createRoutedBrain({ dataDir: tmpDataDir(), router: router, brainHelpers: null });
  const events = [];
  brain.on('event', (event) => events.push(event));
  await brain.ask({ text: 'سلام، چطوری؟' });
  await new Promise((resolve) => setTimeout(resolve, 80));
  const done = events.find((event) => event.type === 'done');
  assert.ok(done, 'رویداد done باید بیاید');
  assert.match(done.text, /خوبم/);
});

test('شکست کامل بدون هیچ سرویسی پیام فارسی همه‌سرویس‌ها را می‌دهد', async () => {
  const router = routerWith({}, { enabled: { ollama: false, gemini: false, groq: false, openrouter: false, cohere: false } });
  const detail = await router.askBrainDetailed('یک سوال فارسی');
  assert.equal(detail.ok, false);
  assert.equal(detail.text, ALL_SERVICES_FAILED);
});

test('سؤال کد فارسی: کد در متن می‌ماند و فقط خواندن صوتی پاک می‌شود', async () => {
  const code = 'می‌خواهی، این تابع فایل CSV را می‌خواند:\n```python\nimport csv\nwith open("a.csv") as f:\n    rows = list(csv.reader(f))\n```';
  const router = {
    availableProviders: () => ['groq'],
    askBrainDetailed: async () => ({ ok: true, text: code, provider: 'groq' }),
  };
  const brain = createRoutedBrain({ dataDir: tmpDataDir(), router: router, brainHelpers: null });
  const events = [];
  brain.on('event', (event) => events.push(event));
  await brain.ask({ text: 'یک کد پایتون برای خواندن CSV بنویس' });
  await new Promise((resolve) => setTimeout(resolve, 80));
  const done = events.find((event) => event.type === 'done');
  assert.ok(done, 'رویداد done باید بیاید');
  assert.match(done.text, /import csv/);
  const spoken = events.filter((event) => event.type === 'sentence').map((event) => event.text).join(' ');
  assert.equal(spoken.includes('import csv'), false, 'کد نباید خوانده شود');
});
