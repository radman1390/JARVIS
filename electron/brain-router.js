'use strict';

// Multi-brain router for JARVIS ( کنار brain.js و gemini.js کار می‌کند، آن دو را تغییر نمی‌دهد).
//
// یک ورودی ساده دارد:
//   const { createBrainRouter, askBrain } = require('./brain-router');
//   const router = createBrainRouter({ dataDir: 'E:\\freebuff\\data' });
//   const text = await router.askBrain('ساعت چنده؟');
//   const detail = await router.askBrainDetailed('این کد را تحلیل کن');
//   const heard = await router.transcribeAudio(audioBuffer);
//
// askBrain همیشه رشته برمی‌گرداند و هرگز throw نمی‌کند.
// در شکست کامل، پیام ALL_SERVICES_FAILED داده می‌شود.
//
// کلیدها فقط از فایل‌های پوشه‌ی داده خوانده می‌شوند:
//   gemini-key.txt, groq-key.txt, openrouter-key.txt, cohere-key.txt
// اگر فایلی نبود، آن سرویس در زنجیره نمی‌آید.
// تنظیمات روشن/خاموش‌کردن سرویس‌ها در brain-router.json همان پوشه ذخیره می‌شود.
// هیچ فایلی روی درایو C نوشته نمی‌شود (روی ویندوز ذخیره روی C رد می‌شود).

const fs = require('node:fs');
const path = require('node:path');

const ALL_SERVICES_FAILED = 'هیچ سرویسی جواب نداد، اتصال اینترنت را چک کن';
const EMPTY_ANSWER_MESSAGE = ALL_SERVICES_FAILED;

const DEFAULT_TIMEOUT_MS = 20000;
const DEFAULT_PARALLEL_COUNT = 3;
const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';
const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
const DEFAULT_GROQ_BASE_URL = 'https://api.groq.com/openai/v1';
const DEFAULT_OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
const DEFAULT_COHERE_BASE_URL = 'https://api.cohere.com/v2';
// Cloudflare جلوی عامل‌های غیرمرورگری را با ۴۰۳ (error code: 1010) می‌گیرد.
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const SERVICE_IDS = ['ollama', 'gemini', 'groq', 'openrouter', 'cohere'];
const KEY_FILES = {
  gemini: 'gemini-key.txt',
  groq: 'groq-key.txt',
  openrouter: 'openrouter-key.txt',
  cohere: 'cohere-key.txt',
};
const KEY_ENV = {
  gemini: 'GEMINI_API_KEY',
  groq: 'GROQ_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  cohere: 'COHERE_API_KEY',
};

const DEFAULT_MODELS = Object.freeze({
  ollama: 'qwen2.5:7b',
  gemini: 'gemini-3.5-flash-lite',
  geminiLite: 'gemini-flash-lite-latest',
  groq: 'openai/gpt-oss-120b',
  groqWhisper: 'whisper-large-v3-turbo',
  openrouter: 'nvidia/nemotron-3-ultra-550b-a55b:free',
  cohere: 'command-a-03-2025',
});

const DEFAULT_CONFIG = Object.freeze({
  enabled: Object.freeze({
    ollama: true,
    gemini: true,
    groq: true,
    openrouter: true,
    cohere: true,
    localWhisper: true,
  }),
  models: DEFAULT_MODELS,
  timeoutMs: DEFAULT_TIMEOUT_MS,
  parallelCount: DEFAULT_PARALLEL_COUNT,
  order: Object.freeze(['ollama', 'gemini', 'groq', 'openrouter', 'cohere']),
  ollamaUrl: DEFAULT_OLLAMA_URL,
  geminiBaseUrl: DEFAULT_GEMINI_BASE_URL,
  groqBaseUrl: DEFAULT_GROQ_BASE_URL,
  openrouterBaseUrl: DEFAULT_OPENROUTER_BASE_URL,
  cohereBaseUrl: DEFAULT_COHERE_BASE_URL,
  localWhisperUrl: '',
  localWhisperModel: 'whisper-large-v3-turbo',
});

const PERSIAN_RE = /[\u0600-\u06FF]/;
const PERSIAN_ONLY_INSTRUCTION =
  'فقط فارسی جواب بده. اگر کاربر کد، دستور یا برنامه خواست، کد را کامل و درست به همان زبان برنامه‌نویسی بنویس و توضیح کوتاه فارسی بده. متن انگلیسی بی‌ربط یا حرف چینی و ژاپنی ننویس.';

function hasPersian(text) {
  return PERSIAN_RE.test(String(text == null ? '' : text));
}

// روی ویندوز پیش‌فرض E:\freebuff\data است؛ روی سیستم‌های دیگر پوشه‌ی data کنار پروژه.
function defaultDataDir() {
  if (process.env.JARVIS_DATA_DIR) return process.env.JARVIS_DATA_DIR;
  if (process.platform === 'win32') return 'E:\\freebuff\\data';
  return path.join(process.cwd(), 'data');
}

function isWindowsCPath(dir) {
  return /^[a-z]:[\\/]/i.test(String(dir || '')) && String(dir).charAt(0).toLowerCase() === 'c';
}

// قانون ۸: روی ویندوز روی درایو C چیزی ذخیره نمی‌کنیم.
function assertNotOnCDrive(dir) {
  if (process.platform === 'win32' && isWindowsCPath(dir)) {
    throw new Error('مسیر داده روی درایو C است؛ مسیر را به E:\\freebuff\\data تغییر بده.');
  }
}

function normalizeUrl(value, fallback) {
  const text = String(value == null ? '' : value).trim();
  const candidate = text || fallback;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return fallback;
    return parsed.toString().replace(/\/+$/, '');
  } catch (error) {
    return fallback;
  }
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

// خواندن کلید از فایل؛ نبودن فایل یعنی سرویس غایب، نه خطا.
function readKeyFile(file) {
  try {
    const text = fs.readFileSync(file, 'utf8').trim();
    return text.length > 8 ? text : '';
  } catch (error) {
    return '';
  }
}

function mergeConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const enabled = { ...DEFAULT_CONFIG.enabled };
  if (src.enabled && typeof src.enabled === 'object') {
    for (const id of [...SERVICE_IDS, 'localWhisper']) {
      if (typeof src.enabled[id] === 'boolean') enabled[id] = src.enabled[id];
    }
  }
  const models = { ...DEFAULT_MODELS };
  if (src.models && typeof src.models === 'object') {
    for (const key of Object.keys(DEFAULT_MODELS)) {
      const v = String(src.models[key] || '').trim();
      if (v) models[key] = v.slice(0, 200);
    }
  }
  const order = Array.isArray(src.order)
    ? [...new Set(src.order.map((x) => String(x).trim().toLowerCase()).filter((x) => SERVICE_IDS.includes(x)))]
    : [...DEFAULT_CONFIG.order];
  for (const id of DEFAULT_CONFIG.order) if (!order.includes(id)) order.push(id);
  return {
    enabled,
    models,
    timeoutMs: clampInt(src.timeoutMs, 1000, 120000, DEFAULT_TIMEOUT_MS),
    parallelCount: clampInt(src.parallelCount, 1, 3, DEFAULT_PARALLEL_COUNT),
    order,
    ollamaUrl: normalizeUrl(src.ollamaUrl, DEFAULT_OLLAMA_URL),
    geminiBaseUrl: normalizeUrl(src.geminiBaseUrl, DEFAULT_GEMINI_BASE_URL),
    groqBaseUrl: normalizeUrl(src.groqBaseUrl, DEFAULT_GROQ_BASE_URL),
    openrouterBaseUrl: normalizeUrl(src.openrouterBaseUrl, DEFAULT_OPENROUTER_BASE_URL),
    cohereBaseUrl: normalizeUrl(src.cohereBaseUrl, DEFAULT_COHERE_BASE_URL),
    localWhisperUrl: String(src.localWhisperUrl || '').trim(),
    localWhisperModel: String(src.localWhisperModel || DEFAULT_CONFIG.localWhisperModel).trim() || 'whisper-large-v3-turbo',
  };
}

function loadRouterConfig(dataDir) {
  try {
    return mergeConfig(JSON.parse(fs.readFileSync(path.join(dataDir, 'brain-router.json'), 'utf8')));
  } catch (error) {
    return mergeConfig(null);
  }
}

// --- دسته‌بندی سختی سؤال: سبک فقط محلی، سخت هم‌زمان روی چند سرویس ---

const HARD_WORDS = [
  'تحلیل', 'مقایسه', 'توضیح بده', 'کد بنویس', 'برنامه بنویس', 'مقاله بنویس',
  'خلاصه کن', 'ترجمه کن', 'ریاضی', 'معادله', 'حل کن', 'چرا', 'چگونه', 'چطور کار می‌کند',
  'explain', 'compare', 'analyze', 'analyse', 'write code', 'debug', 'refactor',
];
const CODE_WORDS = ['کد', 'function', 'const ', 'let ', 'var ', 'return', 'import', '=>', '```', 'خطای', 'ارور', 'error', 'bug'];
const LIGHT_WORDS = [
  'ساعت چنده', 'ساعت چند', 'امروز چندمه', 'تاریخ چیه', 'چه روز', 'سلام', 'خداحافظ',
  'ممنون', 'باشه', 'صدای منو می‌شنوی', 'روشن کن', 'خاموش کن', 'باز کن', 'ببند', 'پخش کن',
];

function classifyQuestion(text) {
  const value = String(text == null ? '' : text).trim();
  if (!value) return 'light';
  const lower = value.toLowerCase();
  // سوال طولانی = سخت (هم‌قاعده با isComplexQuestion در brain.js)
  if (value.length > 140) return 'hard';
  if (CODE_WORDS.some((w) => lower.includes(w))) return 'hard';
  if (HARD_WORDS.some((w) => lower.includes(w))) return 'hard';
  // سوال کوتاه و دستور سریع: سبک
  if (value.length <= 60) return 'light';
  if (LIGHT_WORDS.some((w) => lower.includes(w))) return 'light';
  return 'normal';
}

// امتیاز کامل‌بودن: طول با سقف + جمله‌ها. نزدیک‌ها (تا ۱۵٪) با سرعت جدا می‌شوند.
function completenessScore(text) {
  const value = String(text || '');
  const sentences = (value.match(/[.!?؟…\n]/g) || []).length;
  return Math.min(value.length, 1000) + Math.min(sentences, 10) * 10;
}

function pickBestAnswer(results, options = {}) {
  let ok = (results || []).filter((r) => r && r.ok && String(r.text || '').trim());
  if (ok.length === 0) return null;
  // اگر سؤال فارسی بود، جواب فارسی بر انگلیسی ترجیح دارد (نه طول بلندتر).
  if (options.preferPersian) {
    const persian = ok.filter((r) => hasPersian(r.text));
    if (persian.length > 0) ok = persian;
  }
  let bestScore = -1;
  for (const r of ok) bestScore = Math.max(bestScore, completenessScore(r.text));
  const near = ok.filter((r) => completenessScore(r.text) >= bestScore * 0.85);
  near.sort((a, b) => (a.durationMs || Infinity) - (b.durationMs || Infinity));
  return near[0];
}

// تایم‌اوت + لغو بیرونی. حتی اگر سرویس تزریقی سیگنال را نادیده بگیرد، مسابقه را قطع می‌کنیم.
async function withTimeout(factory, timeoutMs, externalSignal) {
  const controller = new AbortController();
  let timedOut = false;
  const onAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    return await Promise.race([
      Promise.resolve().then(() => factory(controller.signal)),
      new Promise((_, reject) => {
        controller.signal.addEventListener(
          'abort',
          () => reject(Object.assign(new Error(timedOut ? 'timeout' : 'aborted'), { code: timedOut ? 'timeout' : 'aborted' })),
          { once: true },
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onAbort);
  }
}

// اگر سؤال فارسی است، یک دستور فارسی‌محور به پیام سیستمی اضافه می‌شود.
function withPersianInstruction(options = {}) {
  const line = PERSIAN_ONLY_INSTRUCTION;
  if (Array.isArray(options.messages) && options.messages.length) {
    const messages = options.messages.map((m) => ({ ...m }));
    const index = messages.findIndex((m) => m.role === 'system');
    if (index >= 0) {
      const current = String(messages[index].content || '');
      messages[index] = { role: 'system', content: current ? `${current}\n${line}` : line };
    } else {
      messages.unshift({ role: 'system', content: line });
    }
    return { ...options, messages, system: String(options.system || '').trim() || line };
  }
  const system = String(options.system || '').trim();
  return { ...options, system: system ? `${system}\n${line}` : line };
}

function toMessages(text, options = {}) {
  if (Array.isArray(options.messages) && options.messages.length) {
    return options.messages
      .filter((m) => m && (m.role === 'system' || m.role === 'user' || m.role === 'assistant'))
      .map((m) => ({ role: m.role, content: String(m.content || '') }))
      .filter((m) => m.content);
  }
  const messages = [];
  if (options.system) messages.push({ role: 'system', content: String(options.system) });
  messages.push({ role: 'user', content: String(text || '') });
  return messages;
}

// --- سرویس‌های داخلی (fetch). کلید فقط در هدر می‌رود، هرگز در خطا/لاگ نمی‌آید. ---

async function readTextSafe(response) {
  try { return await response.text(); } catch (e) { return ''; }
}

function httpError(prefix, status) {
  return Object.assign(new Error(`${prefix}-${status}`), { code: 'http', status });
}

function createBuiltinProviders(router) {
  const { fetchImpl, config } = router;
  const models = config.models;

  async function openAiCompatible({ baseUrl, model, key, messages, signal, prefix, extraHeaders, extraBody }) {
    const response = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${key}`,
        ...(extraHeaders || {}),
      },
      body: JSON.stringify({ model, messages, stream: false, ...(extraBody || {}) }),
      signal,
    });
    if (!response.ok) {
      await readTextSafe(response);
      throw httpError(prefix, response.status);
    }
    const data = await response.json();
    return String(data?.choices?.[0]?.message?.content || '').trim();
  }

  return {
    async ollama({ text, options, signal }) {
      const response = await fetchImpl(`${config.ollamaUrl}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: models.ollama, messages: toMessages(text, options), stream: false }),
        signal,
      });
      if (!response.ok) {
        await readTextSafe(response);
        throw httpError('ollama', response.status);
      }
      const data = await response.json();
      return String(data?.message?.content || '').trim();
    },

    async gemini({ text, options, signal, key }) {
      const messages = toMessages(text, options);
      const userText = messages.filter((m) => m.role !== 'system').map((m) => m.content).join('\n');
      const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
      const askModel = async (model) => {
        const response = await fetchImpl(
          `${config.geminiBaseUrl}/models/${encodeURIComponent(model)}:generateContent`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
            body: JSON.stringify({
              contents: [{ role: 'user', parts: [{ text: userText }] }],
              ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
              generationConfig: { temperature: 0.5, maxOutputTokens: 900 },
            }),
            signal,
          },
        );
        if (!response.ok) {
          await readTextSafe(response);
          throw httpError('gemini', response.status);
        }
        const data = await response.json();
        const parts = data?.candidates?.[0]?.content?.parts || [];
        return parts.map((p) => String(p.text || '')).join('').trim();
      };
      // مدل اصلی ممکن است حذف شده باشد (۴۰۴) یا خالی/کند جواب بدهد؛ مدل سبک جایگزین است.
      const chain = [models.gemini];
      if (models.geminiLite && models.geminiLite !== models.gemini) chain.push(models.geminiLite);
      let lastError = null;
      for (const model of chain) {
        try {
          const answer = await askModel(model);
          if (answer) return answer;
          lastError = Object.assign(new Error('empty-answer'), { code: 'empty' });
        } catch (error) {
          lastError = error;
          if (error && (error.status === 401 || error.status === 403)) throw error;
        }
      }
      throw lastError || Object.assign(new Error('gemini-failed'), { code: 'failed' });
    },

    async groq({ text, options, signal, key }) {
      const messages = toMessages(text, options);
      // اگر مدل تنظیم‌شده روی Groq حذف شده باشد (۴۰۴)، مدل‌های جاری امتحان می‌شوند.
      const tries = [];
      if (models.groq) tries.push(String(models.groq));
      for (const m of ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b']) {
        if (!tries.includes(m)) tries.push(m);
      }
      let lastError = null;
      for (const model of tries) {
        try {
          const answer = await openAiCompatible({
            baseUrl: config.groqBaseUrl, model, key, prefix: 'groq', messages, signal,
            extraHeaders: { 'user-agent': BROWSER_USER_AGENT },
            // مدل‌های استدلالی Groq بدون این تنظیم، توکن را در فکرکردن خرج می‌کنند و متن خالی می‌دهند.
            extraBody: /gpt-oss/.test(model) ? { reasoning_effort: 'low', max_tokens: 1200 } : {},
          });
          if (answer) return answer;
          lastError = Object.assign(new Error('empty-answer'), { code: 'empty' });
        } catch (error) {
          lastError = error;
          // کلید یا شبکه رد شده است: مدل دیگر هم جواب نمی‌دهد.
          if (error && (error.status === 401 || error.status === 403)) throw error;
        }
      }
      throw lastError || Object.assign(new Error('groq-failed'), { code: 'failed' });
    },

    async openrouter({ text, options, signal, key }) {
      const messages = toMessages(text, options);
      const tries = [];
      if (models.openrouter) tries.push(String(models.openrouter));
      for (const m of ['nvidia/nemotron-3-ultra-550b-a55b:free', 'google/gemma-4-31b-it:free']) {
        if (!tries.includes(m)) tries.push(m);
      }
      let lastError = null;
      for (const model of tries) {
        try {
          const answer = await openAiCompatible({
            baseUrl: config.openrouterBaseUrl, model, key, prefix: 'openrouter', messages, signal,
            extraHeaders: { 'x-title': 'JARVIS' },
          });
          if (answer) return answer;
          lastError = Object.assign(new Error('empty-answer'), { code: 'empty' });
        } catch (error) {
          lastError = error;
          if (error && (error.status === 401 || error.status === 403)) throw error;
        }
      }
      throw lastError || Object.assign(new Error('openrouter-failed'), { code: 'failed' });
    },

    async cohere({ text, options, signal, key }) {
      const messages = toMessages(text, options);
      const tries = [];
      if (models.cohere) tries.push(String(models.cohere));
      for (const m of ['command-a-03-2025', 'c4ai-aya-expanse-32b']) {
        if (!tries.includes(m)) tries.push(m);
      }
      let lastError = null;
      for (const model of tries) {
        try {
          const response = await fetchImpl(`${config.cohereBaseUrl}/chat`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
            body: JSON.stringify({ model, messages }),
            signal,
          });
          if (!response.ok) {
            await readTextSafe(response);
            throw httpError('cohere', response.status);
          }
          const data = await response.json();
          // Cohere v2: message.content[].text — v1 قدیمی: text
          const parts = data?.message?.content;
          const answer = Array.isArray(parts)
            ? parts.map((p) => String(p.text || '')).join('').trim()
            : String(data?.text || '').trim();
          if (answer) return answer;
          lastError = Object.assign(new Error('empty-answer'), { code: 'empty' });
        } catch (error) {
          lastError = error;
          if (error && (error.status === 401 || error.status === 403)) throw error;
        }
      }
      throw lastError || Object.assign(new Error('cohere-failed'), { code: 'failed' });
    },
  };
}

async function callInjected(provider, payload) {
  // شکل‌های پشتیبانی‌شده: تابع، یا آبجکت با ask/chat/respond
  if (typeof provider === 'function') return provider(payload.text, payload.options);
  const fn = provider?.ask || provider?.chat || provider?.respond;
  if (typeof fn !== 'function') throw new Error('provider-shape');
  // gemini.js (سازگار با brain.js): ask({text, system, signal, model})
  if (provider && typeof provider.ask === 'function' && provider.constructor && provider.constructor.name === 'GeminiService') {
    return fn.call(provider, {
      text: payload.text,
      system: payload.options?.system || '',
      signal: payload.signal,
      model: payload.options?.model || '',
    });
  }
  return fn.call(provider, payload);
}

class BrainRouter {
  constructor({ dataDir, config, fetchImpl = globalThis.fetch, providers = {}, gemini = null, keyReader = null } = {}) {
    this.dataDir = dataDir || defaultDataDir();
    this.config = mergeConfig({ ...(loadRouterConfig(this.dataDir)), ...(config || {}) });
    // اگر config دستی داده شده ولی enabled ناقص باشد mergeConfig آن را کامل می‌کند.
    if (config) this.config = mergeConfig(config.enabled || config.models ? config : this.config);
    this.fetchImpl = fetchImpl;
    this.injected = providers || {};
    this.gemini = gemini || this.injected.gemini || null;
    this.keyReader = keyReader || ((id) => this._readKey(id));
    this.builtin = createBuiltinProviders(this);
    if (this.gemini && !this.injected.gemini) this.injected.gemini = this.gemini;
  }

  _readKey(id) {
    const fromFile = readKeyFile(path.join(this.dataDir, KEY_FILES[id] || ''));
    if (fromFile) return fromFile;
    const envName = KEY_ENV[id];
    return envName ? String(process.env[envName] || '').trim() : '';
  }

  getConfig() {
    return JSON.parse(JSON.stringify(this.config));
  }

  // تنظیمات در فایل brain-router.json می‌ماند تا کاربر سرویس‌ها را روشن/خاموش کند.
  saveConfig(next) {
    assertNotOnCDrive(this.dataDir);
    this.config = mergeConfig({ ...this.config, ...(next || {}) });
    fs.mkdirSync(this.dataDir, { recursive: true });
    const file = path.join(this.dataDir, 'brain-router.json');
    fs.writeFileSync(file, `${JSON.stringify(this.config, null, 2)}\n`, 'utf8');
    this.builtin = createBuiltinProviders(this);
    return this.getConfig();
  }

  setServiceEnabled(id, enabled) {
    if (![...SERVICE_IDS, 'localWhisper'].includes(id)) throw new Error(`unknown-service:${id}`);
    const next = this.getConfig();
    next.enabled[id] = Boolean(enabled);
    return this.saveConfig(next);
  }

  isEnabled(id) {
    return this.config.enabled[id] !== false;
  }

  hasKey(id) {
    if (id === 'ollama') return this.isEnabled('ollama'); // محلی کلید ندارد
    if (id === 'gemini' && this.gemini && typeof this.gemini.hasKey === 'function') {
      try { return Boolean(this.gemini.hasKey()); } catch (e) { /* fall through */ }
    }
    return String(this.keyReader(id) || '').length > 8;
  }

  availableProviders() {
    return SERVICE_IDS.filter((id) => this.isEnabled(id) && this.hasKey(id));
  }

  status() {
    return {
      dataDir: this.dataDir,
      timeoutMs: this.config.timeoutMs,
      parallelCount: this.config.parallelCount,
      services: SERVICE_IDS.map((id) => ({
        id,
        enabled: this.isEnabled(id),
        hasKey: id === 'ollama' ? null : this.hasKey(id),
        available: this.isEnabled(id) && this.hasKey(id),
        model: id === 'gemini' ? this.config.models.gemini : this.config.models[id] || null,
        keyFile: KEY_FILES[id] ? path.join(this.dataDir, KEY_FILES[id]) : null,
      })),
      localWhisper: {
        enabled: this.isEnabled('localWhisper'),
        url: this.config.localWhisperUrl || null,
        model: this.config.localWhisperModel,
      },
    };
  }

  // ترتیب زنجیره‌ی ترتیبی (failover)
  chainOrder() {
    return this.config.order.filter((id) => this.availableProviders().includes(id));
  }

  // برنامه‌ی اجرا برای یک متن: سبک=فقط محلی اول، سخت=موازی، معمولی=زنجیره.
  plan(text, options = {}) {
    const kind = options.kind && ['light', 'normal', 'hard'].includes(options.kind)
      ? options.kind : classifyQuestion(text);
    const available = this.availableProviders();
    const wanted = Array.isArray(options.providers)
      ? options.providers.filter((id) => available.includes(id))
      : available;

    const effectiveMode = options.mode || 'auto';
    if (options.forceProvider && available.includes(options.forceProvider)) {
      return { kind, mode: 'sequential', providers: [options.forceProvider] };
    }
    if (effectiveMode === 'parallel' || (effectiveMode === 'auto' && kind === 'hard')) {
      const count = clampInt(options.parallelCount, 1, 3, this.config.parallelCount);
      // برای موازی، ابری‌ها اول‌اند (سریع و قوی)، محلی اگر جا ماند.
      const preferred = ['groq', 'gemini', 'openrouter', 'cohere', 'ollama'].filter((id) => wanted.includes(id));
      const picked = preferred.slice(0, Math.max(1, count));
      if (picked.length >= 2) return { kind, mode: 'parallel', providers: picked };
      return { kind, mode: 'sequential', providers: this.chainOrder().filter((id) => wanted.includes(id)) };
    }
    if (effectiveMode === 'auto' && kind === 'light') {
      // اول فقط محلی؛ بقیه فقط اگر محلی شکست خورد (در askBrainDetailed).
      const localOnly = wanted.includes('ollama') ? ['ollama'] : [];
      return { kind, mode: 'light', providers: localOnly.length ? localOnly : this.chainOrder().filter((id) => wanted.includes(id)) };
    }
    return { kind, mode: 'sequential', providers: this.chainOrder().filter((id) => wanted.includes(id)) };
  }

  async _askOne(id, text, options = {}) {
    const started = Date.now();
    const timeoutMs = clampInt(options.timeoutMs, 1, 120000, this.config.timeoutMs);
    try {
      const result = await withTimeout(async (signal) => {
        let answer;
        const injected = this.injected[id];
        if (injected) {
          answer = await callInjected(injected, { text, options, signal, id });
          // Gemini تزریقی (gemini.js): null یعنی شکست؛ با مدل سبک یک بار دیگر اگر بود.
          if (id === 'gemini' && !String(answer || '').trim() && this.gemini?.ask && this.config.models.geminiLite) {
            answer = await this.gemini.ask({
              text, system: options.system || '', signal, model: this.config.models.geminiLite,
            });
          }
        } else {
          const key = id === 'ollama' ? '' : String(this.keyReader(id) || '');
          answer = await this.builtin[id]({ text, options, signal, key });
        }
        return typeof answer === 'string' ? answer : String(answer?.text || '');
      }, timeoutMs, options.signal);
      const clean = String(result || '').trim();
      if (!clean) throw Object.assign(new Error('empty-answer'), { code: 'empty' });
      return { ok: true, provider: id, text: clean, durationMs: Date.now() - started };
    } catch (error) {
      return {
        ok: false, provider: id, text: '',
        durationMs: Date.now() - started,
        error: String(error?.message || error || 'failed').slice(0, 200),
        code: error?.code || (error?.message === 'timeout' ? 'timeout' : 'failed'),
      };
    }
  }

  async askBrainDetailed(text, options = {}) {
    const attempts = [];
    try {
      const question = String(text == null ? '' : text).trim().slice(0, 4000);
      if (!question) {
        return { ok: false, text: ALL_SERVICES_FAILED, provider: null, kind: 'light', mode: 'sequential', providers: [], attempts, durationMs: 0 };
      }
      const started = Date.now();
      const asksPersian = hasPersian(question);
      const askOptions = asksPersian ? withPersianInstruction(options) : options;
      const plan = this.plan(question, askOptions);

      if (plan.mode === 'parallel') {
        const settled = await Promise.allSettled(
          plan.providers.map((id) => this._askOne(id, question, askOptions)),
        );
        const results = settled.map((s, i) => (s.status === 'fulfilled'
          ? s.value
          : { ok: false, provider: plan.providers[i], text: '', durationMs: 0, error: String(s.reason?.message || 'failed') }));
        attempts.push(...results);
        const best = pickBestAnswer(results, { preferPersian: asksPersian });
        if (best) {
          return { ok: true, text: best.text, provider: best.provider, kind: plan.kind, mode: plan.mode, providers: plan.providers, attempts, durationMs: Date.now() - started };
        }
        // همه‌ی موازی‌ها شکست خوردند: بقیه‌ی زنجیره ترتیبی
        const rest = this.chainOrder().filter((id) => !plan.providers.includes(id));
        for (const id of rest) {
          const r = await this._askOne(id, question, askOptions);
          attempts.push(r);
          if (r.ok) return { ok: true, text: r.text, provider: r.provider, kind: plan.kind, mode: 'fallback', providers: plan.providers, attempts, durationMs: Date.now() - started };
        }
      } else {
        // سبک: اول فقط محلی. اگر شکست خورد، زنجیره‌ی کامل (قاعده‌ی ۲).
        const sequence = plan.mode === 'light'
          ? [...plan.providers, ...this.chainOrder().filter((id) => !plan.providers.includes(id))]
          : plan.providers;
        let foreignAnswer = null;
        for (const id of sequence) {
          const r = await this._askOne(id, question, askOptions);
          attempts.push(r);
          if (r.ok) {
            // سؤال فارسی: جواب غیرفارسی فقط وقتی می‌ماند که هیچ سرویسی فارسی نداد.
            if (!asksPersian || hasPersian(r.text)) {
              return { ok: true, text: r.text, provider: r.provider, kind: plan.kind, mode: plan.mode, providers: sequence, attempts, durationMs: Date.now() - started };
            }
            if (!foreignAnswer) foreignAnswer = r;
          }
          if (askOptions.signal?.aborted) break;
        }
        if (foreignAnswer) {
          return { ok: true, text: foreignAnswer.text, provider: foreignAnswer.provider, kind: plan.kind, mode: plan.mode, providers: sequence, attempts, foreignAnswer: true, durationMs: Date.now() - started };
        }
      }
      return { ok: false, text: ALL_SERVICES_FAILED, provider: null, kind: plan.kind, mode: plan.mode, providers: plan.providers, attempts, durationMs: Date.now() - started };
    } catch (error) {
      return { ok: false, text: ALL_SERVICES_FAILED, provider: null, kind: classifyQuestion(text), mode: 'sequential', providers: [], attempts, error: String(error?.message || '').slice(0, 200), durationMs: 0 };
    }
  }

  // API ساده‌ی اصلی: همیشه متن برمی‌گرداند، هرگز throw نمی‌کند.
  async askBrain(text, options = {}) {
    const detail = await this.askBrainDetailed(text, options);
    return detail.ok ? detail.text : ALL_SERVICES_FAILED;
  }

  // شنیدن صدا: Groq whisper اول، بعد whisper محلی (تزریقی یا URL تنظیمات).
  async transcribeAudio(input, options = {}) {
    const attempts = [];
    const started = Date.now();
    try {
      const audio = await normalizeAudioInput(input);
      const candidates = [];
      if (this.isEnabled('groq') && this.hasKey('groq')) candidates.push('groq');
      if (this.isEnabled('localWhisper')) candidates.push('localWhisper');

      for (const id of candidates) {
        const t0 = Date.now();
        try {
          let text = '';
          if (id === 'groq' && this.injected.groqTranscribe) {
            text = await callTranscriber(this.injected.groqTranscribe, audio, options);
          } else if (id === 'groq') {
            text = await this._groqTranscribe(audio, options);
          } else if (this.injected.localWhisper) {
            text = await callTranscriber(this.injected.localWhisper, audio, options);
          } else if (this.config.localWhisperUrl) {
            text = await this._localWhisperTranscribe(audio, options);
          } else {
            throw new Error('local-whisper-not-configured');
          }
          const clean = String(text || '').trim();
          if (!clean) throw new Error('empty-transcript');
          attempts.push({ ok: true, provider: id, durationMs: Date.now() - t0 });
          return { ok: true, text: clean, provider: id, attempts, durationMs: Date.now() - started };
        } catch (error) {
          attempts.push({ ok: false, provider: id, durationMs: Date.now() - t0, error: String(error?.message || error).slice(0, 200) });
          if (options.signal?.aborted) break;
        }
      }
      return { ok: false, text: '', provider: null, message: 'صدا شنیده نشد؛ Groq و whisper محلی جواب ندادند.', attempts, durationMs: Date.now() - started };
    } catch (error) {
      return { ok: false, text: '', provider: null, message: 'صدا شنیده نشد؛ Groq و whisper محلی جواب ندادند.', attempts, durationMs: Date.now() - started };
    }
  }

  async _groqTranscribe(audio, options) {
    const form = new FormData();
    form.append('model', this.config.models.groqWhisper);
    form.append('file', new Blob([audio.buffer], { type: audio.mimetype }), audio.filename);
    if (options.language || 'fa') form.append('language', String(options.language || 'fa'));
    if (options.initialPrompt) form.append('prompt', String(options.initialPrompt).slice(0, 900));
    const response = await this.fetchImpl(`${this.config.groqBaseUrl}/audio/transcriptions`, {
      method: 'POST',
      // User-Agent مرورگری: Groq به بعضی عامل‌های خودکار خطای ۴۰۳ می‌دهد.
      headers: { authorization: `Bearer ${this.keyReader('groq')}`, 'user-agent': BROWSER_USER_AGENT },
      body: form,
      signal: options.signal || undefined,
    });
    if (!response.ok) { await readTextSafe(response); throw httpError('groq-whisper', response.status); }
    const data = await response.json();
    return String(data?.text || '').trim();
  }

  async _localWhisperTranscribe(audio, options) {
    const form = new FormData();
    form.append('model', this.config.localWhisperModel);
    form.append('file', new Blob([audio.buffer], { type: audio.mimetype }), audio.filename);
    const response = await this.fetchImpl(normalizeUrl(this.config.localWhisperUrl, this.config.localWhisperUrl), {
      method: 'POST',
      body: form,
      signal: options.signal || undefined,
    });
    if (!response.ok) { await readTextSafe(response); throw httpError('local-whisper', response.status); }
    const data = await response.json();
    return String(data?.text || data?.transcript || '').trim();
  }
}

async function normalizeAudioInput(input) {
  if (Buffer.isBuffer(input) || input instanceof Uint8Array) {
    return { buffer: Buffer.from(input), filename: 'audio.webm', mimetype: 'audio/webm' };
  }
  if (typeof input === 'string' && input) {
    return { buffer: await fs.promises.readFile(input), filename: path.basename(input), mimetype: 'audio/webm' };
  }
  const buffer = input?.buffer || input?.data;
  if (Buffer.isBuffer(buffer) || buffer instanceof Uint8Array) {
    return {
      buffer: Buffer.from(buffer),
      filename: String(input.filename || 'audio.webm'),
      mimetype: String(input.mimetype || input.mimeType || 'audio/webm'),
    };
  }
  throw new Error('audio-input');
}

async function callTranscriber(fn, audio, options) {
  if (typeof fn === 'function') return fn(audio.buffer, options);
  const method = fn?.transcribe || fn?.ask || fn?.listen;
  if (typeof method !== 'function') throw new Error('transcriber-shape');
  return method.call(fn, audio.buffer, options);
}

function createBrainRouter(options = {}) {
  return new BrainRouter(options);
}

// تابع ساده‌ی سطح ماژول (یک router تنبل می‌سازد).
let sharedRouter = null;
async function askBrain(text, options = {}) {
  if (!sharedRouter || options.dataDir || options.config || options.providers || options.fetchImpl) {
    sharedRouter = createBrainRouter({
      dataDir: options.dataDir,
      config: options.config,
      providers: options.providers,
      fetchImpl: options.fetchImpl,
      gemini: options.gemini,
    });
  }
  return sharedRouter.askBrain(text, options);
}

module.exports = {
  BrainRouter,
  createBrainRouter,
  askBrain,
  classifyQuestion,
  isComplexQuestion: classifyQuestion,
  pickBestAnswer,
  withPersianInstruction,
  PERSIAN_ONLY_INSTRUCTION,
  completenessScore,
  loadRouterConfig,
  mergeConfig,
  defaultDataDir,
  readKeyFile,
  ALL_SERVICES_FAILED,
  EMPTY_ANSWER_MESSAGE,
  DEFAULT_CONFIG,
  DEFAULT_MODELS,
  SERVICE_IDS,
  KEY_FILES,
  // سازگاری نامی با brain.js
  hasPersian,
};
