'use strict';

// Gemini is an optional cloud brain. The key never lives in the code: it is
// read from a local text file (or the GEMINI_API_KEY environment variable).
// Every failure is silent: the caller falls back to the local model.

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
const LITE_MODEL = 'gemini-flash-lite-latest';
const FAILURE_COOLDOWN_MS = 90000;

function normalizeBase(value) {
  const text = String(value == null ? '' : value).trim();
  const candidate = text || DEFAULT_BASE_URL;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return DEFAULT_BASE_URL;
    return parsed.toString().replace(/\/+$/, '');
  } catch (error) {
    return DEFAULT_BASE_URL;
  }
}

class GeminiService {
  constructor({
    dataDir = '',
    keyFile = '',
    baseUrl = '',
    model = DEFAULT_MODEL,
    liteModel = LITE_MODEL,
    fetchImpl = globalThis.fetch,
  } = {}) {
    this.dataDir = dataDir;
    this.keyFile = keyFile || path.join(dataDir || process.cwd(), 'gemini-key.txt');
    this.baseUrl = normalizeBase(baseUrl || process.env.GEMINI_BASE_URL);
    this.model = String(model || DEFAULT_MODEL).trim() || DEFAULT_MODEL;
    this.liteModel = String(liteModel || LITE_MODEL).trim() || LITE_MODEL;
    this.fetchImpl = fetchImpl;
    this.blockedUntil = 0;
    this.lastError = '';
  }

  getKey() {
    const fromEnv = String(process.env.GEMINI_API_KEY || '').trim();
    if (fromEnv) return fromEnv;
    try {
      return fs.readFileSync(this.keyFile, 'utf8').trim();
    } catch (error) {
      return '';
    }
  }

  hasKey() {
    return this.getKey().length > 8;
  }

  saveKey(key) {
    const text = String(key == null ? '' : key).trim();
    if (text.length < 8) return { ok: false, message: 'کلید Gemini معتبر نیست.' };
    try {
      fs.mkdirSync(path.dirname(this.keyFile), { recursive: true });
      fs.writeFileSync(this.keyFile, `${text}\n`, { encoding: 'utf8', mode: 0o600 });
      this.blockedUntil = 0;
      return { ok: true, hasKey: true, file: this.keyFile };
    } catch (error) {
      return { ok: false, message: 'ذخیره‌ی کلید Gemini انجام نشد.' };
    }
  }

  clearKey() {
    try {
      fs.rmSync(this.keyFile, { force: true });
    } catch (error) {
      /* ignore */
    }
    return { ok: true, hasKey: false };
  }

  available() {
    return this.hasKey() && Date.now() >= this.blockedUntil;
  }

  status() {
    return {
      hasKey: this.hasKey(),
      available: this.available(),
      model: this.model,
      keyFile: this.keyFile,
      lastError: this.lastError,
    };
  }

  _markFailure(message) {
    this.lastError = String(message || '').slice(0, 300);
    this.blockedUntil = Date.now() + FAILURE_COOLDOWN_MS;
  }

  _url(model, stream) {
    const name = String(model || this.model);
    const method = stream ? 'streamGenerateContent' : 'generateContent';
    const query = stream ? '?alt=sse' : '';
    return `${this.baseUrl}/models/${encodeURIComponent(name)}:${method}${query}`;
  }

  _body({ parts, system }) {
    const body = { contents: [{ role: 'user', parts }] };
    if (system) body.systemInstruction = { parts: [{ text: String(system) }] };
    body.generationConfig = { temperature: 0.5, maxOutputTokens: 900 };
    return body;
  }

  async _request({ model, parts, system, signal, stream }) {
    const key = this.getKey();
    if (!key) throw Object.assign(new Error('no-key'), { code: 'no_key' });
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), 45000);
    try {
      const response = await this.fetchImpl(this._url(model, stream), {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify(this._body({ parts, system })),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!response.ok) {
        await response.text().catch(() => '');
        throw Object.assign(new Error(`gemini-http-${response.status}`), { code: 'http' });
      }
      return response;
    } catch (error) {
      clearTimeout(timer);
      throw error;
    } finally {
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }

  async ask({ text, system = '', model = '', signal = null }) {
    if (!this.available()) return null;
    try {
      const response = await this._request({
        model: model || this.model,
        parts: [{ text: String(text || '') }],
        system,
        signal,
        stream: false,
      });
      const data = await response.json();
      const parts = data?.candidates?.[0]?.content?.parts || [];
      const answer = parts.map((part) => String(part.text || '')).join('').trim();
      if (!answer) throw new Error('gemini-empty');
      return answer;
    } catch (error) {
      this._markFailure(error?.message);
      return null;
    }
  }

  async *stream({ text, system = '', model = '', signal = null }) {
    if (!this.available()) return;
    let response;
    try {
      response = await this._request({
        model: model || this.model,
        parts: [{ text: String(text || '') }],
        system,
        signal,
        stream: true,
      });
    } catch (error) {
      this._markFailure(error?.message);
      return;
    }

    const decoder = new TextDecoder();
    let buffer = '';
    let received = false;
    const iterator = response.body[Symbol.asyncIterator]();
    try {
      while (true) {
        const { value, done } = await iterator.next();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const payload = trimmed.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          let data;
          try {
            data = JSON.parse(payload);
          } catch (error) {
            continue;
          }
          const parts = data?.candidates?.[0]?.content?.parts || [];
          for (const part of parts) {
            const token = String(part.text || '');
            if (token) {
              received = true;
              yield token;
            }
          }
        }
      }
    } catch (error) {
      if (!received) this._markFailure(error?.message);
      return;
    }
    if (!received) this._markFailure('gemini-empty');
  }

  // Looks at a screen picture and answers in one or two Persian sentences.
  async lookAtScreen(imageBase64, prompt = '') {
    if (!this.available()) {
      return { ok: false, message: 'اتصال Gemini برقرار نیست؛ دیدن صفحه انجام نمی‌شود.' };
    }
    const instruction = [
      'این تصویر صفحه‌ی کامپیوتر کاربر است.',
      'در یک یا دو جمله‌ی کوتاه فارسی بگو چه چیزی روی صفحه است و اگر مشکل یا نکته‌ی مهمی دیدی بگو.',
      'کد، مسیر فایل یا دستور ننویس.',
      String(prompt || '').trim(),
    ]
      .filter(Boolean)
      .join('\n');
    // The image and the instruction travel together in one request.
    try {
      const response = await this._request({
        model: this.model,
        parts: [
          { text: instruction },
          { inlineData: { mimeType: 'image/png', data: String(imageBase64 || '') } },
        ],
        system: 'همیشه فقط فارسی جواب بده.',
        stream: false,
      });
      const data = await response.json();
      const parts = data?.candidates?.[0]?.content?.parts || [];
      const text = parts.map((part) => String(part.text || '')).join('').trim();
      if (text) return { ok: true, text };
      return { ok: false, message: 'Gemini جوابی برای تصویر نداد.' };
    } catch (error) {
      this._markFailure(error?.message);
      return { ok: false, message: 'دیدن صفحه با Gemini انجام نشد.' };
    }
  }
}

module.exports = { GeminiService, DEFAULT_MODEL, LITE_MODEL, DEFAULT_BASE_URL, normalizeBase };
