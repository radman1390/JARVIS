'use strict';

const path = require('node:path');
const fs = require('node:fs');
// IPv6 در این شبکه به سرویس‌های ابری نمی‌رسد؛ پیش از هر درخواست، IPv4 اول باشد.
require('node:dns').setDefaultResultOrder('ipv4first');
const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  ipcMain,
  nativeImage,
  shell,
  safeStorage,
  clipboard,
  desktopCapturer,
  session,
} = require('electron');
const {
  buildWindowOptions,
  closeAction,
  buildTrayTemplate,
  normalizeQuestion,
  tempReply,
  delay,
} = require('./app-logic');
const { SpeechCore, MESSAGES } = require('./speech');
const { BrainService } = require('./brain');
const { createRoutedBrain } = require('./brain-adapter');
const { ToolRegistry } = require('./tools');
const { MemoryStore } = require('./memory');
const { startHotkeys } = require('./hotkeys');
const { GeminiService } = require('./gemini');
const { matchQuickCommand } = require('./quick-commands');

const APP_ID = 'com.radman.jarvis';
const ASSETS_DIR = path.join(__dirname, '..', 'assets');
const RENDERER_INDEX = path.join(__dirname, '..', 'renderer', 'index.html');

let mainWindow = null;
let tray = null;
let isQuitting = false;
let speechService = null;
let brainService = null;
let toolService = null;
let memoryService = null;
let hotkeyService = null;
let geminiService = null;
let appMode = 'home';
const pendingConfirmations = new Map();
const activeConversations = new Map();
const APP_MODES = new Set(['home', 'work', 'meeting', 'voice']);

// Data folder: JARVIS_DATA_DIR wins, otherwise E:\freebuff\data.
const DEFAULT_DATA_DIR = 'E:\\freebuff\\data';
const DATA_DIR = process.env.JARVIS_DATA_DIR || DEFAULT_DATA_DIR;
app.setPath('userData', DATA_DIR);

function appRoot() {
  const appPath = app.getAppPath();
  if (appPath.endsWith('app.asar')) {
    return path.join(path.dirname(appPath), 'app.asar.unpacked');
  }
  return appPath;
}

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function createWindow() {
  const options = buildWindowOptions({
    platform: process.platform,
    preloadPath: path.join(__dirname, 'preload.js'),
    iconPath: path.join(ASSETS_DIR, 'icon.png'),
  });

  mainWindow = new BrowserWindow(options);
  mainWindow.loadFile(RENDERER_INDEX);

  mainWindow.once('ready-to-show', () => {
    if (mainWindow) mainWindow.show();
  });

  mainWindow.webContents.on('did-finish-load', () => {
    if (speechService) {
      sendToRenderer('speech:event', { type: 'state', state: speechService.getState() });
    }
  });

  mainWindow.on('close', (event) => {
    if (closeAction({ isQuitting }) === 'hide') {
      event.preventDefault();
      if (mainWindow) mainWindow.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function showWindow() {
  if (!mainWindow) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function quitApp() {
  isQuitting = true;
  app.quit();
}

function createTray() {
  const icon = nativeImage.createFromPath(path.join(ASSETS_DIR, 'tray.png'));
  tray = new Tray(icon);
  tray.setToolTip('JARVIS — برای نمایش کلیک کن');
  tray.setContextMenu(
    Menu.buildFromTemplate(
      buildTrayTemplate({
        onShow: showWindow,
        onQuit: quitApp,
      }),
    ),
  );
  tray.on('click', showWindow);
}

function createSpeech() {
  speechService = new SpeechCore({
    appRoot: appRoot(),
    userDataDir: app.getPath('userData'),
  });

  speechService.on('state', (state) => {
    sendToRenderer('speech:event', { type: 'state', state });
  });

  speechService.on('tts', (event) => {
    sendToRenderer('tts:event', event);
  });

  speechService.start().catch((error) => {
    sendToRenderer('speech:event', {
      type: 'state',
      state: {
        status: 'error',
        modelSize: 'medium',
        message: error?.userMessage || MESSAGES.crashed,
        hotkeys: false,
      },
    });
  });

  hotkeyService = startHotkeys({
    onStart: () => {
      showWindow();
      sendToRenderer('speech:event', { type: 'ptt-start' });
    },
    onStop: () => sendToRenderer('speech:event', { type: 'ptt-stop' }),
    onCancel: () => sendToRenderer('speech:event', { type: 'ptt-cancel' }),
  });

  speechService.setState({ hotkeys: hotkeyService.available });
}

function createMemory() {
  memoryService = new MemoryStore({ dir: app.getPath('userData') });
  memoryService.ensureActiveConversation();
}

function createTools() {
  toolService = new ToolRegistry({
    userDataDir: app.getPath('userData'),
    platform: process.platform,
    shell,
    clipboard,
    desktopCapturer,
    requestConfirmation: (request) =>
      new Promise((resolve) => {
        if (!mainWindow) {
          resolve(false);
          return;
        }
        const timer = setTimeout(() => {
          pendingConfirmations.delete(request.id);
          resolve(false);
        }, 120000);
        pendingConfirmations.set(request.id, { resolve, timer });
        showWindow();
        sendToRenderer('tools:confirm', request);
      }),
    onTimer: (timer) => sendToRenderer('tools:event', { type: 'timer', ...timer }),
  });
  toolService.setMode(appMode);
}

function createGemini() {
  geminiService = new GeminiService({ dataDir: DATA_DIR });
}

async function lookAtScreen() {
  if (!geminiService || !geminiService.available()) {
    return 'دیدن صفحه انجام نمی‌شود؛ اتصال Gemini برقرار نیست.';
  }
  if (!toolService) return 'گرفتن تصویر صفحه در دسترس نیست.';
  try {
    const shot = await toolService.captureForVision();
    const result = await geminiService.lookAtScreen(shot.base64);
    return result.ok ? result.text : result.message || 'دیدن صفحه انجام نشد.';
  } catch (error) {
    return 'دیدن صفحه انجام نشد.';
  }
}

async function runQuickCommand(command) {
  if (command.kind === 'screen') return lookAtScreen();
  if (!toolService) return 'باز کردن در دسترس نیست.';
  try {
    const result = await toolService.execute(
      'open_item',
      { target: command.target },
      { source: 'quick' },
    );
    if (result && result.ok) return command.reply;
  } catch (error) {
    /* fall through to the short failure line */
  }
  return 'نشد باز کنم. دوباره بگو یا آدرس را واضح‌تر بگو.';
}

// سه سرویس ابری از مسیر مستقیم این شبکه ۴۰۳ می‌دهند، ولی از پروکسی محلی v2rayN جواب می‌دهند.
// فقط درخواست همین سه میزبان از پروکسی رد می‌شود؛ بقیه دست‌نخورده می‌مانند.
const CLOUD_PROXY_RULES = 'http=127.0.0.1:10808;https=127.0.0.1:10808';
const CLOUD_PROXY_HOSTS = new Set(['api.groq.com', 'openrouter.ai', 'api.cohere.com']);

function createCloudFetch() {
  try {
    const cloudSession = session.fromPartition('jarvis-cloud-proxy');
    const ready = cloudSession
      .setProxy({ mode: 'fixed_servers', proxyRules: CLOUD_PROXY_RULES })
      .catch(() => {});
    return async (url, init) => {
      let host = '';
      try {
        host = new URL(String(url)).hostname;
      } catch (error) {
        host = '';
      }
      if (!CLOUD_PROXY_HOSTS.has(host)) return fetch(url, init);
      await ready;
      try {
        return await cloudSession.fetch(url, init);
      } catch (error) {
        // پروکسی خاموش است: مسیر مستقیم را امتحان کن.
        return fetch(url, init);
      }
    };
  } catch (error) {
    return undefined;
  }
}

function createBrain() {
  let encrypt;
  try {
    if (safeStorage && safeStorage.isEncryptionAvailable()) {
      encrypt = (buffer) => safeStorage.encryptString(buffer.toString('utf8'));
    }
  } catch (error) {
    encrypt = undefined;
  }

  const legacyBrain = new BrainService({
    configDir: app.getPath('userData'),
    encrypt,
    decrypt: encrypt ? (buffer) => safeStorage.decryptString(buffer) : undefined,
    tools: toolService,
    gemini: geminiService,
  });

  // Multi-brain router (Ollama + Gemini + Groq + OpenRouter + Cohere).
  // Off unless E:\\freebuff\\data\\brain-router.json exists; falls back to brain.js.
  brainService = createRoutedBrain({
    dataDir: app.getPath('userData'),
    legacyBrain,
    gemini: geminiService,
    fetchImpl: createCloudFetch(),
    onFallback: ({ reason }) => {
      console.warn(`[jarvis] brain fallback: ${reason}`);
    },
  });

  // هر نشست تازه با تاریخچه‌ی خالی شروع می‌شود تا جواب‌ها به گفتگوی قدیمی وصل نشوند.
  brainService.resetHistory();

  brainService.on('event', (event) => {
    sendToRenderer('brain:event', event);
    if (event.type === 'done' || event.type === 'stopped') {
      const conversationId = activeConversations.get(event.id);
      if (conversationId && memoryService && String(event.text || '').trim()) {
        memoryService.appendMessage(conversationId, 'assistant', event.text);
      }
      activeConversations.delete(event.id);
    } else if (event.type === 'error') {
      activeConversations.delete(event.id);
    }
  });
}

// یک درخواست کوچک به Ollama تا مدل قبل از اولین سوال کاربر لود شود.
// اگر لود اول با خطای GPU شکست بخورد (کرش CUDA که در ویندوز دیده شد)، یک بار دیگر تلاش می‌کند.
function warmOllama() {
  try {
    let config = {};
    try {
      config = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'brain-router.json'), 'utf8'));
    } catch (error) {
      return; // مسیریاب خاموش است.
    }
    if (config.enabled && config.enabled.ollama === false) return;
    const baseUrl = String(config.ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
    const model = (config.models && config.models.ollama) || 'qwen2.5:7b';
    const body = JSON.stringify({
      model,
      messages: [{ role: 'user', content: 'سلام' }],
      stream: false,
      options: { num_predict: 4 },
    });
    const tryOnce = async () => {
      const response = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
        signal: AbortSignal.timeout(120000),
      });
      if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new Error(`http ${response.status} ${text.slice(0, 200)}`);
      }
      await response.text();
    };
    (async () => {
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        try {
          await tryOnce();
          console.log(`[jarvis] ollama warmup ok (attempt ${attempt})`);
          return;
        } catch (error) {
          const message = String((error && error.message) || error).slice(0, 200);
          console.warn(`[jarvis] ollama warmup failed (attempt ${attempt}): ${message}`);
          if (attempt === 1) await delay(1500);
        }
      }
    })();
  } catch (error) {
    /* warmup must never break startup */
  }
}

function registerIpc() {
  ipcMain.handle('jarvis:ask', async (_event, rawText) => {
    const question = normalizeQuestion(rawText);
    await delay(650);
    return { question, text: tempReply(question) };
  });

  ipcMain.handle('brain:ask', async (_event, payload) => {
    if (!brainService) return { ok: false, message: 'مغز آماده نیست. اپ را دوباره باز کن.' };
    try {
      const text = String(payload?.text || '').trim().slice(0, 4000);
      const mode = APP_MODES.has(payload?.appMode) ? payload.appMode : appMode;
      appMode = mode;
      toolService?.setMode(mode);

      // Everyday open/search/screen commands run straight away, without a model.
      const quick = matchQuickCommand(text);
      if (quick) {
        const id = `quick-${Date.now()}`;
        setImmediate(() => {
          runQuickCommand(quick)
            .then((reply) => {
              sendToRenderer('brain:event', { type: 'start', id });
              sendToRenderer('brain:event', { type: 'sentence', id, text: reply, index: 1 });
              sendToRenderer('brain:event', { type: 'done', id, text: reply });
            })
            .catch(() => {});
        });
        return { ok: true, id, quick: true };
      }

      appMode = mode;
      toolService?.setMode(mode);
      const conversationId = memoryService ? memoryService.ensureActiveConversation() : '';
      const memory =
        memoryService && payload?.config?.brainMode !== 'openai' ? memoryService.getMemoryContext() : '';
      const result = await brainService.ask({
        text,
        config: payload?.config,
        appMode: mode,
        memory,
      });
      if (result.ok && memoryService && conversationId && text) {
        memoryService.appendMessage(conversationId, 'user', text);
        memoryService.learnFromText(text);
        activeConversations.set(result.id, conversationId);
      }
      return result;
    } catch (error) {
      return { ok: false, message: 'ارتباط با مغز برقرار نشد. دوباره تلاش کن.' };
    }
  });

  ipcMain.handle('brain:stop', () => brainService?.stop() || { ok: true });

  ipcMain.handle('brain:check', async (_event, config) => {
    if (!brainService) return { ok: false, message: 'مغز آماده نیست. اپ را دوباره باز کن.' };
    try {
      return await brainService.check(config);
    } catch (error) {
      return { ok: false, message: 'بررسی مغز انجام نشد. دوباره تلاش کن.' };
    }
  });

  ipcMain.handle('brain:key-status', () =>
    brainService ? brainService.getKeyStatus() : { hasKey: false },
  );

  ipcMain.handle('gemini:status', () =>
    geminiService ? geminiService.status() : { hasKey: false, available: false },
  );

  ipcMain.handle('gemini:save-key', (_event, key) =>
    geminiService ? geminiService.saveKey(key) : { ok: false, hasKey: false },
  );

  ipcMain.handle('gemini:clear-key', () =>
    geminiService ? geminiService.clearKey() : { ok: true, hasKey: false },
  );

  ipcMain.handle('screen:look', async () => {
    if (!geminiService || !geminiService.available()) {
      return { ok: false, message: 'دیدن صفحه انجام نمی‌شود؛ اتصال Gemini برقرار نیست.' };
    }
    const text = await lookAtScreen();
    return { ok: true, text };
  });

  ipcMain.handle('brain:save-key', (_event, key) => {
    if (!brainService) return { ok: false, hasKey: false };
    return brainService.saveApiKey(key);
  });

  ipcMain.handle('brain:clear-key', () =>
    brainService ? brainService.clearApiKey() : { ok: true, hasKey: false },
  );

  ipcMain.handle('tools:respond', (_event, payload) => {
    const pending = pendingConfirmations.get(payload?.id);
    if (!pending) return { ok: false, message: 'درخواست تأیید پیدا نشد.' };
    clearTimeout(pending.timer);
    pendingConfirmations.delete(payload.id);
    pending.resolve(payload?.approved === true);
    return { ok: true };
  });

  ipcMain.handle('tools:log', (_event, limit) =>
    toolService ? toolService.readLog(limit) : [],
  );

  ipcMain.handle('mode:set', (_event, mode) => {
    if (APP_MODES.has(mode)) appMode = mode;
    if (toolService) toolService.setMode(appMode);
    return { ok: true, mode: appMode };
  });

  ipcMain.handle('memory:list', () =>
    memoryService ? memoryService.listMemories() : [],
  );

  ipcMain.handle('memory:delete', (_event, id) => {
    if (!memoryService) return { ok: false, memories: [] };
    const ok = memoryService.deleteMemory(id);
    return { ok, memories: memoryService.listMemories() };
  });

  ipcMain.handle('memory:clear', () => {
    memoryService?.clearMemories();
    return { ok: true, memories: [] };
  });

  ipcMain.handle('conversations:current', () => {
    if (!memoryService) return { conversation: null, conversations: [] };
    return {
      conversation: memoryService.getActiveConversation(),
      conversations: memoryService.listConversations(),
    };
  });

  ipcMain.handle('conversations:list', () =>
    memoryService ? memoryService.listConversations() : [],
  );

  ipcMain.handle('conversations:new', () => {
    if (!memoryService) return { ok: false, conversation: null };
    brainService?.stop();
    const conversation = memoryService.createConversation();
    brainService?.resetHistory();
    return { ok: true, conversation };
  });

  ipcMain.handle('conversations:load', (_event, id) => {
    if (!memoryService) return { ok: false, conversation: null };
    brainService?.stop();
    const conversation = memoryService.setActiveConversation(id);
    if (!conversation) return { ok: false, conversation: null };
    brainService?.setHistory(
      conversation.messages
        .filter((message) => message.role === 'user' || message.role === 'assistant')
        .slice(-30),
    );
    return { ok: true, conversation };
  });

  ipcMain.handle('speech:get-state', () => {
    if (!speechService) {
      return { status: 'starting', modelSize: 'medium', message: MESSAGES.starting, hotkeys: false };
    }
    return speechService.getState();
  });

  ipcMain.handle('speech:configure', (_event, options) => {
    if (!speechService) return null;
    if (options?.sttMode) speechService.setSttMode(options.sttMode);
    return speechService.setModel(options?.modelSize);
  });

  ipcMain.handle('speech:set-stt', (_event, mode) => {
    if (!speechService) return { ok: false };
    return speechService.setSttMode(mode);
  });

  ipcMain.handle('speech:stt-key', (_event, action, key) => {
    if (!speechService) return { ok: false, message: 'هسته‌ی صدا آماده نیست.' };
    if (action === 'save') return speechService.saveOnlineKey(key);
    if (action === 'clear') return speechService.clearOnlineKey();
    return { ok: true, hasKey: speechService.hasOnlineKey() };
  });

  ipcMain.handle('speech:retry', async () => {
    if (!speechService) return null;
    return speechService.retry();
  });

  ipcMain.handle('tts:voices', async () => {
    if (!speechService) return { ok: false, message: 'هسته‌ی صدا آماده نیست.' };
    try {
      const result = await speechService.listVoices();
      return { ok: true, ...result };
    } catch (error) {
      return { ok: false, message: error?.userMessage || error?.message || 'فهرست صداها خوانده نشد.' };
    }
  });

  ipcMain.handle('tts:preview', async (_event, payload) => {
    if (!speechService) return { ok: false, message: 'هسته‌ی صدا آماده نیست.' };
    try {
      const result = await speechService.previewVoice(payload?.voice, payload?.rate);
      return { ok: true, ...result };
    } catch (error) {
      return {
        ok: false,
        message: error?.userMessage || error?.message || 'ساخت نمونه‌ی صدا انجام نشد.',
        guide: error?.guide || null,
      };
    }
  });

  ipcMain.handle('tts:speak', async (_event, payload) => {
    if (!speechService) return { ok: false, message: 'هسته‌ی صدا آماده نیست.' };
    try {
      const id = await speechService.speak(payload?.text, {
        voice: payload?.voice,
        rate: payload?.rate,
      });
      return { ok: true, id };
    } catch (error) {
      return { ok: false, message: error?.userMessage || error?.message || 'خواندن متن انجام نشد.' };
    }
  });

  ipcMain.handle('tts:stop', () => {
    speechService?.stopSpeaking();
    return { ok: true };
  });

  ipcMain.handle('app:open-external', async (_event, url) => {
    try {
      const parsed = new URL(String(url));
      const allowedHosts = new Set(['huggingface.co', 'ollama.com', 'www.ollama.com']);
      if (parsed.protocol !== 'https:' || !allowedHosts.has(parsed.hostname)) return false;
      await shell.openExternal(parsed.toString());
      return true;
    } catch (error) {
      return false;
    }
  });

  ipcMain.handle('speech:transcribe', async (_event, payload) => {
    if (!speechService) {
      return { ok: false, message: 'هسته‌ی صدا آماده نیست.' };
    }
    const audio = typeof payload?.audio === 'string' ? payload.audio : '';
    if (!audio) {
      return { ok: false, message: 'صدایی ضبط نشد. دوباره تلاش کن.' };
    }
    try {
      const result = await speechService.transcribe(audio, payload?.language || 'fa');
      return { ok: true, ...result };
    } catch (error) {
      return {
        ok: false,
        message: error?.userMessage || error?.message || 'تبدیل صدا به متن انجام نشد.',
      };
    }
  });

  ipcMain.handle('speech:transcribe-partial', async (_event, payload) => {
    if (!speechService) return { ok: false, text: '', busy: false };
    const audio = typeof payload?.audio === 'string' ? payload.audio : '';
    if (!audio) return { ok: false, text: '', busy: false };
    try {
      const result = await speechService.transcribePartial(audio, payload?.language || 'fa');
      return { ok: true, ...result };
    } catch (error) {
      return { ok: false, text: '', busy: false };
    }
  });
}

const hasLock = app.requestSingleInstanceLock();

if (!hasLock) {
  app.quit();
} else {
  app.on('second-instance', showWindow);

  app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

  app.whenReady().then(() => {
    app.setAppUserModelId(APP_ID);
    Menu.setApplicationMenu(null);
    createMemory();
    createWindow();
    createTray();
    registerIpc();
    createTools();
    createGemini();
    createBrain();
    warmOllama();
    createSpeech();
  });

  // Closing the window only hides it. JARVIS stays in the tray.
  app.on('window-all-closed', () => {});
  app.on('before-quit', () => {
    isQuitting = true;
  });
  app.on('will-quit', () => {
    hotkeyService?.stop();
    brainService?.stop();
    toolService?.dispose();
    speechService?.stop();
    for (const pending of pendingConfirmations.values()) {
      clearTimeout(pending.timer);
      pending.resolve(false);
    }
    pendingConfirmations.clear();
  });
  app.on('activate', showWindow);
}
