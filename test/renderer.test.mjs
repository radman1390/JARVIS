import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const rendererDir = path.join(testDir, '..', 'renderer');
const artifactDir = path.join(testDir, 'artifacts');
const fakeAudioFile = path.join(testDir, 'fixtures', 'fa-sample.wav');
fs.mkdirSync(artifactDir, { recursive: true });

// A short WAV used as a fake TTS chunk in the renderer.
function shortWavBase64(file, seconds) {
  const buffer = fs.readFileSync(file);
  const dataIndex = buffer.indexOf(Buffer.from('data'));
  const available = buffer.readUInt32LE(dataIndex + 4);
  const pcm = buffer.subarray(dataIndex + 8, dataIndex + 8 + Math.min(available, seconds * 16000 * 2));
  const header = Buffer.from(buffer.subarray(0, 44));
  header.writeUInt32LE(36 + pcm.length, 4);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]).toString('base64');
}

const previewWav = shortWavBase64(fakeAudioFile, 2);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
};

const server = http.createServer((request, response) => {
  const urlPath = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
  const filePath = path.normalize(path.join(rendererDir, urlPath === '/' ? 'index.html' : urlPath));
  if (!filePath.startsWith(rendererDir)) {
    response.writeHead(403).end();
    return;
  }
  fs.readFile(filePath, (error, data) => {
    if (error) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
    response.end(data);
  });
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const pageUrl = `http://127.0.0.1:${port}/index.html`;

const checks = [];
function pass(name, detail = '') {
  checks.push({ name, detail });
  console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
}

const browser = await chromium.launch({
  args: [
    '--no-sandbox',
    '--allow-file-access-from-files',
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    `--use-file-for-fake-audio-capture=${fakeAudioFile}`,
    '--autoplay-policy=no-user-gesture-required',
  ],
});

const context = await browser.newContext({
  viewport: { width: 460, height: 740 },
  deviceScaleFactor: 1,
  colorScheme: 'dark',
  permissions: ['microphone'],
});
const page = await context.newPage();

const errors = [];
page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
page.on('console', (message) => {
  if (message.type() === 'error') errors.push(`console: ${message.text()}`);
});

await page.addInitScript(({ previewWavBase64 }) => {
  window.__asked = null;
  window.__audio = null;
  window.__failNext = false;
  window.__configured = [];
  window.__speechListeners = [];
  window.__speechState = { status: 'ready', modelSize: 'small', message: '', hotkeys: true };
  window.__previewWav = previewWavBase64;
  window.__ttsWithAudio = false;
  window.__ttsSpeakCalls = [];
  window.__ttsStopCalls = 0;
  window.__ttsPreviewCalls = [];
  window.__ttsListeners = [];
  window.__brainListeners = [];
  window.__brainCalls = [];
  window.__brainStopCalls = 0;
  window.__brainCheckCalls = [];
  window.__brainSavedKeys = [];
  window.__brainHasKey = false;
  window.__brainError = false;
  window.__brainSlow = false;
  window.__brainCheckResult = {
    ok: true,
    mode: 'ollama',
    message: 'Ollama آماده است. مدل qwen2.5 نصب است.',
    guide: null,
  };
  window.__emitBrain = (event) => {
    window.__brainListeners.slice().forEach((callback) => callback(event));
  };
  window.__toolResponses = [];
  window.__toolLogEntries = [];
  window.__modeSets = [];
  window.__memoryEntries = [
    { id: 1, key: 'name', value: 'رادمن', category: 'profile', created_at: Date.now() - 86400000 },
    { id: 2, key: 'favorite_apps', value: 'VS Code', category: 'habits', created_at: Date.now() - 3600000 },
  ];
  window.__memoryDeleteCalls = [];
  window.__memoryClearCalls = 0;
  window.__conversationNewCalls = 0;
  window.__conversationLoadCalls = [];
  window.__getUserMediaCalls = 0;
  if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
    const realGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = (...args) => {
      window.__getUserMediaCalls += 1;
      return realGetUserMedia(...args);
    };
  }
  window.__toolConfirmListeners = [];
  window.__toolEventListeners = [];
  window.__emitToolConfirm = (request) => {
    window.__toolConfirmListeners.slice().forEach((callback) => callback(request));
  };
  window.__emitToolEvent = (event) => {
    window.__toolEventListeners.slice().forEach((callback) => callback(event));
  };
  window.__ttsVoices = {
    ok: true,
    voices: [
      { id: 'fa_IR-amir-medium', label: 'فارسی — amir (متوسط)', language: 'fa', languageLabel: 'فارسی' },
      { id: 'en_US-lessac-medium', label: 'English — lessac (medium)', language: 'en', languageLabel: 'English' },
    ],
    defaultVoice: 'fa_IR-amir-medium',
    missingPersian: null,
    voicesDir: 'C:/Users/Radman/AppData/Roaming/JARVIS/voices',
  };

  window.__emitTts = (event) => {
    window.__ttsListeners.slice().forEach((callback) => callback(event));
  };

  window.jarvis = {
    ask(text) {
      window.__asked = text;
      return new Promise((resolve) => {
        setTimeout(() => resolve({ text: `پاسخ آزمایشی برای: ${text}` }), 450);
      });
    },
    speech: {
      getState: async () => ({ ...window.__speechState }),
      configure: async (options) => {
        window.__configured.push({ ...options });
        window.__speechState = {
          ...window.__speechState,
          status: 'loading',
          modelSize: options?.modelSize || 'small',
        };
        const listeners = window.__speechListeners.slice();
        setTimeout(() => {
          window.__speechState = { ...window.__speechState, status: 'ready', message: '' };
          listeners.forEach((callback) => callback({ type: 'state', state: { ...window.__speechState } }));
        }, 180);
        return { ...window.__speechState };
      },
      retry: async () => ({ ...window.__speechState, status: 'ready', message: '' }),
      transcribe: async (payload) => {
        if (window.__failNext) {
          window.__failNext = false;
          return { ok: false, message: 'تبدیل صدا به متن انجام نشد. دوباره تلاش کن.' };
        }
        window.__audio = payload.audio;
        await new Promise((resolve) => setTimeout(resolve, 120));
        return { ok: true, text: 'سلام از میکروفون', language: 'fa' };
      },
      onEvent: (callback) => {
        window.__speechListeners.push(callback);
        return () => {
          const index = window.__speechListeners.indexOf(callback);
          if (index >= 0) window.__speechListeners.splice(index, 1);
        };
      },
    },
    tts: {
      voices: async () => ({ ...window.__ttsVoices }),
      preview: async (payload) => {
        window.__ttsPreviewCalls.push({ ...payload });
        return { ok: true, wav: window.__previewWav, sampleRate: 22050, voice: payload?.voice };
      },
      speak: async (payload) => {
        window.__ttsSpeakCalls.push({ ...payload });
        const id = `tts-${window.__ttsSpeakCalls.length}`;
        setTimeout(() => {
          window.__emitTts({ type: 'speech-start', id });
          if (window.__ttsWithAudio) {
            window.__emitTts({ type: 'audio', id, wav: window.__previewWav });
          }
          setTimeout(() => window.__emitTts({ type: 'speech-end', id }), 400);
        }, 60);
        return { ok: true, id };
      },
      stop: async () => {
        window.__ttsStopCalls += 1;
        return { ok: true };
      },
      onEvent: (callback) => {
        window.__ttsListeners.push(callback);
        return () => {
          const index = window.__ttsListeners.indexOf(callback);
          if (index >= 0) window.__ttsListeners.splice(index, 1);
        };
      },
    },
    brain: {
      ask: async (payload) => {
        window.__asked = payload.text;
        window.__brainCalls.push({ ...payload });
        const id = `brain-${window.__brainCalls.length}`;
        if (window.__brainError) {
          setTimeout(() => {
            window.__emitBrain({
              type: 'error',
              id,
              message: 'Ollama در دسترس نیست. مطمئن شو نصب و روشن است.',
              code: 'unreachable',
              guide: { commands: ['ollama serve', 'ollama pull qwen2.5'] },
            });
          }, 120);
        } else if (!window.__brainSlow) {
          setTimeout(() => {
            const first = `پاسخ آزمایشی برای: ${payload.text}.`;
            const second = 'این پاسخ جریانی است.';
            window.__emitBrain({ type: 'start', id });
            window.__emitBrain({ type: 'delta', id, text: first });
            window.__emitBrain({ type: 'sentence', id, text: first });
            setTimeout(() => {
              window.__emitBrain({ type: 'delta', id, text: ` ${second}` });
              window.__emitBrain({ type: 'sentence', id, text: second });
              setTimeout(() => {
                window.__emitBrain({ type: 'done', id, text: `${first} ${second}` });
              }, 80);
            }, 120);
          }, 300);
        }
        return { ok: true, id };
      },
      stop: async () => {
        window.__brainStopCalls += 1;
        window.__emitBrain({ type: 'stopped', id: 'brain-stop', text: '' });
        return { ok: true };
      },
      check: async (config) => {
        window.__brainCheckCalls.push({ ...config });
        return { ...window.__brainCheckResult };
      },
      keyStatus: async () => ({ hasKey: window.__brainHasKey }),
      saveKey: async (key) => {
        window.__brainSavedKeys.push(key);
        window.__brainHasKey = true;
        return { ok: true, hasKey: true };
      },
      clearKey: async () => {
        window.__brainHasKey = false;
        return { ok: true, hasKey: false };
      },
      onEvent: (callback) => {
        window.__brainListeners.push(callback);
        return () => {
          const index = window.__brainListeners.indexOf(callback);
          if (index >= 0) window.__brainListeners.splice(index, 1);
        };
      },
    },
    tools: {
      respond: async (payload) => {
        window.__toolResponses.push({ ...payload });
        return { ok: true };
      },
      log: async () => window.__toolLogEntries.map((entry) => ({ ...entry })),
      onConfirm: (callback) => {
        window.__toolConfirmListeners.push(callback);
        return () => {};
      },
      onEvent: (callback) => {
        window.__toolEventListeners.push(callback);
        return () => {};
      },
    },
    mode: {
      set: async (mode) => {
        window.__modeSets.push(mode);
        return { ok: true, mode };
      },
    },
    memory: {
      list: async () => window.__memoryEntries.map((entry) => ({ ...entry })),
      delete: async (id) => {
        window.__memoryDeleteCalls.push(id);
        window.__memoryEntries = window.__memoryEntries.filter((entry) => entry.id !== id);
        return { ok: true, memories: window.__memoryEntries.map((entry) => ({ ...entry })) };
      },
      clear: async () => {
        window.__memoryClearCalls += 1;
        window.__memoryEntries = [];
        return { ok: true, memories: [] };
      },
    },
    conversations: {
      current: async () => {
        if (localStorage.getItem('jarvis-test-history') === '1') {
          return {
            conversation: {
              id: 'conv-past',
              title: 'گفتگوی قبلی',
              messages: [
                { id: 1, role: 'user', content: 'پیام ذخیره‌شده من', created_at: Date.now() - 10000 },
                { id: 2, role: 'assistant', content: 'پاسخ ذخیره‌شده جارویس', created_at: Date.now() - 9000 },
              ],
            },
            conversations: [],
          };
        }
        return { conversation: null, conversations: [] };
      },
      list: async () => [
        {
          id: 'conv-past',
          title: 'گفتگوی قبلی',
          updated_at: Date.now() - 9000,
          message_count: 2,
          preview: 'پاسخ ذخیره‌شده جارویس',
        },
      ],
      new: async () => {
        window.__conversationNewCalls += 1;
        localStorage.removeItem('jarvis-test-history');
        return {
          ok: true,
          conversation: { id: 'conv-new', title: 'گفتگوی تازه', messages: [] },
        };
      },
      load: async (id) => {
        window.__conversationLoadCalls.push(id);
        return {
          ok: true,
          conversation: {
            id,
            title: 'گفتگوی قبلی',
            messages: [
              { id: 1, role: 'user', content: 'پیام ذخیره‌شده من', created_at: Date.now() - 10000 },
              { id: 2, role: 'assistant', content: 'پاسخ ذخیره‌شده جارویس', created_at: Date.now() - 9000 },
            ],
          },
        };
      },
    },
    openExternal: async () => true,
  };

  window.__emitSpeech = (event) => {
    window.__speechListeners.slice().forEach((callback) => callback(event));
  };
}, { previewWavBase64: previewWav });

await page.goto(pageUrl);
await page.waitForFunction(() => document.body.dataset.ready === 'true');

// 1. RTL document, Persian language, local Persian font.
const doc = await page.evaluate(async () => {
  await document.fonts.ready;
  return {
    dir: document.documentElement.dir,
    lang: document.documentElement.lang,
    direction: getComputedStyle(document.body).direction,
    fontFamily: getComputedStyle(document.body).fontFamily,
    fontLoaded: document.fonts.check('16px Vazirmatn'),
  };
});
assert.equal(doc.dir, 'rtl');
assert.equal(doc.lang, 'fa');
assert.equal(doc.direction, 'rtl');
assert.match(doc.fontFamily, /Vazirmatn/);
assert.equal(doc.fontLoaded, true, 'Vazirmatn must load from renderer/fonts');
pass('RTL layout and Vazirmatn font', 'dir=rtl, font loaded');

// 2. Window shell: rounded glass, header, theme button, composer.
const shell = await page.evaluate(() => {
  const app = document.querySelector('.app');
  const style = getComputedStyle(app);
  const rect = app.getBoundingClientRect();
  return {
    radius: style.borderRadius,
    backdrop: style.backdropFilter || style.webkitBackdropFilter,
    hasToggle: Boolean(document.querySelector('#themeToggle')),
    hasInput: Boolean(document.querySelector('#input')),
    hasSend: Boolean(document.querySelector('#send')),
    hasSettings: Boolean(document.querySelector('#settingsBtn')),
    fillsWindow: Math.abs(rect.width - window.innerWidth) <= 2 && Math.abs(rect.height - window.innerHeight) <= 2,
    overflowX: document.documentElement.scrollWidth - window.innerWidth,
  };
});
assert.equal(shell.radius, '22px');
assert.match(shell.backdrop, /blur/);
assert.equal(shell.hasToggle, true);
assert.equal(shell.hasInput, true);
assert.equal(shell.hasSend, true);
assert.equal(shell.hasSettings, true);
assert.equal(shell.fillsWindow, true);
assert.ok(shell.overflowX <= 1, `page must not scroll horizontally (${shell.overflowX}px)`);
pass('Frameless glass shell', `radius ${shell.radius}, ${shell.backdrop}`);

// 3. Canvas orb is drawn and animates.
const snapshot = () =>
  page.evaluate(() => {
    const canvas = document.querySelector('#orb');
    const ctx = canvas.getContext('2d');
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let hash = 2166136261;
    let lit = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] > 8) lit += 1;
      hash ^= data[i] + data[i + 1] * 3 + data[i + 3] * 7;
      hash = Math.imul(hash, 16777619);
    }
    return { width: canvas.width, height: canvas.height, hash: hash >>> 0, lit };
  });

const first = await snapshot();
await page.waitForTimeout(400);
const second = await snapshot();
assert.ok(first.width > 200 && first.height > 200, 'orb canvas must have a real size');
assert.ok(first.lit > 2000, 'orb must paint visible pixels');
assert.notEqual(first.hash, second.hash, 'orb animation must change pixels over time');
pass('Animated canvas orb', `${first.width}x${first.height}, ${first.lit} lit pixels, changed over 400ms`);

await page.screenshot({ path: path.join(artifactDir, 'dark.png') });

// 4. Typing a message shows it, then the app reply.
await page.fill('#input', 'سلام جارویس');
await page.press('#input', 'Enter');
await page.waitForSelector('.msg.user');
assert.equal(await page.locator('.msg.user').innerText(), 'سلام جارویس');
assert.equal(await page.locator('.msg.typing').count(), 1, 'typing indicator must appear');
assert.equal(await page.locator('#empty').isHidden(), true);
assert.equal(await page.evaluate(() => window.__asked), 'سلام جارویس');

await page.waitForFunction(() => {
  const reply = document.querySelector('.msg.assistant:not(.typing)');
  return reply && reply.textContent.includes('این پاسخ جریانی است.');
});
assert.equal(
  await page.locator('.msg.assistant').innerText(),
  'پاسخ آزمایشی برای: سلام جارویس. این پاسخ جریانی است.',
);
assert.equal(await page.locator('.msg.typing').count(), 0);
await page.waitForFunction(() => document.querySelector('#stateLabel').textContent.trim() === 'آماده');
const bubbleAnimation = await page.evaluate(() => getComputedStyle(document.querySelector('.msg.assistant')).animationName);
assert.notEqual(bubbleAnimation, 'none', 'messages must use the entry animation');

await page.waitForFunction(() => {
  const chat = document.querySelector('#chat');
  return Math.abs(chat.scrollHeight - chat.clientHeight - chat.scrollTop) < 1;
});
const layout = await page.evaluate(() => {
  const chat = document.querySelector('#chat');
  const last = document.querySelector('.msg.assistant:not(.typing)');
  return {
    gap: document.querySelector('#composer').getBoundingClientRect().top - last.getBoundingClientRect().bottom,
    scrolls: chat.scrollHeight <= chat.clientHeight + 1,
  };
});
assert.ok(layout.gap >= 6, `last reply must not touch the composer (gap ${layout.gap}px)`);
assert.equal(layout.scrolls, true, 'two short messages must fit in the chat area');
pass('Chat round trip via IPC mock', 'user message → typing → assistant reply, no clipping');

await page.screenshot({ path: path.join(artifactDir, 'dark-chat.png') });

// 5. Speech state, settings and model selection.
await page.waitForFunction(() => document.querySelector('#speechStatus').dataset.state === 'ready');
assert.equal((await page.locator('#stateLabel').innerText()).trim(), 'آماده');
const initialConfig = await page.evaluate(() => window.__configured[0]);
assert.equal(initialConfig?.modelSize, 'small', 'default model must be small (speed)');

await page.click('#settingsBtn');
await page.waitForSelector('#settings:not([hidden])');
assert.equal(await page.getAttribute('#modelGroup [data-model="small"]', 'aria-checked'), 'true');
assert.equal(await page.getAttribute('#modelGroup [data-model="medium"]', 'aria-checked'), 'false');

const micOptions = await page.$$eval('#micSelect option', (options) =>
  options.map((option) => ({ value: option.value, label: option.textContent })),
);
assert.ok(micOptions.length >= 2, `microphone list must include the fake device (${micOptions.length} options)`);
assert.ok(micOptions[1].label.length > 0, 'microphone names must be visible');
await page.selectOption('#micSelect', micOptions[1].value);
assert.equal(
  await page.evaluate(() => JSON.parse(localStorage.getItem('jarvis-settings-v3') || '{}').micId),
  micOptions[1].value,
);
pass('Microphone list and selection', `${micOptions.length - 1} input device(s)`);

await page.click('#modelGroup [data-model="medium"]');
await page.waitForFunction(() => document.querySelector('#modelGroup [data-model="medium"]').getAttribute('aria-checked') === 'true');
assert.equal(
  await page.evaluate(() => JSON.parse(localStorage.getItem('jarvis-settings-v3') || '{}').modelSize),
  'medium',
);
const configuredModels = await page.evaluate(() => window.__configured.map((item) => item.modelSize));
assert.ok(configuredModels.includes('medium'), 'model change must reach the speech core');
await page.waitForFunction(() => document.querySelector('#speechStatus').dataset.state === 'ready');
pass('Model size setting reaches the core', `configured: ${configuredModels.join(', ')}`);

// Voice list, speech rate and mute switch.
await page.waitForFunction(() => document.querySelectorAll('#voiceSelect option').length >= 2);
assert.equal(await page.inputValue('#voiceSelect'), 'fa_IR-amir-medium', 'Persian voice must be selected by default');
const voiceLabels = await page.$$eval('#voiceSelect option', (options) => options.map((option) => option.textContent));
assert.ok(voiceLabels.some((label) => label.includes('فارسی')), 'Persian voice must be listed');
assert.ok(voiceLabels.some((label) => label.includes('English')), 'English voice must be listed');
assert.equal(await page.getAttribute('#rateGroup [data-rate="1"]', 'aria-checked'), 'true');
await page.click('#rateGroup [data-rate="1.15"]');
assert.equal(
  await page.evaluate(() => JSON.parse(localStorage.getItem('jarvis-settings-v3') || '{}').rate),
  1.15,
);
await page.click('#rateGroup [data-rate="1"]');
assert.equal(await page.getAttribute('#muteToggle', 'aria-checked'), 'true');
await page.click('#muteToggle');
assert.equal(await page.getAttribute('#muteToggle', 'aria-checked'), 'false');
assert.equal(
  await page.evaluate(() => JSON.parse(localStorage.getItem('jarvis-settings-v3') || '{}').muted),
  true,
);
await page.click('#muteToggle');
pass('Voice list, rate and mute settings', voiceLabels.join(' / '));

// Brain settings: local Ollama is the default, the cloud mode is opt-in.
assert.equal(await page.getAttribute('#brainModeGroup [data-brain="ollama"]', 'aria-checked'), 'true');
assert.equal(await page.locator('#openaiFields').isHidden(), true);
assert.equal(await page.locator('#ollamaFields').isVisible(), true);

await page.click('#brainCheck');
await page.waitForFunction(() => document.querySelector('#brainStatus').dataset.state === 'ready');
assert.match(await page.locator('#brainMessage').innerText(), /Ollama آماده/);
assert.equal(await page.locator('#ollamaGuide').isHidden(), true);

await page.evaluate(() => {
  window.__brainCheckResult = {
    ok: false,
    mode: 'ollama',
    reachable: false,
    message: 'Ollama در دسترس نیست. مطمئن شو نصب و روشن است.',
    guide: { commands: ['ollama serve', 'ollama pull qwen2.5'] },
  };
});
await page.click('#brainCheck');
await page.waitForFunction(() => document.querySelector('#brainStatus').dataset.state === 'error');
await page.waitForSelector('#ollamaGuide:not([hidden])');
const brainCommands = await page.$$eval('#ollamaCommands code', (codes) => codes.map((code) => code.textContent));
assert.deepEqual(brainCommands, ['ollama serve', 'ollama pull qwen2.5']);

await page.evaluate(() => {
  window.__brainCheckResult = {
    ok: true,
    mode: 'ollama',
    message: 'Ollama آماده است. مدل qwen2.5 نصب است.',
    guide: null,
  };
});
await page.click('#brainCheck');
await page.waitForFunction(() => document.querySelector('#brainStatus').dataset.state === 'ready');
assert.equal(await page.locator('#ollamaGuide').isHidden(), true);

// The cloud mode is only used after the user selects it.
await page.click('#brainModeGroup [data-brain="openai"]');
assert.equal(await page.locator('#openaiFields').isVisible(), true);
assert.equal(await page.locator('#ollamaFields').isHidden(), true);
assert.equal(
  await page.evaluate(() => JSON.parse(localStorage.getItem('jarvis-settings-v3') || '{}').brainMode),
  'openai',
);
const secret = 'sk-renderer-test-key';
await page.fill('#openaiKey', secret);
await page.click('#brainKeySave');
await page.waitForFunction(() => document.querySelector('#keyHint').textContent.includes('ذخیره شده'));
assert.deepEqual(await page.evaluate(() => window.__brainSavedKeys), [secret]);
assert.equal(await page.inputValue('#openaiKey'), '', 'the key field must clear after saving');
assert.equal(
  await page.evaluate(() => JSON.stringify(localStorage).includes('sk-renderer-test-key')),
  false,
  'the API key must not be stored in renderer storage',
);
await page.click('#brainModeGroup [data-brain="ollama"]');
assert.equal(await page.locator('#openaiFields').isHidden(), true);
pass('Brain settings: local default, cloud opt-in, key stored outside the page');

await page.locator('#brainModeGroup').scrollIntoViewIfNeeded();
await page.screenshot({ path: path.join(artifactDir, 'brain-settings.png') });

// Tool log viewer shows approved and rejected calls.
await page.evaluate(() => {
  window.__toolLogEntries = [
    {
      time: new Date().toISOString(),
      tool: 'get_system_info',
      approved: false,
      ok: true,
      rejected: false,
      result: 'زمان: ۱۲:۰۰',
    },
    {
      time: new Date().toISOString(),
      tool: 'write_file',
      approved: true,
      ok: false,
      rejected: true,
      result: 'کاربر با انجام این کار موافقت نکرد.',
    },
  ];
});
await page.click('#toolLogOpen');
await page.waitForSelector('#toolLogOverlay:not([hidden])');
assert.equal(await page.locator('.tool-log-entry').count(), 2);
assert.match(await page.locator('#toolLogList').innerText(), /اطلاعات سیستم/);
assert.match(await page.locator('#toolLogList').innerText(), /رد شد/);
await page.screenshot({ path: path.join(artifactDir, 'tool-log.png') });
await page.click('#toolLogClose');
await page.waitForFunction(() => document.querySelector('#toolLogOverlay').hidden);
pass('Tool log viewer');

// Sensitive tools wait for the user. The model cannot press these buttons.
await page.evaluate(() => {
  window.__emitToolConfirm({
    id: 'confirm-1',
    tool: 'write_file',
    title: 'نوشتن فایل متنی',
    summary: 'نوشتن فایل:\nC:\\Users\\Radman\\note.txt\nاگر فایل از قبل باشد، محتوایش عوض می‌شود.',
  });
});
await page.waitForSelector('#toolConfirmOverlay:not([hidden])');
assert.match(await page.locator('#toolConfirmSummary').innerText(), /note\.txt/);
assert.match(await page.locator('#toolConfirmSummary').innerText(), /عوض می‌شود/);
await page.screenshot({ path: path.join(artifactDir, 'tool-confirm.png') });
await page.click('#toolApprove');
await page.waitForFunction(() => window.__toolResponses.length === 1);
assert.deepEqual(await page.evaluate(() => window.__toolResponses[0]), { id: 'confirm-1', approved: true });
assert.equal(await page.locator('#toolConfirmOverlay').isHidden(), true);

await page.evaluate(() => {
  window.__emitToolConfirm({
    id: 'confirm-2',
    tool: 'run_powershell',
    title: 'اجرای دستور PowerShell',
    summary: 'اجرای دستور PowerShell:\nGet-Date',
  });
});
await page.waitForSelector('#toolConfirmOverlay:not([hidden])');
await page.keyboard.press('Escape');
await page.waitForFunction(() => window.__toolResponses.length === 2);
assert.equal((await page.evaluate(() => window.__toolResponses[1])).approved, false);

await page.evaluate(() => {
  window.__emitToolConfirm({
    id: 'confirm-3',
    tool: 'delete_path',
    title: 'حذف فایل یا پوشه',
    summary: 'حذف دائمی:\nC:\\temp\\old.txt',
  });
});
await page.waitForSelector('#toolConfirmOverlay:not([hidden])');
await page.keyboard.press('Enter');
await page.waitForFunction(() => window.__toolResponses.length === 3);
assert.equal((await page.evaluate(() => window.__toolResponses[2])).approved, true);
pass('Tool confirmation with buttons and keys');

await page.evaluate(() => {
  document.querySelector('#settings').scrollTop = 0;
});

// Preview plays a short sample and can be stopped.
await page.screenshot({ path: path.join(artifactDir, 'settings.png') });
const stopsBeforePreview = await page.evaluate(() => window.__ttsStopCalls);
await page.click('#voicePreview');
await page.waitForFunction(() => window.__ttsPreviewCalls.length === 1);
await page.waitForFunction(() => !document.querySelector('#speakStop').hidden);
// Escape cuts the playing sample without closing the settings panel.
await page.keyboard.press('Escape');
assert.ok((await page.evaluate(() => window.__ttsStopCalls)) > stopsBeforePreview);
assert.equal(await page.locator('#settings').isVisible(), true);
await page.click('#settingsClose');
await page.waitForFunction(() => document.querySelector('#settings').hidden);
await page.waitForFunction(() => document.querySelector('#orb').dataset.mode === 'idle');
pass('Voice preview and Escape stop');

// 6. Hold the mic button: real mic level, live orb feedback and transcript into the input.
await page.locator('#micBtn').hover();
await page.mouse.down();
await page.waitForFunction(() => document.body.classList.contains('is-listening'));
assert.equal(await page.getAttribute('#micBtn', 'aria-pressed'), 'true');

let maxLevel = 0;
for (let i = 0; i < 14; i += 1) {
  await page.waitForTimeout(100);
  const level = Number(await page.getAttribute('#orb', 'data-level')) || 0;
  maxLevel = Math.max(maxLevel, level);
}
assert.ok(maxLevel > 0.02, `orb must get a real microphone level (max ${maxLevel})`);
await page.screenshot({ path: path.join(artifactDir, 'listening.png') });

await page.mouse.up();
await page.waitForFunction(() => document.querySelector('#input').value.length > 0);
assert.equal(await page.inputValue('#input'), 'سلام از میکروفون');
assert.equal(await page.evaluate(() => document.activeElement?.id), 'input');
const audioLength = await page.evaluate(() => (window.__audio || '').length);
assert.ok(audioLength > 10000, `captured audio must be sent to the core (${audioLength} base64 chars)`);
assert.equal(await page.locator('.msg.user').count(), 1, 'transcript must wait in the input, not be sent automatically');
pass('Push-to-talk recording', `level ${maxLevel.toFixed(2)}, ${audioLength} base64 chars`);

// The user can edit the heard text before sending it.
await page.fill('#input', 'سلام از میکروفون، اصلاح شد');
await page.press('#input', 'Enter');
await page.waitForFunction(() => document.querySelectorAll('.msg.user').length === 2);
assert.equal(await page.locator('.msg.user').last().innerText(), 'سلام از میکروفون، اصلاح شد');
assert.equal(await page.evaluate(() => window.__asked), 'سلام از میکروفون، اصلاح شد');
await page.waitForFunction(() => document.querySelectorAll('.msg.assistant:not(.typing)').length >= 2);
pass('Transcript is editable before sending');

// 7. A transcription error shows a clear message and the app keeps working.
await page.evaluate(() => {
  window.__failNext = true;
});
await page.locator('#micBtn').hover();
await page.mouse.down();
await page.waitForFunction(() => document.body.classList.contains('is-listening'));
await page.waitForTimeout(1200);
await page.mouse.up();
await page.waitForSelector('#notice:not([hidden])');
assert.match(await page.locator('#noticeText').innerText(), /تبدیل صدا به متن/);
assert.equal(await page.evaluate(() => document.body.classList.contains('is-listening')), false);
assert.equal((await page.locator('#stateLabel').innerText()).trim(), 'آماده');
assert.equal(await page.locator('.msg.user').count(), 2, 'a failed transcription must not send a message');
pass('Clear error message for failed transcription');
await page.click('#noticeClose');

// 8. Model error state is visible and does not close the app.
await page.evaluate(() => {
  window.__emitSpeech({
    type: 'state',
    state: {
      status: 'error',
      modelSize: 'small',
      message: 'مدل صوتی روی این کامپیوتر نیست. برای بار اول به اینترنت وصل شو.',
      hotkeys: true,
    },
  });
});
await page.waitForSelector('#notice:not([hidden])');
assert.equal((await page.locator('#stateLabel').innerText()).trim(), 'خطای صدا');
assert.match(await page.locator('#noticeText').innerText(), /مدل صوتی/);
await page.click('#settingsBtn');
assert.equal(await page.getAttribute('#speechStatus', 'data-state'), 'error');
assert.equal(await page.locator('#speechRetry').isVisible(), true);
await page.screenshot({ path: path.join(artifactDir, 'speech-error.png') });
await page.click('#settingsClose');

await page.evaluate(() => {
  window.__emitSpeech({
    type: 'state',
    state: { status: 'ready', modelSize: 'small', message: '', hotkeys: true },
  });
});
await page.waitForFunction(() => document.querySelector('#notice').hidden);
assert.equal((await page.locator('#stateLabel').innerText()).trim(), 'آماده');
pass('Model error is shown without stopping the app');

// 9. Assistant speech: streaming audio, gold orb and stop control.
const averageColor = () =>
  page.evaluate(() => {
    const canvas = document.querySelector('#orb');
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let r = 0;
    let g = 0;
    let b = 0;
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] > 40) {
        r += data[i];
        g += data[i + 1];
        b += data[i + 2];
        count += 1;
      }
    }
    return { r: r / count, g: g / count, b: b / count, count };
  });

const idleColor = await averageColor();
assert.ok(idleColor.b > idleColor.r, 'idle orb must stay cyan');

await page.evaluate(() => {
  window.__ttsWithAudio = true;
});
const speaksBefore = await page.evaluate(() => window.__ttsSpeakCalls.length);
const stopsBefore = await page.evaluate(() => window.__ttsStopCalls);
await page.fill('#input', 'یک جمله دیگر بگو');
await page.press('#input', 'Enter');
await page.waitForFunction((count) => window.__ttsSpeakCalls.length > count, speaksBefore);
await page.waitForFunction(() => document.body.classList.contains('is-speaking'));
assert.equal(await page.getAttribute('#orb', 'data-mode'), 'speaking');
assert.equal(await page.locator('#speakStop').isVisible(), true);
assert.equal((await page.locator('#stateLabel').innerText()).trim(), 'در حال صحبت');

const lastSpeak = await page.evaluate(() => window.__ttsSpeakCalls.at(-1));
assert.equal(lastSpeak.voice, 'fa_IR-amir-medium');
assert.equal(lastSpeak.rate, 1);
assert.ok(lastSpeak.text.length > 0);

await page.waitForTimeout(350);
const speakingColor = await averageColor();
assert.ok(speakingColor.r > speakingColor.b, 'speaking orb must turn warm gold');
await page.screenshot({ path: path.join(artifactDir, 'speaking.png') });

await page.click('#speakStop');
assert.ok((await page.evaluate(() => window.__ttsStopCalls)) > stopsBefore);
await page.waitForFunction(() => document.querySelector('#orb').dataset.mode === 'idle');
await page.waitForFunction(() => document.querySelector('#stateLabel').textContent.trim() === 'آماده');
pass('Streaming speech, gold orb and stop', `idle rgb ${idleColor.r.toFixed(0)},${idleColor.g.toFixed(0)},${idleColor.b.toFixed(0)} → speaking rgb ${speakingColor.r.toFixed(0)},${speakingColor.g.toFixed(0)},${speakingColor.b.toFixed(0)}`);

// Timer/reminder shows a notice and plays an alert.
await page.evaluate(() => {
  window.__emitToolEvent({ type: 'timer', message: 'آب بخور' });
});
await page.waitForSelector('#notice:not([hidden])');
assert.match(await page.locator('#noticeText').innerText(), /آب بخور/);
await page.waitForTimeout(150);
await page.screenshot({ path: path.join(artifactDir, 'tool-timer.png') });
await page.click('#noticeClose');
pass('Timer reminder notice and alert');

// 10. Muting stops speech and keeps text only.
await page.click('#settingsBtn');
await page.waitForSelector('#settings:not([hidden])');
await page.click('#muteToggle');
await page.click('#settingsClose');
const speaksWhileMuted = await page.evaluate(() => window.__ttsSpeakCalls.length);
await page.fill('#input', 'در حالت بی‌صدا');
await page.press('#input', 'Enter');
await page.waitForFunction(
  () =>
    document.querySelectorAll('.msg.user').length >= 3 &&
    document.querySelectorAll('.msg.assistant:not(.typing)').length >= 3,
);
assert.equal(await page.evaluate(() => window.__ttsSpeakCalls.length), speaksWhileMuted, 'muted mode must not speak');
await page.click('#settingsBtn');
await page.waitForSelector('#settings:not([hidden])');
await page.click('#muteToggle');
await page.click('#settingsClose');
pass('Mute keeps text only');

// 10b. A dead brain shows a clear message and the app stays usable.
await page.evaluate(() => {
  window.__brainError = true;
});
const usersBeforeError = await page.locator('.msg.user').count();
await page.fill('#input', 'تست خطای مغز');
await page.press('#input', 'Enter');
await page.waitForFunction((count) => document.querySelectorAll('.msg.user').length > count, usersBeforeError);
await page.waitForSelector('#notice:not([hidden])');
assert.match(await page.locator('#noticeText').innerText(), /Ollama/);
assert.equal((await page.locator('#stateLabel').innerText()).trim(), 'آماده');
assert.equal(await page.locator('#cancelAnswer').isHidden(), true);
await page.waitForTimeout(300);
await page.screenshot({ path: path.join(artifactDir, 'brain-error.png') });
await page.evaluate(() => {
  window.__brainError = false;
});
await page.click('#noticeClose');
pass('Brain unavailable shows a message and the app stays open');

// 10c. A slow answer can be cancelled.
await page.evaluate(() => {
  window.__brainSlow = true;
});
const brainStopsBefore = await page.evaluate(() => window.__brainStopCalls);
await page.fill('#input', 'پاسخ کند');
await page.press('#input', 'Enter');
await page.waitForSelector('#cancelAnswer:not([hidden])');
await page.click('#cancelAnswer');
await page.waitForFunction(() => document.querySelector('#cancelAnswer').hidden);
assert.ok((await page.evaluate(() => window.__brainStopCalls)) > brainStopsBefore);
assert.equal((await page.locator('#stateLabel').innerText()).trim(), 'آماده');
assert.equal(await page.locator('.msg.typing').count(), 0);
await page.evaluate(() => {
  window.__brainSlow = false;
});
pass('Slow answer can be cancelled');

// 11. Missing Persian voice shows the download guide.
await page.evaluate(() => {
  window.__ttsVoices = {
    ok: true,
    voices: [
      { id: 'en_US-lessac-medium', label: 'English — lessac (medium)', language: 'en', languageLabel: 'English' },
    ],
    defaultVoice: 'en_US-lessac-medium',
    missingPersian: {
      voice: 'fa_IR-amir-medium',
      files: ['fa_IR-amir-medium.onnx', 'fa_IR-amir-medium.onnx.json'],
      dir: 'C:/Users/Radman/AppData/Roaming/JARVIS/voices',
      downloadPage: 'https://huggingface.co/rhasspy/piper-voices/tree/main/fa/fa_IR',
    },
    voicesDir: 'C:/Users/Radman/AppData/Roaming/JARVIS/voices',
  };
});
await page.click('#settingsBtn');
await page.waitForSelector('#voiceGuide:not([hidden])');
const guideFiles = await page.$$eval('#voiceGuide .guide-files code', (codes) => codes.map((code) => code.textContent));
assert.deepEqual(guideFiles, ['fa_IR-amir-medium.onnx', 'fa_IR-amir-medium.onnx.json']);
assert.match(await page.locator('#voiceDir').innerText(), /JARVIS/);
assert.equal((await page.locator('#stateLabel').innerText()).trim(), 'آماده', 'app must stay usable');
await page.screenshot({ path: path.join(artifactDir, 'voice-missing.png') });
await page.click('#settingsClose');
pass('Missing Persian voice guide');

// 12. Theme toggle and persistence.
await page.click('#themeToggle');
assert.equal(await page.getAttribute('html', 'data-theme'), 'light');
assert.equal(await page.evaluate(() => localStorage.getItem('jarvis-theme')), 'light');
assert.equal(await page.getAttribute('#themeToggle', 'aria-pressed'), 'true');
const orbLight = await snapshot();
assert.ok(orbLight.lit > 2000, 'orb must repaint in light mode');
pass('Light/dark toggle', 'light theme applied and stored');

await page.screenshot({ path: path.join(artifactDir, 'light-chat.png') });

await page.reload();
await page.waitForFunction(() => document.body.dataset.ready === 'true');
assert.equal(await page.getAttribute('html', 'data-theme'), 'light', 'theme must persist after reload');
await page.click('#themeToggle');
assert.equal(await page.getAttribute('html', 'data-theme'), 'dark');
pass('Theme persists after reload');

// 13. Modes: indicator, menu, and meeting mic/voice behavior.
assert.equal((await page.locator('#modeLabel').innerText()).trim(), 'خانه');
assert.equal(await page.getAttribute('body', 'data-mode'), 'home');
assert.equal(await page.getAttribute('#modeBadge', 'data-mode'), 'home');
await page.click('#modeBadge');
await page.waitForSelector('#modeMenu:not([hidden])');
await page.screenshot({ path: path.join(artifactDir, 'mode-menu.png') });
await page.click('#modeMenu [data-mode="work"]');
await page.waitForFunction(() => document.body.dataset.mode === 'work');
assert.equal((await page.locator('#modeLabel').innerText()).trim(), 'کار');
assert.equal(await page.evaluate(() => localStorage.getItem('jarvis-mode-v1')), 'work');

await page.click('#modeBadge');
await page.click('#modeMenu [data-mode="meeting"]');
await page.waitForFunction(() => document.body.dataset.mode === 'meeting');
assert.equal((await page.locator('#modeLabel').innerText()).trim(), 'جلسه');
assert.equal(await page.isDisabled('#micBtn'), true);
assert.equal(await page.getAttribute('#muteToggle', 'aria-checked'), 'false');
const mediaCallsBefore = await page.evaluate(() => window.__getUserMediaCalls);
await page.evaluate(() => window.__emitSpeech({ type: 'ptt-start' }));
await page.waitForTimeout(200);
assert.equal(await page.evaluate(() => window.__getUserMediaCalls), mediaCallsBefore);
assert.equal(await page.evaluate(() => document.body.classList.contains('is-listening')), false);
assert.match(await page.locator('#noticeText').innerText(), /میکروفون/);
await page.click('#noticeClose');

const speaksBeforeMeeting = await page.evaluate(() => window.__ttsSpeakCalls.length);
const usersBeforeMeeting = await page.locator('.msg.user').count();
const answersBeforeMeeting = await page.locator('.msg.assistant:not(.typing)').count();
await page.fill('#input', 'در جلسه فقط متن');
await page.press('#input', 'Enter');
await page.waitForFunction((count) => document.querySelectorAll('.msg.user').length > count, usersBeforeMeeting);
await page.waitForFunction((count) => document.querySelectorAll('.msg.assistant:not(.typing)').length > count, answersBeforeMeeting);
assert.equal(await page.evaluate(() => window.__ttsSpeakCalls.length), speaksBeforeMeeting);
assert.ok((await page.locator('.msg.assistant:not(.typing)').last().innerText()).length > 0);
const meetingAsk = await page.evaluate(() => window.__brainCalls.at(-1));
assert.equal(meetingAsk.appMode, 'meeting');
await page.screenshot({ path: path.join(artifactDir, 'mode-meeting.png') });

await page.click('#modeBadge');
await page.click('#modeMenu [data-mode="home"]');
await page.waitForFunction(() => document.body.dataset.mode === 'home');
assert.equal(await page.isDisabled('#micBtn'), false);
assert.equal(await page.getAttribute('#muteToggle', 'aria-checked'), 'true');
pass('Modes and meeting microphone lock', 'home → work → meeting without microphone access');

// 14. Memory page lists learned items and can delete one or all.
await page.click('#settingsBtn');
await page.waitForSelector('#settings:not([hidden])');
await page.click('#memoryOpen');
await page.waitForSelector('#memoryOverlay:not([hidden])');
assert.equal(await page.locator('#memoryList .tool-log-entry').count(), 2);
assert.match(await page.locator('#memoryList').innerText(), /رادمن/);
assert.match(await page.locator('#memoryList').innerText(), /VS Code/);
await page.locator('#memoryList .memory-delete').first().click();
await page.waitForFunction(() => document.querySelectorAll('#memoryList .tool-log-entry').length === 1);
assert.deepEqual(await page.evaluate(() => window.__memoryDeleteCalls), [1]);
await page.screenshot({ path: path.join(artifactDir, 'memory.png') });
page.once('dialog', (dialog) => dialog.accept());
await page.click('#memoryClear');
await page.waitForFunction(() => document.querySelectorAll('#memoryList .tool-log-entry').length === 0);
assert.equal(await page.evaluate(() => window.__memoryClearCalls), 1);
assert.match(await page.locator('#memoryList').innerText(), /هنوز چیزی یاد نگرفته/);
await page.click('#memoryClose');
pass('Memory page and deletion', 'one item deleted, then all cleared');

// 15. Previous conversations can be opened, and a new chat starts empty.
await page.click('#conversationsOpen');
await page.waitForSelector('#historyOverlay:not([hidden])');
assert.equal(await page.locator('#historyList .conversation-entry').count(), 1);
await page.screenshot({ path: path.join(artifactDir, 'history.png') });
await page.locator('#historyList .conversation-entry button').click();
await page.waitForFunction(() => document.querySelectorAll('.msg').length >= 2);
assert.equal(await page.locator('.msg.user').last().innerText(), 'پیام ذخیره‌شده من');
assert.deepEqual(await page.evaluate(() => window.__conversationLoadCalls), ['conv-past']);
await page.click('#newChatBtn');
await page.waitForFunction(() => window.__conversationNewCalls === 1);
await page.waitForFunction(() => document.querySelectorAll('.msg').length === 0);
assert.equal(await page.locator('#empty').isVisible(), true);
pass('Conversation history and new chat', 'old chat opened, new chat cleared the view');

// 16. A stored conversation comes back after a reload (restart path).
await page.evaluate(() => localStorage.setItem('jarvis-test-history', '1'));
await page.reload();
await page.waitForFunction(() => document.body.dataset.ready === 'true');
await page.waitForFunction(() => document.querySelectorAll('.msg').length >= 2);
assert.equal(await page.locator('.msg.user').first().innerText(), 'پیام ذخیره‌شده من');
assert.equal(await page.locator('.msg.assistant').first().innerText(), 'پاسخ ذخیره‌شده جارویس');
assert.equal(await page.getAttribute('body', 'data-mode'), 'home');
assert.equal((await page.locator('#modeLabel').innerText()).trim(), 'خانه');
pass('Stored conversation restored after reload', 'two persisted messages rendered');

// 10. No runtime errors.
assert.deepEqual(errors, [], `renderer errors: ${errors.join(' | ')}`);
pass('No renderer errors');

await browser.close();
server.close();

console.log(`\n${checks.length} renderer checks passed. Screenshots in test/artifacts/`);
