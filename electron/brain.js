'use strict';

// The brain layer. Two interchangeable providers sit behind one interface:
// a local Ollama server and any OpenAI-compatible chat service.
// API keys are stored only by the main process and are never logged or sent
// back to the renderer.

const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';
const DEFAULT_OLLAMA_MODEL = 'qwen2.5';
const DEFAULT_OPENAI_BASE = 'https://api.openai.com/v1';
const DEFAULT_OPENAI_MODEL = 'gpt-4o-mini';
const MAX_HISTORY_MESSAGES = 4;
const MAX_SENTENCE_CHARS = 180;
const CONNECT_TIMEOUT_MS = 60000;

const SYSTEM_PROMPT = [
  'تو JARVIS هستی، دستیار شخصی رادمن روی ویندوز.',
  'کوتاه، روشن و محاوره‌ای جواب بده. حرف اضافه نزن.',
  'همیشه فارسی جواب بده، حتی اگر کاربر انگلیسی یا زبان دیگری حرف زد.',
  'در جواب هیچ حرف ژاپنی، چینی، کره‌ای، روسی یا عربی ننویس.',
  'فقط کاری را بگو که واقعاً انجام داده‌ای. اگر کاری را انجام نداده‌ای یا نمی‌توانی انجام بدهی، صریح بگو.',
  'از خودت ادعای انجام کار نکن و اطلاعات از خودت نساز.',
  'اگر برای انجام درخواست به ابزار نیاز داری، از ابزارهای موجود استفاده کن و نتیجه‌ی واقعی ابزار را به کاربر بگو.',
  'هرگز خودت را به‌جای کاربر تأییدکننده‌ی کارهای حساس نگذار؛ تأیید فقط کار کاربر است.',
  'در جواب معمولی هرگز کد، دستور PowerShell، مسیر فایل، مارک‌داون یا بلوک کد ننویس.',
  'اگر ابزاری برای انجام کار در دسترس نیست، در یک جمله بگو نمی‌توانم و یک راه جایگزین ساده پیشنهاد بده.',
].join('\n');

const PERSIAN_RE = /[\u0600-\u06FF]/;
const CODE_FENCE_RE = /```[\s\S]*?```/g;
const INLINE_CODE_RE = /`[^`]*`/g;
const NON_PERSIAN_SCRIPT_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\u0400-\u04ff\u0370-\u03ff\u0590-\u05ff\u0900-\u097f\u0e00-\u0e7f]+/g;

function hasPersian(text) {
  return PERSIAN_RE.test(String(text == null ? '' : text));
}

// Removes code, commands and foreign scripts from a sentence before it is
// shown or spoken. Empty results are dropped by the caller.
function sanitizeAnswer(text) {
  let value = String(text == null ? '' : text);
  value = value.replace(CODE_FENCE_RE, ' ');
  value = value.replace(INLINE_CODE_RE, ' ');
  value = value.replace(NON_PERSIAN_SCRIPT_RE, ' ');
  value = value.replace(/\b[A-Za-z]:\\[^\s،؛]+/g, ' ');
  value = value.replace(/\s+/g, ' ').trim();
  return value;
}

// A rough test for questions that deserve the cloud model.
function isComplexQuestion(text) {
  const value = String(text == null ? '' : text).trim();
  if (value.length > 140) return true;
  const words = [
    'تحلیل',
    'مقایسه',
    'چرا',
    'چطور',
    'توضیح بده',
    'کد',
    'برنامه بنویس',
    'ترجمه',
    'مقاله',
    'خلاصه کن',
    'ریاضی',
    'معادله',
    'جستجو',
    'جست‌وجو',
    'سرچ',
    'خبر',
    'قیمت',
    'صفحه',
    'ببین',
    'explain',
    'compare',
    'analyze',
    'search',
  ];
  const lower = value.toLowerCase();
  return words.some((word) => lower.includes(word));
}

const MESSAGES = Object.freeze({
  ollamaDown: 'Ollama در دسترس نیست. مطمئن شو نصب و روشن است.',
  ollamaModel: 'مدل مغز روی این کامپیوتر نیست. با دستور ollama pull آن را نصب کن.',
  openaiKey: 'کلید API را در تنظیمات مغز بگذار.',
  openaiAuth: 'کلید API پذیرفته نشد. کلید را بررسی کن.',
  openaiDown: 'سرویس مغز در دسترس نیست. آدرس و اتصال اینترنت را بررسی کن.',
  empty: 'پاسخی از مغز نرسید. دوباره تلاش کن.',
  busy: 'یک پاسخ دیگر در جریان است. اول آن را لغو کن.',
  stopped: 'پاسخ لغو شد.',
  timeout: 'مغز پاسخ نداد. دوباره تلاش کن.',
  crashed: 'ارتباط با مغز برقرار نشد. دوباره تلاش کن.',
});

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

function normalizeModel(value, fallback) {
  const text = String(value == null ? '' : value).trim();
  return text.slice(0, 200) || fallback;
}

// Splits streamed text into speakable sentences. `rest` is the incomplete tail.
function splitSentences(text, flush) {
  const source = String(text == null ? '' : text);
  const sentences = [];
  let start = 0;

  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if ('.!?؟…'.includes(char)) {
      let end = i + 1;
      while (end < source.length && '.!?؟…'.includes(source[end])) end += 1;
      if (end >= source.length) {
        if (flush) {
          const sentence = source.slice(start).trim();
          if (sentence) sentences.push(sentence);
          start = source.length;
        }
        break;
      }
      if (/\s/.test(source[end]) || source[end] === '\n') {
        const sentence = source.slice(start, end).trim();
        if (sentence) sentences.push(sentence);
        start = end;
        i = end - 1;
      }
    } else if (char === '\n') {
      const sentence = source.slice(start, i).trim();
      if (sentence) sentences.push(sentence);
      start = i + 1;
    } else if (i - start >= MAX_SENTENCE_CHARS && /[،,;؛\s]/.test(char)) {
      const sentence = source.slice(start, i).trim();
      if (sentence) sentences.push(sentence);
      start = i + 1;
    }
  }

  if (flush && start < source.length) {
    const sentence = source.slice(start).trim();
    if (sentence) sentences.push(sentence);
    start = source.length;
  }

  return { sentences, rest: source.slice(start) };
}

function normalizeToolCalls(rawCalls) {
  if (!Array.isArray(rawCalls)) return [];
  return rawCalls
    .map((call, index) => {
      const fn = call?.function || call || {};
      let args = fn.arguments;
      if (args == null) args = '{}';
      if (typeof args === 'object') args = JSON.stringify(args);
      const name = String(fn.name || '').trim();
      if (!name) return null;
      return {
        id: String(call?.id || `call-${index + 1}`),
        name,
        arguments: String(args),
      };
    })
    .filter(Boolean);
}

const MODE_PROMPTS = {
  home: 'حالت خانه: کوتاه، گرم و دوستانه پاسخ بده. بیشتر از دو جمله لازم نیست.',
  work: 'حالت کار: دقیق و کاری پاسخ بده. اگر ابزار لازم است، از ابزارهای در دسترس استفاده کن.',
  meeting: 'حالت جلسه: پاسخ را کوتاه و فقط متنی بده. هیچ ابزاری را بدون تأیید صریح کاربر اجرا نکن.',
  voice:
    'حالت دستیار صوتی: پاسخ را در یک یا دو جمله‌ی کوتاه و گفتاری بده. کد، مسیر فایل و دستور ننویس. فقط فارسی جواب بده.',
};

function buildMessages(history, userText, { appMode = '', memory = '' } = {}) {
  const recent = history.slice(-MAX_HISTORY_MESSAGES);
  const extra = [];
  if (MODE_PROMPTS[appMode]) extra.push(MODE_PROMPTS[appMode]);
  if (memory) extra.push(`چیزهایی که از کاربر می‌دانی (فقط برای شخصی‌سازی):\n${memory}`);
  return [
    { role: 'system', content: extra.length ? `${SYSTEM_PROMPT}\n${extra.join('\n')}` : SYSTEM_PROMPT },
    ...recent.map((message) => ({ role: message.role, content: message.content })),
    { role: 'user', content: String(userText) },
  ];
}

function createKeyStore({ configDir, encrypt, decrypt }) {
  const file = path.join(configDir, 'brain-secrets.json');
  let cached = null;

  function readFile() {
    if (cached !== null) return cached;
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      cached = typeof parsed.key === 'string' ? parsed : {};
    } catch (error) {
      cached = {};
    }
    return cached;
  }

  function decode(value) {
    try {
      if (decrypt) return decrypt(Buffer.from(value, 'base64'));
      return Buffer.from(value, 'base64').toString('utf8');
    } catch (error) {
      return '';
    }
  }

  return {
    hasKey() {
      const data = readFile();
      return typeof data.key === 'string' && decode(data.key).length > 0;
    },
    getKey() {
      const data = readFile();
      return typeof data.key === 'string' ? decode(data.key) : '';
    },
    setKey(key) {
      const text = String(key || '').trim().slice(0, 1000);
      if (!text) return false;
      const encoded = encrypt
        ? encrypt(Buffer.from(text, 'utf8')).toString('base64')
        : Buffer.from(text, 'utf8').toString('base64');
      fs.mkdirSync(configDir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ version: 1, key: encoded }, null, 2), {
        mode: 0o600,
      });
      try {
        fs.chmodSync(file, 0o600);
      } catch (error) {
        /* Windows ignores POSIX modes */
      }
      cached = { version: 1, key: encoded };
      return true;
    },
    clear() {
      cached = {};
      try {
        fs.rmSync(file, { force: true });
      } catch (error) {
        /* ignore */
      }
    },
  };
}

async function readBody(response) {
  try {
    return await response.text();
  } catch (error) {
    return '';
  }
}

async function* ollamaStream({ baseUrl, model, messages, tools, signal, fetchImpl }) {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), CONNECT_TIMEOUT_MS);

  let response;
  try {
    response = await fetchImpl(`${normalizeUrl(baseUrl, DEFAULT_OLLAMA_URL)}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        messages,
        stream: true,
        ...(tools && tools.length > 0 ? { tools } : {}),
      }),
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timer);
    if (signal?.aborted) throw Object.assign(new Error('aborted'), { code: 'aborted' });
    throw Object.assign(new Error(MESSAGES.ollamaDown), { code: 'unreachable' });
  }
  clearTimeout(timer);

  if (!response.ok) {
    const body = await readBody(response);
    if (response.status === 404 || /model.*not found/i.test(body)) {
      throw Object.assign(new Error(MESSAGES.ollamaModel), { code: 'model' });
    }
    throw Object.assign(new Error(MESSAGES.ollamaDown), { code: 'unreachable' });
  }

  const decoder = new TextDecoder();
  let buffer = '';
  const toolCalls = [];
  try {
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        let data;
        try {
          data = JSON.parse(line);
        } catch (error) {
          continue;
        }
        if (data.error) {
          throw Object.assign(new Error(MESSAGES.ollamaModel), { code: 'model' });
        }
        const token = data.message?.content;
        if (token) yield { type: 'token', text: token };
        if (data.message?.tool_calls) {
          toolCalls.push(...normalizeToolCalls(data.message.tool_calls));
        }
      }
    }
    if (buffer.trim()) {
      try {
        const data = JSON.parse(buffer);
        if (data.message?.content) yield { type: 'token', text: data.message.content };
        if (data.message?.tool_calls) {
          toolCalls.push(...normalizeToolCalls(data.message.tool_calls));
        }
      } catch (error) {
        /* ignore a cut final line */
      }
    }
    if (toolCalls.length > 0) yield { type: 'tool_calls', calls: toolCalls };
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

async function* openaiStream({ baseUrl, model, messages, tools, apiKey, signal, fetchImpl }) {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), CONNECT_TIMEOUT_MS);

  let response;
  try {
    response = await fetchImpl(`${normalizeUrl(baseUrl, DEFAULT_OPENAI_BASE)}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages,
        stream: true,
        ...(tools && tools.length > 0 ? { tools } : {}),
      }),
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timer);
    if (signal?.aborted) throw Object.assign(new Error('aborted'), { code: 'aborted' });
    throw Object.assign(new Error(MESSAGES.openaiDown), { code: 'unreachable' });
  }
  clearTimeout(timer);

  if (!response.ok) {
    // Never include request headers in the error. The body cannot contain the key.
    await readBody(response);
    if (response.status === 401 || response.status === 403) {
      throw Object.assign(new Error(MESSAGES.openaiAuth), { code: 'auth' });
    }
    throw Object.assign(new Error(MESSAGES.openaiDown), { code: 'unreachable' });
  }

  const decoder = new TextDecoder();
  let buffer = '';
  const callMap = new Map();
  let done = false;
  try {
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload) continue;
        if (payload === '[DONE]') {
          done = true;
          break;
        }
        let data;
        try {
          data = JSON.parse(payload);
        } catch (error) {
          continue;
        }
        const delta = data.choices?.[0]?.delta;
        const token = delta?.content;
        if (token) yield { type: 'token', text: token };
        for (const part of delta?.tool_calls || []) {
          const index = Number.isInteger(part.index) ? part.index : 0;
          const current = callMap.get(index) || { id: '', name: '', arguments: '' };
          if (part.id) current.id = part.id;
          if (part.function?.name) current.name += part.function.name;
          if (part.function?.arguments) current.arguments += part.function.arguments;
          callMap.set(index, current);
        }
      }
      if (done) break;
    }
    const calls = [...callMap.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([index, call]) => ({
        id: call.id || `call-${index + 1}`,
        name: call.name,
        arguments: call.arguments || '{}',
      }))
      .filter((call) => call.name);
    if (calls.length > 0) yield { type: 'tool_calls', calls };
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

class BrainService extends EventEmitter {
  constructor({ configDir, fetchImpl = globalThis.fetch, keyStore, tools = null, gemini = null } = {}) {
    super();
    this.fetchImpl = fetchImpl;
    this.tools = tools;
    this.gemini = gemini;
    this.keyStore =
      keyStore ||
      createKeyStore({
        configDir: configDir || path.join(process.cwd(), '.jarvis-brain'),
      });
    this.history = [];
    this.historyVersion = 0;
    this.controller = null;
    this.active = null;
    this.requestId = 0;
  }

  getKeyStatus() {
    return { hasKey: this.keyStore.hasKey() };
  }

  saveApiKey(key) {
    const saved = this.keyStore.setKey(key);
    return saved ? { ok: true, hasKey: true } : { ok: false, hasKey: false, message: MESSAGES.openaiKey };
  }

  clearApiKey() {
    this.keyStore.clear();
    return { ok: true, hasKey: false };
  }

  resetHistory() {
    this.history = [];
    this.historyVersion += 1;
  }

  setHistory(messages) {
    this.historyVersion += 1;
    this.history = Array.isArray(messages)
      ? messages
          .filter((message) => message && (message.role === 'user' || message.role === 'assistant'))
          .map((message) => ({ role: message.role, content: String(message.content || '') }))
          .filter((message) => message.content)
          .slice(-MAX_HISTORY_MESSAGES)
      : [];
  }

  _config(raw) {
    const config = raw && typeof raw === 'object' ? raw : {};
    const requested = String(config.brainMode || config.mode || '').trim();
    const brainMode = ['gemini', 'hybrid', 'local', 'openai'].includes(requested)
      ? requested
      : 'hybrid';
    const local = {
      mode: 'ollama',
      brainMode,
      baseUrl: normalizeUrl(config.ollamaUrl, DEFAULT_OLLAMA_URL),
      model: normalizeModel(config.ollamaModel, DEFAULT_OLLAMA_MODEL),
    };
    if (brainMode === 'openai') {
      return {
        mode: 'openai',
        brainMode,
        baseUrl: normalizeUrl(config.openaiBaseUrl, DEFAULT_OPENAI_BASE),
        model: normalizeModel(config.openaiModel, DEFAULT_OPENAI_MODEL),
      };
    }
    return local;
  }

  _useGemini(config, question) {
    if (!this.gemini || !this.gemini.available()) return false;
    if (config.brainMode === 'gemini') return true;
    if (config.brainMode === 'hybrid') return isComplexQuestion(question);
    return false;
  }

  // One short non-streaming local answer, used to repair a foreign-language reply.
  async _localOnce({ config, question, apiKey }) {
    const messages = [
      { role: 'system', content: `${SYSTEM_PROMPT}\nفقط فارسی جواب بده.` },
      { role: 'user', content: String(question) },
    ];
    try {
      if (config.mode === 'openai') {
        const response = await this.fetchImpl(`${config.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({ model: config.model, messages, stream: false }),
          signal: AbortSignal.timeout(30000),
        });
        if (!response.ok) return '';
        const data = await response.json();
        return String(data?.choices?.[0]?.message?.content || '').trim();
      }
      const response = await this.fetchImpl(`${config.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: config.model, messages, stream: false }),
        signal: AbortSignal.timeout(30000),
      });
      if (!response.ok) return '';
      const data = await response.json();
      return String(data?.message?.content || '').trim();
    } catch (error) {
      return '';
    }
  }

  async _repairPersian({ config, question, answer, apiKey }) {
    if (this.gemini && this.gemini.available()) {
      const fixed = await this.gemini.ask({
        text: `این پاسخ را فقط به فارسی روان و کوتاه بازنویسی کن. اگر انگلیسی است ترجمه کن:\n${answer}`,
        system: 'فقط فارسی جواب بده. هیچ حرف غیرفارسی و غیرلاتین ننویس.',
      });
      if (fixed && hasPersian(fixed)) return sanitizeAnswer(fixed);
    }
    const local = await this._localOnce({ config, question, apiKey });
    if (local && hasPersian(local)) return sanitizeAnswer(local);
    return '';
  }

  async check(rawConfig) {
    const config = this._config(rawConfig);
    if (config.brainMode === 'gemini' || config.brainMode === 'hybrid') {
      const ready = Boolean(this.gemini && this.gemini.available());
      // In hybrid mode the local model is enough, so this is never an error.
      if (!ready && config.brainMode === 'gemini') {
        return {
          ok: false,
          mode: 'gemini',
          message: 'کلید Gemini ذخیره نشده یا اتصال برقرار نیست.',
          guide: null,
        };
      }
      if (ready) {
        return { ok: true, mode: 'gemini', message: 'Gemini آماده است.', guide: null };
      }
      // Fall through to the local check below in hybrid mode.
    }
    if (config.mode === 'openai') {
      if (!this.keyStore.hasKey()) {
        return { ok: false, mode: config.mode, message: MESSAGES.openaiKey, guide: null };
      }
      try {
        const response = await this.fetchImpl(`${config.baseUrl}/models`, {
          headers: { authorization: `Bearer ${this.keyStore.getKey()}` },
          signal: AbortSignal.timeout(8000),
        });
        if (response.status === 401 || response.status === 403) {
          return { ok: false, mode: config.mode, message: MESSAGES.openaiAuth, guide: null };
        }
        if (!response.ok) {
          return { ok: false, mode: config.mode, message: MESSAGES.openaiDown, guide: null };
        }
        return { ok: true, mode: config.mode, message: 'سرویس مغز در دسترس است.', guide: null };
      } catch (error) {
        return { ok: false, mode: config.mode, message: MESSAGES.openaiDown, guide: null };
      }
    }

    try {
      const response = await this.fetchImpl(`${config.baseUrl}/api/tags`, {
        signal: AbortSignal.timeout(4000),
      });
      if (!response.ok) {
        return {
          ok: false,
          mode: config.mode,
          reachable: false,
          message: MESSAGES.ollamaDown,
          guide: { commands: ['ollama serve', `ollama pull ${config.model}`] },
        };
      }
      const data = await response.json();
      const models = Array.isArray(data.models) ? data.models.map((item) => String(item.name || '')) : [];
      const modelPresent = models.some(
        (name) => name === config.model || name.startsWith(`${config.model}:`),
      );
      if (!modelPresent) {
        return {
          ok: false,
          mode: config.mode,
          reachable: true,
          modelPresent: false,
          models,
          message: `Ollama روشن است، اما مدل ${config.model} نصب نیست.`,
          guide: { commands: [`ollama pull ${config.model}`] },
        };
      }
      return {
        ok: true,
        mode: config.mode,
        reachable: true,
        modelPresent: true,
        models,
        message: `Ollama آماده است. مدل ${config.model} نصب است.`,
        guide: null,
      };
    } catch (error) {
      return {
        ok: false,
        mode: config.mode,
        reachable: false,
        message: MESSAGES.ollamaDown,
        guide: {
          commands: ['ollama serve', `ollama pull ${config.model}`],
          downloadPage: 'https://ollama.com/download',
        },
      };
    }
  }

  async ask({ text, config: rawConfig, appMode = '', memory = '' } = {}) {
    const question = String(text == null ? '' : text).trim().slice(0, 4000);
    if (!question) {
      return { ok: false, message: 'پیام خالی است.' };
    }
    if (this.active) {
      return { ok: false, message: MESSAGES.busy };
    }

    const config = this._config(rawConfig);
    let apiKey = '';
    if (config.mode === 'openai') {
      apiKey = this.keyStore.getKey();
      if (!apiKey) return { ok: false, message: MESSAGES.openaiKey, code: 'key_required' };
    }

    const id = `brain-${Date.now()}-${++this.requestId}`;
    const messages = buildMessages(this.history, question, {
      appMode: ['home', 'work', 'meeting', 'voice'].includes(appMode) ? appMode : '',
      memory: String(memory || '').slice(0, 1500),
    });
    const historyVersion = this.historyVersion;
    const useGemini = this._useGemini(config, question);
    this.history.push({ role: 'user', content: question });
    this.controller = new AbortController();
    this.active = { id, partial: '', sentences: 0 };

    // Run after the IPC call returns so the renderer can attach its request id.
    setImmediate(() => {
      this._run({
        id,
        config,
        messages,
        apiKey,
        question,
        useGemini,
        signal: this.controller.signal,
        historyVersion,
      }).catch(() => {});
    });

    return { ok: true, id };
  }

  async _run({ id, config, messages, apiKey, question, useGemini, signal, historyVersion }) {
    const state = this.active;
    let pending = '';
    const toolDefinitions = this.tools ? this.tools.definitions() : [];
    this.emit('event', { type: 'start', id });
    try {
      for (let round = 0; round < 5; round += 1) {
        let roundText = '';
        const calls = [];
        const iterator =
          useGemini && this.gemini
            ? this.gemini.stream({
                text: String(question || ''),
                system: `${SYSTEM_PROMPT}\nهمیشه فقط فارسی جواب بده.`,
                signal,
              })
            : config.mode === 'openai'
              ? openaiStream({
                  baseUrl: config.baseUrl,
                  model: config.model,
                  messages,
                  tools: toolDefinitions,
                  apiKey,
                  signal,
                  fetchImpl: this.fetchImpl,
                })
              : ollamaStream({
                  baseUrl: config.baseUrl,
                  model: config.model,
                  messages,
                  tools: toolDefinitions,
                  signal,
                  fetchImpl: this.fetchImpl,
                });

        for await (const item of iterator) {
          if (signal.aborted) break;
          if (!item) continue;
          if (item.type === 'tool_calls') {
            calls.push(...item.calls);
            continue;
          }
          const token = item.text || '';
          if (!token) continue;
          state.partial += token;
          pending += token;
          roundText += token;
          this.emit('event', { type: 'delta', id, text: token });

          const split = splitSentences(pending, false);
          pending = split.rest;
          for (const sentence of split.sentences) {
            const spoken = sanitizeAnswer(sentence);
            if (!spoken) continue;
            state.sentences += 1;
            this.emit('event', { type: 'sentence', id, text: spoken, index: state.sentences });
          }
        }

        if (signal.aborted) {
          this._finishStopped(id, historyVersion);
          return;
        }
        if (calls.length === 0) break;
        if (!this.tools) {
          throw Object.assign(new Error('مدل درخواست ابزار داد، اما ابزاری در دسترس نیست.'), {
            code: 'tools',
          });
        }

        messages.push({
          role: 'assistant',
          content: roundText,
          tool_calls: calls.map((call) => {
            let args = call.arguments;
            if (config.mode !== 'openai') {
              try {
                args = JSON.parse(call.arguments || '{}');
              } catch (error) {
                args = {};
              }
            }
            return {
              id: call.id,
              type: 'function',
              function: { name: call.name, arguments: args },
            };
          }),
        });

        for (const call of calls) {
          let args = {};
          try {
            args = JSON.parse(call.arguments || '{}');
          } catch (error) {
            args = {};
          }
          const result = await this.tools.execute(call.name, args, { signal });
          messages.push({
            role: 'tool',
            tool_name: call.name,
            tool_call_id: call.id,
            content: result.text || (result.ok ? 'انجام شد.' : 'انجام نشد.'),
          });
          this.emit('event', {
            type: 'tool',
            id,
            name: call.name,
            ok: Boolean(result.ok),
            rejected: Boolean(result.rejected),
            text: result.text || '',
          });
        }
      }

      const tail = splitSentences(pending, true);
      for (const sentence of tail.sentences) {
        const spoken = sanitizeAnswer(sentence);
        if (!spoken) continue;
        state.sentences += 1;
        this.emit('event', { type: 'sentence', id, text: spoken, index: state.sentences });
      }

      let answer = sanitizeAnswer(state.partial) || state.partial.trim();
      if (!answer) {
        this.history.pop();
        this.emit('event', { type: 'error', id, message: MESSAGES.empty, code: 'empty' });
        return;
      }

      // A reply in another language is asked once more, in Persian.
      if (!hasPersian(answer)) {
        const fixed = await this._repairPersian({ config, question, answer, apiKey });
        if (fixed) {
          answer = fixed;
          state.partial = fixed;
        } else {
          answer = 'متوجه نشدم؛ لطفاً دوباره بگو.';
          state.partial = answer;
        }
        this.emit('event', { type: 'replace', id, text: answer });
      }

      if (historyVersion === this.historyVersion) {
        this.history.push({ role: 'assistant', content: answer });
        this._trimHistory();
      }
      this.emit('event', { type: 'done', id, text: answer });
    } catch (error) {
      if (error?.code === 'aborted' || signal.aborted) {
        this._finishStopped(id, historyVersion);
        return;
      }
      // Hybrid mode: if the local model failed and Gemini is ready, try it once.
      if (
        !useGemini &&
        config.brainMode === 'hybrid' &&
        this.gemini &&
        this.gemini.available() &&
        !state.partial.trim()
      ) {
        try {
          const text = await this.gemini.ask({
            text: String(question || ''),
            system: `${SYSTEM_PROMPT}\nهمیشه فقط فارسی جواب بده.`,
          });
          if (text) {
            const answer = sanitizeAnswer(text) || text;
            state.partial = answer;
            if (historyVersion === this.historyVersion) {
              this.history.push({ role: 'assistant', content: answer });
              this._trimHistory();
            }
            this.emit('event', { type: 'done', id, text: answer });
            return;
          }
        } catch (geminiError) {
          /* fall through to the normal error */
        }
      }
      if (historyVersion === this.historyVersion) {
        if (!state.partial.trim()) this.history.pop();
        else {
          this.history.push({ role: 'assistant', content: state.partial.trim() });
          this._trimHistory();
        }
      }
      this.emit('event', {
        type: 'error',
        id,
        message: error?.message || MESSAGES.crashed,
        code: error?.code || 'crashed',
        guide:
          error?.code === 'model'
            ? { commands: [`ollama pull ${config.model}`] }
            : error?.code === 'unreachable' && config.mode === 'ollama'
              ? { commands: ['ollama serve'], downloadPage: 'https://ollama.com/download' }
              : null,
      });
    } finally {
      if (this.active?.id === id) this.active = null;
      this.controller = null;
    }
  }

  _finishStopped(id, historyVersion) {
    const state = this.active;
    const partial = state && state.id === id ? state.partial.trim() : '';
    if (historyVersion === undefined || historyVersion === this.historyVersion) {
      if (partial) {
        this.history.push({ role: 'assistant', content: partial });
        this._trimHistory();
      } else {
        this.history.pop();
      }
    }
    this.emit('event', { type: 'stopped', id, text: partial, message: MESSAGES.stopped });
  }

  _trimHistory() {
    if (this.history.length > MAX_HISTORY_MESSAGES) {
      this.history = this.history.slice(-MAX_HISTORY_MESSAGES);
    }
  }

  stop() {
    if (this.controller) this.controller.abort();
    return { ok: true };
  }
}

module.exports = {
  BrainService,
  SYSTEM_PROMPT,
  MESSAGES,
  DEFAULT_OLLAMA_URL,
  DEFAULT_OLLAMA_MODEL,
  DEFAULT_OPENAI_BASE,
  DEFAULT_OPENAI_MODEL,
  MAX_HISTORY_MESSAGES,
  MAX_SENTENCE_CHARS,
  normalizeUrl,
  normalizeModel,
  splitSentences,
  sanitizeAnswer,
  hasPersian,
  isComplexQuestion,
  buildMessages,
  createKeyStore,
  ollamaStream,
  openaiStream,
  normalizeToolCalls,
};
