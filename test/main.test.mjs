import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import Module from 'node:module';
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('app-logic: window options are frameless, glass and rounded', () => {
  const { buildWindowOptions } = require('../electron/app-logic.js');
  const options = buildWindowOptions({
    platform: 'win32',
    preloadPath: path.join(root, 'electron', 'preload.js'),
    iconPath: path.join(root, 'assets', 'icon.png'),
  });

  assert.equal(options.frame, false);
  assert.equal(options.transparent, true);
  assert.equal(options.roundedCorners, true);
  assert.equal(options.hasShadow, true);
  assert.equal(options.backgroundMaterial, 'acrylic');
  assert.equal(options.backgroundColor, '#00000000');
  assert.equal(options.show, false);
  assert.equal(options.webPreferences.contextIsolation, true);
  assert.equal(options.webPreferences.nodeIntegration, false);
  assert.equal(options.webPreferences.sandbox, true);
  assert.ok(fs.existsSync(options.webPreferences.preload));

  const linux = buildWindowOptions({ platform: 'linux', preloadPath: 'x' });
  assert.equal(linux.backgroundMaterial, 'none');
});

test('app-logic: close hides until quit', () => {
  const { closeAction } = require('../electron/app-logic.js');
  assert.equal(closeAction({ isQuitting: false }), 'hide');
  assert.equal(closeAction({ isQuitting: true }), 'close');
});

test('app-logic: tray menu has show and quit', () => {
  const { buildTrayTemplate, TRAY_LABELS } = require('../electron/app-logic.js');
  const calls = [];
  const template = buildTrayTemplate({
    onShow: () => calls.push('show'),
    onQuit: () => calls.push('quit'),
  });

  assert.deepEqual(
    template.map((item) => item.label || item.type),
    [TRAY_LABELS.show, 'separator', TRAY_LABELS.quit],
  );
  assert.equal(TRAY_LABELS.show, 'نمایش');
  assert.equal(TRAY_LABELS.quit, 'خروج');

  template[0].click();
  template[2].click();
  assert.deepEqual(calls, ['show', 'quit']);
});

test('app-logic: question is normalized and echoed in the temp reply', () => {
  const { normalizeQuestion, tempReply } = require('../electron/app-logic.js');
  assert.equal(normalizeQuestion('  سلام   دنیا \n '), 'سلام دنیا');
  assert.equal(normalizeQuestion(null), '');
  assert.equal(normalizeQuestion('a'.repeat(900)).length, 500);

  const reply = tempReply('  سلام   جارویس ');
  assert.ok(reply.includes('«سلام جارویس»'));
  assert.ok(reply.length > 20);
  assert.ok(tempReply('').includes('خالی'));
});

test('main process: window, tray, close-to-hide and IPC work', async () => {
  const originalLoad = Module._load;
  const created = {
    windows: [],
    trays: [],
    menus: [],
    handlers: {},
    quitCalls: 0,
    appMenuCleared: false,
    sent: [],
    brain: null,
  };
  const appEvents = new EventEmitter();
  const userDataDir = path.join(root, 'test-artifacts', 'main-user');
  fs.rmSync(userDataDir, { recursive: true, force: true });

  const fakeApp = {
    on: appEvents.on.bind(appEvents),
    quit: () => {
      created.quitCalls += 1;
    },
    requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(),
    setAppUserModelId: () => {},
    setPath: () => {},
    getAppPath: () => root,
    getPath: () => userDataDir,
    isPackaged: false,
    commandLine: { appendSwitch: () => {} },
  };

  class FakeBrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.visible = false;
      this.hideCalls = 0;
      this.loadedFile = null;
      this.webContents = new EventEmitter();
      this.webContents.send = (channel, payload) => created.sent.push({ channel, payload });
      created.windows.push(this);
    }
    loadFile(file) {
      this.loadedFile = file;
    }
    show() {
      this.visible = true;
    }
    hide() {
      this.visible = false;
      this.hideCalls += 1;
    }
    isVisible() {
      return this.visible;
    }
    isDestroyed() {
      return false;
    }
    isMinimized() {
      return false;
    }
    restore() {}
    focus() {}
  }

  class FakeTray extends EventEmitter {
    constructor(image) {
      super();
      this.image = image;
      created.trays.push(this);
    }
    setToolTip() {}
    setContextMenu(menu) {
      this.menu = menu;
    }
  }

  class FakeBrain extends EventEmitter {
    constructor() {
      super();
      this.stopCalls = 0;
      this.savedKey = '';
      this.history = [];
      this.lastAsk = null;
      created.brain = this;
    }
    setHistory(messages) {
      this.history = Array.isArray(messages) ? messages : [];
    }
    resetHistory() {
      this.history = [];
    }
    getKeyStatus() {
      return { hasKey: Boolean(this.savedKey) };
    }
    saveApiKey(key) {
      this.savedKey = key;
      return { ok: true, hasKey: true };
    }
    clearApiKey() {
      this.savedKey = '';
      return { ok: true, hasKey: false };
    }
    async check() {
      return { ok: true, mode: 'ollama', message: 'Ollama آماده است.' };
    }
    async ask(payload) {
      this.lastAsk = payload;
      return { ok: true, id: `brain-${payload.text.length}-${this.lastAsk.text.slice(0, 2)}` };
    }
    stop() {
      this.stopCalls += 1;
      return { ok: true };
    }
  }

  class FakeToolRegistry {
    constructor(options) {
      this.options = options;
      this.mode = 'work';
      created.tools = this;
    }
    setMode(mode) {
      this.mode = mode;
      return mode;
    }
    definitions() {
      return [];
    }
    async execute() {
      return { ok: true, text: 'تست' };
    }
    readLog() {
      return [{ tool: 'get_system_info', ok: true }];
    }
    dispose() {}
  }

  class FakeSpeechCore extends EventEmitter {
    constructor() {
      super();
      this.state = { status: 'ready', modelSize: 'small', message: '', hotkeys: false };
    }
    start() {
      return Promise.resolve(this.getState());
    }
    getState() {
      return { ...this.state };
    }
    setState(patch) {
      this.state = { ...this.state, ...patch };
      this.emit('state', this.getState());
    }
    setModel(size) {
      this.state.modelSize = size;
      return this.getState();
    }
    async retry() {
      return this.getState();
    }
    async transcribe() {
      return { text: 'متن آزمایشی', language: 'fa', duration: 1.2 };
    }
    async listVoices() {
      return {
        voices: [{ id: 'fa_IR-amir-medium', label: 'فارسی — amir', language: 'fa' }],
        defaultVoice: 'fa_IR-amir-medium',
        missingPersian: null,
        voicesDir: 'C:/voices',
      };
    }
    async previewVoice() {
      return { wav: 'UklGRg==', sampleRate: 22050, voice: 'fa_IR-amir-medium' };
    }
    async speak() {
      return 'tts-1';
    }
    stopSpeaking() {
      return true;
    }
    async stop() {}
  }

  const fakeElectron = {
    app: fakeApp,
    BrowserWindow: FakeBrowserWindow,
    Tray: FakeTray,
    Menu: {
      setApplicationMenu: () => {
        created.appMenuCleared = true;
      },
      buildFromTemplate: (template) => {
        created.menus.push(template);
        return template;
      },
    },
    ipcMain: {
      handle: (channel, handler) => {
        created.handlers[channel] = handler;
      },
    },
    nativeImage: {
      createFromPath: (file) => ({ file, isEmpty: () => false }),
    },
    shell: {
      openExternal: async (url) => {
        created.openedExternal = url;
      },
    },
  };

  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return fakeElectron;
    if (request === './speech') {
      return {
        SpeechCore: FakeSpeechCore,
        MESSAGES: { starting: 'در حال آماده‌سازی', crashed: 'خطای صدا' },
      };
    }
    if (request === './hotkeys') {
      return { startHotkeys: () => ({ available: false, error: 'test', stop() {} }) };
    }
    if (request === './brain') {
      return { BrainService: FakeBrain };
    }
    if (request === './brain-adapter') {
      return { createRoutedBrain: () => new FakeBrain() };
    }
    if (request === './tools') {
      return { ToolRegistry: FakeToolRegistry };
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  const mainPath = path.join(root, 'electron', 'main.js');
  delete require.cache[require.resolve(mainPath)];

  try {
    require(mainPath);
    await new Promise((resolve) => setTimeout(resolve, 30));
  } finally {
    Module._load = originalLoad;
  }

  assert.equal(created.windows.length, 1);
  const win = created.windows[0];
  const options = win.options;
  assert.equal(options.frame, false);
  assert.equal(options.transparent, true);
  assert.equal(options.roundedCorners, true);
  assert.equal(options.webPreferences.preload, path.join(root, 'electron', 'preload.js'));
  assert.equal(win.loadedFile, path.join(root, 'renderer', 'index.html'));
  assert.ok(fs.existsSync(win.loadedFile));

  // The window is shown once the renderer is ready to paint.
  win.emit('ready-to-show');
  assert.equal(win.visible, true);
  assert.equal(created.appMenuCleared, true);

  assert.equal(created.trays.length, 1);
  const tray = created.trays[0];
  assert.ok(tray.image.file.endsWith('tray.png'));
  assert.ok(fs.existsSync(tray.image.file));
  assert.equal(tray.menu[0].label, 'نمایش');
  assert.equal(tray.menu[2].label, 'خروج');

  // Close hides, it does not quit.
  let prevented = false;
  win.emit('close', {
    preventDefault: () => {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.equal(win.hideCalls, 1);
  assert.equal(created.quitCalls, 0);

  // Tray "نمایش" shows the window again.
  tray.menu[0].click();
  assert.equal(win.visible, true);

  // IPC path returns a reply.
  assert.equal(typeof created.handlers['jarvis:ask'], 'function');
  const result = await created.handlers['jarvis:ask']({}, '  سلام   رادمن ');
  assert.equal(result.question, 'سلام رادمن');
  assert.ok(result.text.includes('«سلام رادمن»'));

  // Speech IPC is registered and wired to the core.
  assert.equal(typeof created.handlers['speech:get-state'], 'function');
  const speechState = created.handlers['speech:get-state']({});
  assert.equal(speechState.status, 'ready');
  const transcript = await created.handlers['speech:transcribe']({}, { audio: 'AAAA' });
  assert.equal(transcript.ok, true);
  assert.equal(transcript.text, 'متن آزمایشی');
  const emptyAudio = await created.handlers['speech:transcribe']({}, { audio: '' });
  assert.equal(emptyAudio.ok, false);
  assert.ok(emptyAudio.message.includes('صدایی'));
  const configured = created.handlers['speech:configure']({}, { modelSize: 'medium' });
  assert.equal(configured.modelSize, 'medium');

  // TTS IPC is registered and wired to the core.
  const voices = await created.handlers['tts:voices']({});
  assert.equal(voices.ok, true);
  assert.equal(voices.defaultVoice, 'fa_IR-amir-medium');
  const preview = await created.handlers['tts:preview']({}, { voice: 'fa_IR-amir-medium', rate: 1 });
  assert.equal(preview.ok, true);
  assert.ok(preview.wav.length > 0);
  const spoken = await created.handlers['tts:speak']({}, { text: 'سلام', voice: 'fa_IR-amir-medium', rate: 1 });
  assert.equal(spoken.ok, true);
  assert.equal(spoken.id, 'tts-1');
  assert.equal(created.handlers['tts:stop']({}).ok, true);

  // Brain IPC is registered and streams events to the renderer.
  assert.ok(created.brain, 'brain service must be created');
  assert.equal(created.handlers['brain:key-status']({}).hasKey, false);
  assert.equal((await created.handlers['brain:save-key']({}, 'secret-key')).ok, true);
  assert.equal(created.brain.savedKey, 'secret-key');
  assert.equal(created.handlers['brain:key-status']({}).hasKey, true);
  assert.equal((await created.handlers['brain:check']({}, { mode: 'ollama' })).ok, true);
  const modeResult = await created.handlers['mode:set']({}, 'meeting');
  assert.equal(modeResult.mode, 'meeting');
  assert.equal(created.tools.mode, 'meeting');
  await created.handlers['mode:set']({}, 'work');
  assert.equal(created.tools.mode, 'work');

  const brainAsk = await created.handlers['brain:ask'](
    {},
    { text: 'سلام', config: { mode: 'ollama' }, appMode: 'work' },
  );
  assert.equal(brainAsk.ok, true);
  assert.match(brainAsk.id, /^brain-/);
  assert.equal(created.brain.lastAsk.appMode, 'work');
  assert.equal(created.tools.mode, 'work');
  const currentAfterAsk = await created.handlers['conversations:current']({});
  assert.equal(currentAfterAsk.conversation.messages.at(-1).content, 'سلام');

  // End-to-end persistence path: the assistant text is saved on the done event.
  created.brain.emit('event', { type: 'done', id: brainAsk.id, text: 'سلام رادمن، در خدمتم.' });
  const currentAfterDone = await created.handlers['conversations:current']({});
  assert.equal(currentAfterDone.conversation.messages.length, 2);
  assert.equal(currentAfterDone.conversation.messages.at(-1).role, 'assistant');
  assert.equal(currentAfterDone.conversation.messages.at(-1).content, 'سلام رادمن، در خدمتم.');
  const oldConversationId = currentAfterDone.conversation.id;

  // A user fact is learned from the conversation and can be deleted.
  const memoryAsk = await created.handlers['brain:ask'](
    {},
    { text: 'اسم من رادمن است.', config: { mode: 'ollama' }, appMode: 'home' },
  );
  assert.equal(memoryAsk.ok, true);
  const memories = await created.handlers['memory:list']({});
  const nameMemory = memories.find((item) => item.key === 'name');
  assert.ok(nameMemory);
  assert.equal(nameMemory.value, 'رادمن');
  const deleted = await created.handlers['memory:delete']({}, nameMemory.id);
  assert.equal(deleted.ok, true);
  assert.equal(deleted.memories.some((item) => item.key === 'name'), false);
  const cleared = await created.handlers['memory:clear']({});
  assert.equal(cleared.ok, true);
  assert.deepEqual(await created.handlers['memory:list']({}), []);

  const fresh = await created.handlers['conversations:new']({});
  assert.equal(fresh.ok, true);
  assert.notEqual(fresh.conversation.id, oldConversationId);
  assert.deepEqual(created.brain.history, []);
  assert.deepEqual((await created.handlers['conversations:current']({})).conversation.messages, []);
  const reopened = await created.handlers['conversations:load']({}, oldConversationId);
  assert.equal(reopened.ok, true);
  assert.equal(reopened.conversation.messages.length, 3);
  assert.equal(created.brain.history.length, 3);

  assert.equal(created.handlers['brain:stop']({}).ok, true);
  assert.ok(created.brain.stopCalls >= 1);
  assert.equal(created.handlers['brain:clear-key']({}).hasKey, false);

  // Tool confirmation is resolved only by the renderer IPC.
  assert.ok(created.tools, 'tool registry must be created');
  const confirmationPromise = created.tools.options.requestConfirmation({
    id: 'confirm-main-1',
    tool: 'write_file',
    summary: 'تست',
  });
  const confirmationSent = created.sent.find((entry) => entry.channel === 'tools:confirm');
  assert.equal(confirmationSent?.payload.id, 'confirm-main-1');
  assert.equal((await created.handlers['tools:respond']({}, { id: 'confirm-main-1', approved: true })).ok, true);
  assert.equal(await confirmationPromise, true);
  assert.equal((await created.handlers['tools:respond']({}, { id: 'missing', approved: true })).ok, false);
  assert.deepEqual(await created.handlers['tools:log']({}, 10), [{ tool: 'get_system_info', ok: true }]);

  created.brain.emit('event', { type: 'delta', id: brainAsk.id, text: 'سلام' });
  assert.ok(
    created.sent.some(
      (entry) => entry.channel === 'brain:event' && entry.payload.type === 'delta',
    ),
    'brain events must reach the renderer',
  );

  // External links are limited to the voice and Ollama pages.
  assert.equal(await created.handlers['app:open-external']({}, 'https://example.com/x'), false);
  assert.equal(
    await created.handlers['app:open-external']({}, 'https://huggingface.co/rhasspy/piper-voices'),
    true,
  );
  assert.equal(await created.handlers['app:open-external']({}, 'https://ollama.com/download'), true);

  // Tray "خروج" quits.
  tray.menu[2].click();
  assert.equal(created.quitCalls, 1);
});
