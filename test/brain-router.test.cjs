'use strict';

// تست‌های مسیریاب مغز JARVIS — بدون شبکه و بدون کلید واقعی.
// اجرا: npm test   (یا  node --test test/brain-router.test.cjs)

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  createBrainRouter,
  classifyQuestion,
  pickBestAnswer,
  completenessScore,
  ALL_SERVICES_FAILED,
  DEFAULT_MODELS,
} = require('../electron/brain-router.js');

function tmpDataDir(withKeys = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-router-test-'));
  for (const [file, value] of Object.entries(withKeys)) {
    fs.writeFileSync(path.join(dir, file), value, 'utf8');
  }
  return dir;
}

function routerWith(providers, extra = {}) {
  const dir = extra.dataDir || tmpDataDir({
    'gemini-key.txt': 'gemini-test-key-123456',
    'groq-key.txt': 'groq-test-key-123456',
    'openrouter-key.txt': 'openrouter-test-key-123456',
    'cohere-key.txt': 'cohere-test-key-123456',
  });
  // injected providers معتبر بودن کلید را دور می‌زنند اگر hasKey دستی داده شود
  return createBrainRouter({ dataDir: dir, providers, config: extra.config || {}, fetchImpl: extra.fetchImpl });
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

// --- انتخاب سرویس / دسته‌بندی ---

test('سوال سبک «ساعت چنده» light است', () => {
  assert.equal(classifyQuestion('ساعت چنده؟'), 'light');
});

test('سوال کوتاه سبک است', () => {
  assert.equal(classifyQuestion('سلام'), 'light');
});

test('سوال طولانی hard است', () => {
  assert.equal(classifyQuestion('لطفاً '.repeat(30)), 'hard');
});

test('درخواست کد hard است', () => {
  assert.equal(classifyQuestion('یک کد جاوااسکریپت برای مرتب‌سازی بنویس'), 'hard');
});

test('تحلیل hard است', () => {
  assert.equal(classifyQuestion('این متن را تحلیل کن'), 'hard');
});

test('مدل‌های پیش‌فرض درست‌اند', () => {
  assert.equal(DEFAULT_MODELS.ollama, 'qwen2.5:7b');
  assert.equal(DEFAULT_MODELS.gemini, 'gemini-3.5-flash-lite');
  assert.equal(DEFAULT_MODELS.geminiLite, 'gemini-flash-lite-latest');
  assert.equal(DEFAULT_MODELS.groq, 'openai/gpt-oss-120b');
  assert.equal(DEFAULT_MODELS.groqWhisper, 'whisper-large-v3-turbo');
  assert.equal(DEFAULT_MODELS.openrouter, 'nvidia/nemotron-3-ultra-550b-a55b:free');
  assert.equal(DEFAULT_MODELS.cohere, 'command-a-03-2025');
});

// --- کلید از فایل ---

test('نبودن فایل کلید یعنی سرویس در دسترس نیست', () => {
  const dir = tmpDataDir({});
  const r = createBrainRouter({ dataDir: dir, fetchImpl: async () => { throw new Error('no-net'); } });
  assert.deepEqual(r.availableProviders(), ['ollama']);
  assert.equal(r.hasKey('groq'), false);
});

test('کلید خوانده‌شده از فایل سرویس را فعال می‌کند', () => {
  const r = routerWith({});
  for (const id of ['gemini', 'groq', 'openrouter', 'cohere']) {
    assert.equal(r.hasKey(id), true, id);
  }
});

// --- کار سبک فقط محلی ---

test('کار سبک فقط روی Ollama محلی می‌رود', async () => {
  const calls = [];
  const r = routerWith({
    ollama: async () => { calls.push('ollama'); return 'ساعت سه است.'; },
    groq: async () => { calls.push('groq'); return 'اشتباه'; },
    gemini: async () => { calls.push('gemini'); return 'اشتباه'; },
  });
  const text = await r.askBrain('ساعت چنده؟');
  assert.equal(text, 'ساعت سه است.');
  assert.deepEqual(calls, ['ollama']);
});

test('اگر محلی برای کار سبک شکست خورد، زنجیره ادامه می‌یابد', async () => {
  const r = routerWith({
    ollama: async () => { throw new Error('down'); },
    gemini: async () => 'جواب ابری',
  });
  const detail = await r.askBrainDetailed('سلام');
  assert.equal(detail.ok, true);
  assert.equal(detail.provider, 'gemini');
});

// --- Fallback ترتیبی ---

test('fallback: سرویس اول خطا می‌دهد، دومی جواب می‌دهد', async () => {
  const r = routerWith({
    ollama: async () => { throw new Error('down'); },
    gemini: async () => 'از Gemini',
    groq: async () => 'از Groq',
  });
  const detail = await r.askBrainDetailed('یک سوال معمولی نسبتاً طولانی درباره یک موضوع جالب', { mode: 'sequential' });
  assert.equal(detail.provider, 'gemini');
  assert.equal(detail.text, 'از Gemini');
});

test('fallback با وجود سرویس خاموش کار نمی‌کند (خاموش یعنی حذف از زنجیره)', async () => {
  const dir = tmpDataDir({ 'groq-key.txt': 'groq-test-key-123456' });
  const r = createBrainRouter({
    dataDir: dir,
    config: { enabled: { groq: false } },
    providers: { groq: async () => 'نباید صدا شود' },
    fetchImpl: async () => { throw new Error('x'); },
  });
  assert.equal(r.availableProviders().includes('groq'), false);
});

// --- تایم‌اوت ---

test('تایم‌اوت ۲۰ ثانیه (در تست کوتاه شده) بعدی را امتحان می‌کند', async () => {
  const r = routerWith({
    ollama: async () => { await delay(500); return 'دیر'; },
    gemini: async () => 'سریع ابری',
  }, { config: { timeoutMs: 1000 } });
  const detail = await r.askBrainDetailed('سلام، یک سوال', { mode: 'sequential', timeoutMs: 60 });
  assert.equal(detail.ok, true);
  assert.equal(detail.provider, 'gemini');
  assert.equal(detail.attempts[0].provider, 'ollama');
});

// --- سوال سخت: موازی و بهترین جواب ---

test('سوال سخت هم‌زمان پرسیده می‌شود و کامل‌ترین جواب برده می‌شود', async () => {
  const longAnswer = 'تحلیل کامل. '.repeat(20) + 'نتیجه‌گیری نهایی این است.';
  const r = routerWith({
    groq: async () => { await delay(5); return 'کوتاه.'; },
    gemini: async () => { await delay(40); return longAnswer; },
    openrouter: async () => { await delay(10); return 'متوسط و نسبتاً کامل است. '.repeat(2); },
  });
  const detail = await r.askBrainDetailed('این مسئله را تحلیل کن و کامل توضیح بده');
  assert.equal(detail.mode, 'parallel');
  assert.equal(detail.provider, 'gemini', 'جواب کامل‌تر باید برنده شود');
  assert.ok(detail.attempts.length >= 3);
  assert.ok(detail.attempts.every((a) => a.provider));
});

test('در جواب‌های نزدیک، سریع‌تر برنده است', () => {
  const a = 'x'.repeat(100) + '.';
  const b = 'y'.repeat(98) + '.';
  const best = pickBestAnswer([
    { ok: true, text: a, provider: 'slow', durationMs: 500 },
    { ok: true, text: b, provider: 'fast', durationMs: 50 },
  ]);
  assert.equal(best.provider, 'fast');
});

test('امتیاز کامل‌بودن: متن طولانی‌تر امتیاز بالاتری دارد', () => {
  assert.ok(completenessScore('کوتاه.') < completenessScore('متن کامل و طولانی با چند جمله. جمله دوم. جمله سوم.'));
});

// --- Gemini 404 -> Lite (مدل داخلی با fetch ساختگی) ---

function fakeResponse(status, json) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => json,
    text: async () => JSON.stringify(json || {}),
  };
}

test('Gemini روی ۴۰۴ مدل سبک را امتحان می‌کند', async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(String(url));
    if (String(url).includes('gemini-3.5-flash-lite')) return fakeResponse(404, {});
    return fakeResponse(200, { candidates: [{ content: { parts: [{ text: 'جواب لایت' }] } }] });
  };
  const dir = tmpDataDir({ 'gemini-key.txt': 'gemini-test-key-123456' });
  const r = createBrainRouter({
    dataDir: dir,
    config: { enabled: { ollama: false, groq: false, openrouter: false, cohere: false } },
    fetchImpl,
  });
  const text = await r.askBrain('سلام');
  assert.equal(text, 'جواب لایت');
  assert.ok(urls.some((u) => u.includes('gemini-flash-lite-latest')), urls.join(' | '));
});

// --- شکست کامل ---

test('شکست کامل پیام فارسی مشخص می‌دهد و throw نمی‌کند', async () => {
  const r = routerWith({
    ollama: async () => { throw new Error('a'); },
    gemini: async () => { throw new Error('b'); },
    groq: async () => { throw new Error('c'); },
    openrouter: async () => { throw new Error('d'); },
    cohere: async () => { throw new Error('e'); },
  });
  const text = await r.askBrain('یک سوال معمولی کمی طولانی برای تست زنجیره');
  assert.equal(text, ALL_SERVICES_FAILED);
  assert.equal(text, 'هیچ سرویسی جواب نداد، اتصال اینترنت را چک کن');
});

test('متن خالی هم پیام شکست کامل می‌دهد و throw نمی‌کند', async () => {
  const r = routerWith({ ollama: async () => 'x' });
  assert.equal(await r.askBrain(''), ALL_SERVICES_FAILED);
  assert.equal(await r.askBrain(null), ALL_SERVICES_FAILED);
});

// --- تنظیمات در فایل ---

test('saveConfig تنظیمات روشن/خاموش را در brain-router.json می‌نویسد', () => {
  const dir = tmpDataDir({
    'gemini-key.txt': 'gemini-test-key-123456',
    'groq-key.txt': 'groq-test-key-123456',
  });
  const r = createBrainRouter({ dataDir: dir, fetchImpl: async () => { throw new Error('x'); } });
  r.setServiceEnabled('cohere', false);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'brain-router.json'), 'utf8'));
  assert.equal(saved.enabled.cohere, false);
  assert.equal(saved.enabled.groq, true);
  // router جدید همان فایل را می‌خواند
  const r2 = createBrainRouter({ dataDir: dir, fetchImpl: async () => { throw new Error('x'); } });
  assert.equal(r2.isEnabled('cohere'), false);
});

// --- صدا: Groq whisper اول، بعد محلی ---

test('transcribeAudio اول Groq whisper را امتحان می‌کند', async () => {
  const order = [];
  const r = routerWith({
    groqTranscribe: async () => { order.push('groq'); return 'سلام دنیا'; },
    localWhisper: async () => { order.push('local'); return 'محلی'; },
  });
  const out = await r.transcribeAudio(Buffer.from('fake-audio'));
  assert.equal(out.ok, true);
  assert.equal(out.provider, 'groq');
  assert.deepEqual(order, ['groq']);
});

test('transcribeAudio اگر Groq شکست خورد به whisper محلی می‌رود', async () => {
  const r = routerWith({
    groqTranscribe: async () => { throw new Error('down'); },
    localWhisper: async () => 'متن محلی',
  });
  const out = await r.transcribeAudio(Buffer.from('fake-audio'));
  assert.equal(out.provider, 'localWhisper');
  assert.equal(out.text, 'متن محلی');
});

test('transcribeAudio در شکست کامل ok=false می‌دهد و throw نمی‌کند', async () => {
  const r = routerWith({
    groqTranscribe: async () => { throw new Error('down'); },
    localWhisper: async () => { throw new Error('down2'); },
  });
  const out = await r.transcribeAudio(Buffer.from('fake-audio'));
  assert.equal(out.ok, false);
});

// --- سازگاری با gemini.js تزریقی ---

test('Gemini تزریقی به شکل gemini.js (ask با آبجکت) کار می‌کند', async () => {
  class GeminiService {
    async ask({ text }) { return `gemini:${text}`; }
    hasKey() { return true; }
  }
  const r = routerWith({ gemini: new GeminiService() });
  const detail = await r.askBrainDetailed('سلام دنیا، این یک سوال معمولی است', { mode: 'sequential', providers: ['gemini'] });
  assert.equal(detail.text.startsWith('gemini:'), true);
});
