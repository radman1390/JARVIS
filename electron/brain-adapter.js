'use strict';

// لایه‌ی اتصال مسیریاب به اپ (main.js).
//
// هدف: اپ هیچ تغییری در رفتار ظاهری نبیند.
// این لایه همان API قبلی BrainService در brain.js را دارد:
//   ask({text, config, appMode, memory}) -> {ok:true,id} یا {ok:false,message}
//   رویداد 'event' با همان شکل قبلی: start / delta / sentence / replace / done / error / stopped
//   stop() ، check(rawConfig) ، getKeyStatus() ، saveApiKey() ، clearApiKey()
//   resetHistory() ، setHistory(messages) ، transcribeAudio(input, options)
// پس در main.js فقط ساخت BrainService با این لایه جایگزین می‌شود و بقیه‌ی کد دست نمی‌خورد.
//
// خاموش/روشن شدن مسیریاب:
//   - اگر E:\freebuff\data\brain-router.json نباشد  -> مسیر قبلی (brain.js) ، مسیریاب خاموش است.
//   - اگر در همان فایل "routerEnabled": false باشد -> مسیر قبلی.
//   - اگر ساختن یا اجرای مسیریاب خطا بدهد         -> مسیر قبلی برای همان درخواست.
//   - مسیریاب جواب ندهد و مسیر قبلی هم جواب ندهد  -> خطای فارسی ALL_SERVICES_FAILED ، بدون کرش.

const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const { createBrainRouter, ALL_SERVICES_FAILED } = require('./brain-router.js');

const DEFAULT_DATA_DIR = process.platform === 'win32' ? 'E:\\freebuff\\data' : path.join(process.cwd(), 'data');
const ROUTER_CONFIG_FILE = 'brain-router.json';
const BUSY_MESSAGE = 'یک پاسخ دیگر در جریان است. اول آن را لغو کن.';
const EMPTY_MESSAGE = 'پیام خالی است.';
const UNCLEAR_MESSAGE = 'پاسخ روشنی نرسید. یک بار دیگر بپرس.';
const PERSIAN_RE = /[\u0600-\u06FF]/;
// سؤال کد/برنامه است و جواب هم واقعاً کد دارد.
const CODE_REQUEST_RE = /(کد|برنامه|اسکریپت|تابع|code|script|function|python|پایتون|javascript|java|sql|html|css)/i;
const CODE_BLOCK_RE = /```|(^|\n)\s*(?:def |class |function |const |let |import |from |#include)/m;

function defaultDataDir() {
  return process.env.JARVIS_DATA_DIR || DEFAULT_DATA_DIR;
}

// brain.js واقعی کاربر اگر کنار این فایل باشد، از توابع خودش استفاده می‌کنیم
// (سانitizeAnswer ، splitSentences ، buildMessages) تا خروجی صوتی/متنی عین قبل بماند.
function loadBrainHelpers(injected) {
  if (injected) return injected;
  try {
    return require('./brain.js');
  } catch (error) {
    return null;
  }
}

function sanitizeWith(helpers, text) {
  const value = String(text == null ? '' : text);
  if (helpers && typeof helpers.sanitizeAnswer === 'function') {
    try { return helpers.sanitizeAnswer(value); } catch (error) { /* fall through */ }
  }
  return value.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`]*`/g, ' ').replace(/\s+/g, ' ').trim();
}

function sentencesWith(helpers, text) {
  if (helpers && typeof helpers.splitSentences === 'function') {
    try { return helpers.splitSentences(text, true).sentences || []; } catch (error) { /* fall through */ }
  }
  return String(text || '').split(/(?<=[.!?؟…])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
}

class RoutedBrainService extends EventEmitter {
  constructor({
    dataDir,
    legacyBrain = null,
    gemini = null,
    router = null,
    routerFactory = null,
    brainHelpers,
    providers,
    fetchImpl,
    config,
    legacyTranscriber = null,
    onFallback = null,
  } = {}) {
    super();
    this.dataDir = dataDir || defaultDataDir();
    this.legacyBrain = legacyBrain;
    this.gemini = gemini;
    this.legacyTranscriber = legacyTranscriber;
    this.helpers = loadBrainHelpers(brainHelpers);
    this._injectedRouter = router || null;
    this._routerFactory = routerFactory || null;
    this._routerOptions = { providers, fetchImpl, config, gemini };
    this._router = null;
    this._routerFailed = false;
    this._routerError = '';
    this.history = [];
    this.historyVersion = 0;
    this.controller = null;
    this.active = null;
    this._legacyId = null;
    this._legacyWaiters = new Map();
    this._onFallback = typeof onFallback === 'function' ? onFallback : null;

    if (this.legacyBrain && typeof this.legacyBrain.on === 'function') {
      this.legacyBrain.on('event', (event) => this._forwardLegacyEvent(event));
    }
  }

  _forwardLegacyEvent(event) {
    if (!event) return;
    const isOurs = this._legacyId && event.id === this._legacyId;
    // فقط وقتی فوروارد کن که این رویداد مال درخواست جاری ما باشد، یا مال مسیر قبلیِ در حال انتظار.
    if (!isOurs) return;
    // در حالت پشتیبان (_runWithRouter) شناسه‌ی کاربر brain-<ts>-... است ولی id رویداد legacy است.
    // برای اینکه main همان id قبلی را ببیند، رویداد legacy را با id فعلی adapter فوروارد می‌کنیم.
    const outId = this.active?.id && isOurs ? this.active.id : event.id;
    this.emit('event', outId === event.id ? event : { ...event, id: outId });
    if (['done', 'error', 'stopped'].includes(event.type)) {
      const resolve = this._legacyWaiters.get(event.id);
      if (resolve) {
        this._legacyWaiters.delete(event.id);
        resolve(event);
      }
    }
  }

  // --- روشن/خاموش بودن مسیریاب از فایل تنظیمات ---

  routerConfigPath() {
    return path.join(this.dataDir, ROUTER_CONFIG_FILE);
  }

  isRouterEnabled() {
    try {
      const raw = fs.readFileSync(this.routerConfigPath(), 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && parsed.routerEnabled === false) return false;
      return true;
    } catch (error) {
      return false; // فایل نیست یا خوانده نشد = مسیر قبلی
    }
  }

  getRouter() {
    if (this._injectedRouter) return this._injectedRouter;
    if (this._router) return this._router;
    if (this._routerFailed) return null;
    try {
      const factory = this._routerFactory
        || ((opts) => createBrainRouter({ dataDir: this.dataDir, ...opts }));
      this._router = factory({
        dataDir: this.dataDir,
        gemini: this.gemini || undefined,
        providers: this._routerOptions.providers,
        fetchImpl: this._routerOptions.fetchImpl,
        config: this._routerOptions.config,
      });
      return this._router;
    } catch (error) {
      this._routerFailed = true;
      this._routerError = String(error?.message || error).slice(0, 200);
      this._notifyFallback('router-create-failed');
      return null;
    }
  }

  _notifyFallback(reason) {
    if (!this._onFallback) return;
    try { this._onFallback({ reason, dataDir: this.dataDir }); } catch (error) { /* ignore */ }
  }

  status() {
    const router = this.isRouterEnabled() ? this.getRouter() : null;
    return {
      routerEnabled: this.isRouterEnabled(),
      router: router && typeof router.status === 'function' ? router.status() : null,
      routerError: this._routerError || null,
      hasLegacyBrain: Boolean(this.legacyBrain),
      dataDir: this.dataDir,
    };
  }

  // --- API سازگار با BrainService ---

  getKeyStatus() {
    if (this.legacyBrain && typeof this.legacyBrain.getKeyStatus === 'function') {
      return this.legacyBrain.getKeyStatus();
    }
    return { hasKey: false };
  }

  saveApiKey(key) {
    if (this.legacyBrain && typeof this.legacyBrain.saveApiKey === 'function') {
      return this.legacyBrain.saveApiKey(key);
    }
    return { ok: false, hasKey: false, message: 'مسیر قبلی مغز در دسترس نیست.' };
  }

  clearApiKey() {
    if (this.legacyBrain && typeof this.legacyBrain.clearApiKey === 'function') {
      return this.legacyBrain.clearApiKey();
    }
    return { ok: true, hasKey: false };
  }

  resetHistory() {
    this.history = [];
    this.historyVersion += 1;
    if (this.legacyBrain && typeof this.legacyBrain.resetHistory === 'function') {
      this.legacyBrain.resetHistory();
    }
  }

  setHistory(messages) {
    this.historyVersion += 1;
    this.history = Array.isArray(messages)
      ? messages
          .filter((m) => m && (m.role === 'user' || m.role === 'assistant'))
          .map((m) => ({ role: m.role, content: String(m.content || '') }))
          .filter((m) => m.content)
          .slice(-20)
      : [];
    if (this.legacyBrain && typeof this.legacyBrain.setHistory === 'function') {
      this.legacyBrain.setHistory(messages);
    }
  }

  async check(rawConfig) {
    if (this.isRouterEnabled()) {
      const router = this.getRouter();
      if (router) {
        try {
          const available = typeof router.availableProviders === 'function'
            ? router.availableProviders() : [];
          if (available.length > 0) {
            return {
              ok: true,
              mode: 'router',
              message: 'مسیریاب مغز آماده است.',
              guide: null,
              providers: available,
            };
          }
        } catch (error) {
          this._notifyFallback('router-check-failed');
        }
      }
    }
    if (this.legacyBrain && typeof this.legacyBrain.check === 'function') {
      return this.legacyBrain.check(rawConfig);
    }
    const router = this.getRouter();
    const available = router && typeof router.availableProviders === 'function' ? router.availableProviders() : [];
    if (available.length > 0) return { ok: true, mode: 'router', message: 'مسیریاب مغز آماده است.', guide: null, providers: available };
    return { ok: false, mode: 'router', message: ALL_SERVICES_FAILED, guide: null };
  }

  async ask(request = {}) {
    const question = String(request?.text == null ? '' : request.text).trim().slice(0, 4000);
    if (!question) return { ok: false, message: EMPTY_MESSAGE };
    if (this.active) return { ok: false, message: BUSY_MESSAGE };

    // مسیریاب خاموش است یا ساخته نشد: عین مسیر قبلی.
    if (!this.isRouterEnabled()) {
      return this._askLegacy(request, question);
    }
    const router = this.getRouter();
    if (!router) {
      this._notifyFallback('router-unavailable');
      return this._askLegacy(request, question);
    }

    const id = `brain-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    this.controller = new AbortController();
    this.active = { id, partial: '', sentences: 0 };
    const runArgs = { id, request, question, router, signal: this.controller.signal };
    setImmediate(() => {
      this._runWithRouter(runArgs).catch(() => {
        if (this.active?.id === id) this.active = null;
        this.controller = null;
      });
    });
    return { ok: true, id };
  }

  // نسخه‌ی promise ساده برای main.js: همیشه متن برمی‌گرداند، هرگز throw نمی‌کند.
  async askText(text, options = {}) {
    try {
      const result = await this.ask({ text, ...options });
      if (!result || result.ok === false) {
        // خطای راه‌اندازی (خالی/مشغول): در مسیر قبلی main همین پیام را می‌دید؛ برای متن ساده پیام شکست کامل امن‌تر است.
        return result?.message === EMPTY_MESSAGE || result?.message === BUSY_MESSAGE
          ? result.message : ALL_SERVICES_FAILED;
      }
      const id = result.id;
      return await new Promise((resolve) => {
        const timer = setTimeout(() => { cleanup(); resolve(ALL_SERVICES_FAILED); }, 20000);
        const cleanup = () => {
          clearTimeout(timer);
          this.off('event', onEvent);
        };
        const onEvent = (event) => {
          if (!event || event.id !== id) return;
          if (event.type === 'done') { cleanup(); resolve(String(event.text || '').trim() || ALL_SERVICES_FAILED); }
          else if (event.type === 'error') { cleanup(); resolve(String(event.message || ALL_SERVICES_FAILED).trim() || ALL_SERVICES_FAILED); }
          else if (event.type === 'stopped') { cleanup(); resolve(String(event.text || '').trim() || ALL_SERVICES_FAILED); }
        };
        this.on('event', onEvent);
      });
    } catch (error) {
      return ALL_SERVICES_FAILED;
    }
  }

  async _runWithRouter({ id, request, question, router, signal }) {
    this.emit('event', { type: 'start', id });
    let detail = null;
    try {
      const messages = this._buildMessages(question, request);
      detail = await router.askBrainDetailed(question, {
        messages,
        signal,
        system: request?.system || '',
        config: request?.config,
        appMode: request?.appMode,
        memory: request?.memory,
      });
    } catch (error) {
      this._notifyFallback('router-ask-failed');
      detail = null;
    }

    if (signal.aborted) {
      this._finishStopped(id);
      return;
    }

    const routerAnswer = detail && detail.ok ? String(detail.text || '').trim() : '';
    if (!routerAnswer) {
      // مسیریاب جواب نداد: برای همین درخواست برگرد به مسیر قبلی (brain.js).
      this._notifyFallback('router-no-answer');
      const legacyText = await this._runLegacyAndWait(request, question, id);
      if (legacyText !== null && legacyText !== undefined) {
        // رویدادهای مسیر قبلی همین حالا فوروارد شده‌اند؛ فقط پاک‌سازی و تمام.
        if (this.active?.id === id) this.active = null;
        this.controller = null;
        return;
      }
      // هر دو مسیر شکست خوردند: پیام فارسی روشن، بدون کرش.
      this.emit('event', { type: 'error', id, message: ALL_SERVICES_FAILED, code: 'all-services-failed' });
      if (this.active?.id === id) this.active = null;
      this.controller = null;
      return;
    }

    try {
      const spoken = sanitizeWith(this.helpers, routerAnswer);
      const questionIsPersian = PERSIAN_RE.test(question);
      // سؤال فارسی باید جواب فارسی بگیرد؛ جواب انگلیسی خوانده نمی‌شود.
      // ولی اگر کاربر کد خواسته، متن کد روی صفحه می‌ماند و فقط خواندن صوتی پاک می‌شود.
      const asksForCode = CODE_REQUEST_RE.test(question) && CODE_BLOCK_RE.test(routerAnswer);
      const answer = questionIsPersian
        ? (PERSIAN_RE.test(spoken) || asksForCode ? routerAnswer : '')
        : routerAnswer || spoken;
      if (!answer) {
        this._notifyFallback('router-unclear-answer');
        const legacyText = await this._runLegacyAndWait(request, question, id);
        if (legacyText !== null && legacyText !== undefined) {
          if (this.active?.id === id) this.active = null;
          this.controller = null;
          return;
        }
        this.emit('event', { type: 'error', id, message: UNCLEAR_MESSAGE, code: 'unclear-answer' });
        if (this.active?.id === id) this.active = null;
        this.controller = null;
        return;
      }
      this.active.partial = answer;
      this.emit('event', { type: 'delta', id, text: answer });
      // خواندن صوتی از متن پاک‌شده (بدون کد) ساخته می‌شود، نه از متن کامل.
      for (const sentenceRaw of sentencesWith(this.helpers, spoken)) {
        const sentence = sanitizeWith(this.helpers, sentenceRaw);
        if (!sentence) continue;
        this.active.sentences += 1;
        this.emit('event', { type: 'sentence', id, text: sentence, index: this.active.sentences });
      }
      this.history.push({ role: 'user', content: question });
      this.history.push({ role: 'assistant', content: answer });
      if (this.history.length > 20) this.history = this.history.slice(-20);
      this.emit('event', { type: 'done', id, text: answer });
    } finally {
      if (this.active?.id === id) this.active = null;
      this.controller = null;
    }
  }

  _buildMessages(question, request) {
    const appMode = request?.appMode || '';
    const memory = String(request?.memory || '').slice(0, 1500);
    if (this.helpers && typeof this.helpers.buildMessages === 'function') {
      try {
        return this.helpers.buildMessages(this.history, question, { appMode, memory });
      } catch (error) { /* fall through */ }
    }
    const messages = [];
    if (this.helpers?.SYSTEM_PROMPT) messages.push({ role: 'system', content: String(this.helpers.SYSTEM_PROMPT) });
    else if (request?.system) messages.push({ role: 'system', content: String(request.system) });
    for (const m of this.history.slice(-20)) messages.push({ role: m.role, content: m.content });
    messages.push({ role: 'user', content: question });
    return messages;
  }

  async _askLegacy(request, question) {
    if (!this.legacyBrain || typeof this.legacyBrain.ask !== 'function') {
      return { ok: false, message: ALL_SERVICES_FAILED, code: 'all-services-failed' };
    }
    try {
      const result = await this.legacyBrain.ask(request);
      if (result && result.ok && result.id) this._legacyId = result.id;
      return result;
    } catch (error) {
      return { ok: false, message: ALL_SERVICES_FAILED, code: 'all-services-failed' };
    }
  }

  // منتظر رویداد legacy بمان، با سقف ۱۵ ثانیه (در تست و در اپ، مسیر قبلی خیلی زودتر جواب می‌دهد).
  _waitLegacy(id, timeoutMs = 15000) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this._legacyWaiters.delete(id); resolve(null); }, timeoutMs);
      this._legacyWaiters.set(id, (event) => { clearTimeout(timer); resolve(event); });
    });
  }

  // اجرای مسیر قبلی و صبر تا done/error آن؛ متن نهایی یا null اگر مسیر قبلی نبود/نشد.
  async _runLegacyAndWait(request, question, adapterId) {
    if (!this.legacyBrain || typeof this.legacyBrain.ask !== 'function') return null;
    let result;
    let waiting = null;
    let legacyId = null;
    // شنونده‌ی موقت: چون مغز قبلی ممکن است قبل از برگشتن ask رویداد بدهد.
    const onLegacy = (event) => {
      if (!event) return;
      if (!legacyId || event.id !== legacyId) return;
      if (['done', 'error', 'stopped'].includes(event.type)) {
        clearTimeout(timer);
        this.legacyBrain.off?.('event', onLegacy);
        if (waiting) waiting(event);
      }
    };
    const timer = setTimeout(() => { try { this.legacyBrain.off?.('event', onLegacy); } catch (e) {} if (waiting) waiting(null); }, 15000);
    try {
      if (typeof this.legacyBrain.on === 'function') this.legacyBrain.on('event', onLegacy);
      result = await this.legacyBrain.ask(request);
    } catch (error) {
      clearTimeout(timer);
      try { this.legacyBrain.off?.('event', onLegacy); } catch (e) {}
      return null;
    }
    if (!result || result.ok === false || !result.id) {
      clearTimeout(timer);
      try { this.legacyBrain.off?.('event', onLegacy); } catch (e) {}
      return null;
    }
    legacyId = result.id;
    this._legacyId = legacyId;
    const finalEvent = await new Promise((resolve) => { waiting = resolve; });
    clearTimeout(timer);
    if (!finalEvent) return null;
    if (finalEvent.type === 'done') return String(finalEvent.text || '');
    return null;
  }

  _finishStopped(id) {
    const partial = this.active?.id === id ? this.active.partial.trim() : '';
    if (partial) {
      this.history.push({ role: 'assistant', content: partial });
      if (this.history.length > 20) this.history = this.history.slice(-20);
    }
    this.emit('event', { type: 'stopped', id, text: partial, message: 'پاسخ لغو شد.' });
    if (this.active?.id === id) this.active = null;
    this.controller = null;
  }

  stop() {
    try { if (this.controller) this.controller.abort(); } catch (error) { /* ignore */ }
    try { if (this.legacyBrain && typeof this.legacyBrain.stop === 'function') this.legacyBrain.stop(); } catch (error) { /* ignore */ }
    return { ok: true };
  }

  async transcribeAudio(input, options = {}) {
    try {
      if (this.isRouterEnabled()) {
        const router = this.getRouter();
        if (router && typeof router.transcribeAudio === 'function') {
          const out = await router.transcribeAudio(input, options);
          if (out && out.ok) return out;
          if (this.legacyTranscriber) return this._callLegacyTranscriber(input, options);
          return out && typeof out === 'object' ? out : { ok: false, text: '', provider: null, message: ALL_SERVICES_FAILED };
        }
      }
      if (this.legacyTranscriber) return this._callLegacyTranscriber(input, options);
      return { ok: false, text: '', provider: null, message: 'صدا شنیده نشد؛ اتصال اینترنت را چک کن.' };
    } catch (error) {
      return { ok: false, text: '', provider: null, message: 'صدا شنیده نشد؛ اتصال اینترنت را چک کن.' };
    }
  }

  async _callLegacyTranscriber(input, options) {
    const fn = this.legacyTranscriber;
    const text = typeof fn === 'function'
      ? await fn(input, options)
      : await (fn.transcribe || fn.ask).call(fn, input, options);
    const clean = String(text?.text || text || '').trim();
    if (!clean) return { ok: false, text: '', provider: 'legacy', message: 'صدا شنیده نشد؛ اتصال اینترنت را چک کن.' };
    return { ok: true, text: clean, provider: 'legacy' };
  }
}

function createRoutedBrain(options = {}) {
  return new RoutedBrainService(options);
}

module.exports = {
  RoutedBrainService,
  createRoutedBrain,
  createBrainAdapter: createRoutedBrain,
  ALL_SERVICES_FAILED,
  UNCLEAR_MESSAGE,
  ROUTER_CONFIG_FILE,
  defaultDataDir,
};
