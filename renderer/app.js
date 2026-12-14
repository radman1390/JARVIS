(function () {
  'use strict';

  // هر خطای هندلر در کنسول ثبت می‌شود؛ هیچ دکمه‌ای بی‌صدا از کار نمی‌افتد.
  window.addEventListener('error', function (event) {
    console.error('[jarvis-ui] error:', event.message || '', event.error || '');
  });
  window.addEventListener('unhandledrejection', function (event) {
    console.error('[jarvis-ui] unhandled rejection:', event.reason || '');
  });

  const THEME_KEY = 'jarvis-theme';
  const SETTINGS_KEY = 'jarvis-settings-v5';
  const LEGACY_SETTINGS_KEY = 'jarvis-settings-v4';
  const OLDEST_SETTINGS_KEY = 'jarvis-settings-v3';
  const MODE_KEY = 'jarvis-mode-v1';
  const MODE_META = {
    home: { label: 'خانه' },
    work: { label: 'کار' },
    meeting: { label: 'جلسه' },
    voice: { label: 'دستیار صوتی' },
  };
  const MAX_RECORDING_MS = 180000;
  const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';
  const DEFAULT_OLLAMA_MODEL = 'qwen2.5';
  const DEFAULT_OPENAI_BASE = 'https://api.openai.com/v1';
  const DEFAULT_OPENAI_MODEL = 'gpt-4o-mini';

  const root = document.documentElement;
  const themeToggle = document.getElementById('themeToggle');
  const form = document.getElementById('composer');
  const input = document.getElementById('input');
  const chat = document.getElementById('chat');
  const empty = document.getElementById('empty');
  const stateLabel = document.getElementById('stateLabel');
  const stageNote = document.getElementById('stageNote');
  const orbCanvas = document.getElementById('orb');
  const speakStop = document.getElementById('speakStop');
  const cancelAnswer = document.getElementById('cancelAnswer');

  const settingsBtn = document.getElementById('settingsBtn');
  const settingsPanel = document.getElementById('settings');
  const settingsClose = document.getElementById('settingsClose');
  const settingsBackdrop = document.getElementById('settingsBackdrop');
  const modelGroup = document.getElementById('modelGroup');
  const modelHint = document.getElementById('modelHint');
  const micSelect = document.getElementById('micSelect');
  const voiceSelect = document.getElementById('voiceSelect');
  const voicePreview = document.getElementById('voicePreview');
  const voiceHint = document.getElementById('voiceHint');
  const voiceNote = document.getElementById('voiceNote');
  const rateGroup = document.getElementById('rateGroup');
  const muteToggle = document.getElementById('muteToggle');
  const voiceGuide = document.getElementById('voiceGuide');
  const voiceDir = document.getElementById('voiceDir');
  const voiceGuideOpen = document.getElementById('voiceGuideOpen');
  const speechStatus = document.getElementById('speechStatus');
  const speechMessage = document.getElementById('speechMessage');
  const speechRetry = document.getElementById('speechRetry');
  const hotkeyNote = document.getElementById('hotkeyNote');
  const brainModeGroup = document.getElementById('brainModeGroup');
  const brainHint = document.getElementById('brainHint');
  const ollamaFields = document.getElementById('ollamaFields');
  const openaiFields = document.getElementById('openaiFields');
  const ollamaUrl = document.getElementById('ollamaUrl');
  const ollamaModel = document.getElementById('ollamaModel');
  const brainStatus = document.getElementById('brainStatus');
  const brainMessage = document.getElementById('brainMessage');
  const brainCheck = document.getElementById('brainCheck');
  const ollamaGuide = document.getElementById('ollamaGuide');
  const ollamaCommands = document.getElementById('ollamaCommands');
  const ollamaOpen = document.getElementById('ollamaOpen');
  const openaiBase = document.getElementById('openaiBase');
  const openaiModel = document.getElementById('openaiModel');
  const openaiKey = document.getElementById('openaiKey');
  const keyHint = document.getElementById('keyHint');
  const keyMessage = document.getElementById('keyMessage');
  const brainKeySave = document.getElementById('brainKeySave');
  const brainKeyClear = document.getElementById('brainKeyClear');
  const toolLogOpen = document.getElementById('toolLogOpen');
  const toolLogOverlay = document.getElementById('toolLogOverlay');
  const toolLogClose = document.getElementById('toolLogClose');
  const toolLogList = document.getElementById('toolLogList');
  const toolConfirmOverlay = document.getElementById('toolConfirmOverlay');
  const toolConfirmTool = document.getElementById('toolConfirmTool');
  const toolConfirmSummary = document.getElementById('toolConfirmSummary');
  const toolApprove = document.getElementById('toolApprove');
  const toolDeny = document.getElementById('toolDeny');
  const modeBadge = document.getElementById('modeBadge');
  const modeLabel = document.getElementById('modeLabel');
  const modeMenu = document.getElementById('modeMenu');
  const newChatBtn = document.getElementById('newChatBtn');
  const conversationsOpen = document.getElementById('conversationsOpen');
  const conversationsNew = document.getElementById('conversationsNew');
  const historyOverlay = document.getElementById('historyOverlay');
  const historyList = document.getElementById('historyList');
  const historyClose = document.getElementById('historyClose');
  const historyNew = document.getElementById('historyNew');
  const memoryOpen = document.getElementById('memoryOpen');
  const memoryOverlay = document.getElementById('memoryOverlay');
  const memoryList = document.getElementById('memoryList');
  const memoryClose = document.getElementById('memoryClose');
  const memoryClear = document.getElementById('memoryClear');

  const autoStopToggle = document.getElementById('autoStopToggle');
  const silenceGroup = document.getElementById('silenceGroup');
  const micRefresh = document.getElementById('micRefresh');
  const voiceMode = document.getElementById('voiceMode');
  const voiceStateLabel = document.getElementById('voiceState');
  const voiceCaption = document.getElementById('voiceCaption');
  const voiceAnswer = document.getElementById('voiceAnswer');
  const voiceStopBtn = document.getElementById('voiceStopBtn');
  const voiceCut = document.getElementById('voiceCut');
  const voiceLook = document.getElementById('voiceLook');
  const voiceLevelBar = document.getElementById('voiceLevelBar');
  const voiceExit = document.getElementById('voiceExit');
  const stopAllBtn = document.getElementById('stopAllBtn');
  const screenLookBtn = document.getElementById('screenLookBtn');
  const geminiFields = document.getElementById('geminiFields');
  const geminiKey = document.getElementById('geminiKey');
  const geminiHint = document.getElementById('geminiHint');
  const geminiMessage = document.getElementById('geminiMessage');
  const geminiKeySave = document.getElementById('geminiKeySave');
  const geminiKeyClear = document.getElementById('geminiKeyClear');

  const micBtn = document.getElementById('micBtn');
  const notice = document.getElementById('notice');
  const noticeText = document.getElementById('noticeText');
  const noticeClose = document.getElementById('noticeClose');

  const orb = window.JarvisOrb ? window.JarvisOrb.createOrb(orbCanvas) : null;

  const settings = {
    modelSize: 'medium',
    autoStop: true,
    silenceMs: 5000,
    micId: '',
    voiceId: '',
    rate: 1,
    muted: false,
    brainMode: 'hybrid',
    ollamaUrl: DEFAULT_OLLAMA_URL,
    ollamaModel: DEFAULT_OLLAMA_MODEL,
    openaiBase: DEFAULT_OPENAI_BASE,
    openaiModel: DEFAULT_OPENAI_MODEL,
  };
  const speechState = { status: 'starting', modelSize: 'medium', message: '', hotkeys: false };
  const ttsState = {
    voices: [],
    defaultVoice: '',
    voicesDir: '',
    missingPersian: null,
    loaded: false,
  };

  let appMode = 'home';
  let conversationId = '';
  let recording = false;
  let starting = false;
  let startOutcome = null;
  let transcribing = false;
  let readyText = false;
  let speechPending = false;
  let recordingTimer = 0;
  let noticeTimer = 0;
  let levelsStamp = 0;

  // ---------- theme ----------

  function currentTheme() {
    return root.dataset.theme === 'light' ? 'light' : 'dark';
  }

  function applyTheme(theme, persist) {
    root.dataset.theme = theme;
    themeToggle.setAttribute('aria-pressed', String(theme === 'light'));
    themeToggle.title = theme === 'light' ? 'رفتن به حالت تیره' : 'رفتن به حالت روشن';
    if (persist) {
      try {
        localStorage.setItem(THEME_KEY, theme);
      } catch (error) {
        /* storage can be unavailable; the theme still applies */
      }
    }
    if (orb) orb.setTheme(theme);
  }

  let savedTheme = 'dark';
  try {
    savedTheme = localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark';
  } catch (error) {
    savedTheme = 'dark';
  }
  applyTheme(savedTheme, false);

  themeToggle.addEventListener('click', function () {
    applyTheme(currentTheme() === 'dark' ? 'light' : 'dark', true);
  });

  // ---------- settings ----------

  function loadSettings() {
    try {
      const current = localStorage.getItem(SETTINGS_KEY);
      const saved = JSON.parse(
        current ||
          localStorage.getItem(LEGACY_SETTINGS_KEY) ||
          localStorage.getItem(OLDEST_SETTINGS_KEY) ||
          '{}',
      );
      // Older saves used the small model by default. Keep that only when the
      // user picked it in the new settings panel.
      if (current && (saved.modelSize === 'small' || saved.modelSize === 'medium')) {
        settings.modelSize = saved.modelSize;
      }
      if (typeof saved.autoStop === 'boolean') settings.autoStop = saved.autoStop;
      if ([3000, 5000, 8000].includes(Number(saved.silenceMs))) {
        settings.silenceMs = Number(saved.silenceMs);
      }
      if (typeof saved.micId === 'string') settings.micId = saved.micId;
      if (typeof saved.voiceId === 'string') settings.voiceId = saved.voiceId;
      if ([0.85, 1, 1.15].includes(Number(saved.rate))) settings.rate = Number(saved.rate);
      if (typeof saved.muted === 'boolean') settings.muted = saved.muted;
      // Hybrid is the default for every install; an older save keeps its
      // local/cloud choice only when it was stored in the current key.
      if (
        ['local', 'ollama', 'gemini', 'hybrid', 'openai'].includes(saved.brainMode) &&
        (current || !localStorage.getItem(LEGACY_SETTINGS_KEY))
      ) {
        settings.brainMode = saved.brainMode === 'ollama' ? 'local' : saved.brainMode;
      }
      if (typeof saved.ollamaUrl === 'string' && saved.ollamaUrl.trim()) {
        settings.ollamaUrl = saved.ollamaUrl.trim();
      }
      if (typeof saved.ollamaModel === 'string' && saved.ollamaModel.trim()) {
        settings.ollamaModel = saved.ollamaModel.trim();
      }
      if (typeof saved.openaiBase === 'string' && saved.openaiBase.trim()) {
        settings.openaiBase = saved.openaiBase.trim();
      }
      if (typeof saved.openaiModel === 'string' && saved.openaiModel.trim()) {
        settings.openaiModel = saved.openaiModel.trim();
      }
    } catch (error) {
      /* default settings are fine */
    }
  }

  function saveSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch (error) {
      /* ignore storage errors */
    }
  }

  loadSettings();

  function updateModelButtons() {
    for (const button of modelGroup.querySelectorAll('[data-model]')) {
      button.setAttribute('aria-checked', String(button.dataset.model === settings.modelSize));
    }
    modelHint.textContent =
      settings.modelSize === 'medium' ? 'دقت بیشتر، کندتر (پیش‌فرض)' : 'سریع‌تر، دقت کمتر';
  }

  function updateAutoStop() {
    autoStopToggle.setAttribute('aria-checked', String(settings.autoStop));
    silenceGroup.dataset.disabled = String(!settings.autoStop);
    for (const button of silenceGroup.querySelectorAll('[data-silence]')) {
      button.disabled = !settings.autoStop;
      button.setAttribute('aria-checked', String(Number(button.dataset.silence) === settings.silenceMs));
    }
  }

  function updateRateButtons() {
    for (const button of rateGroup.querySelectorAll('[data-rate]')) {
      button.setAttribute('aria-checked', String(Number(button.dataset.rate) === settings.rate));
    }
  }

  function updateMute() {
    muteToggle.setAttribute('aria-checked', String(!settings.muted));
  }

  updateModelButtons();
  updateRateButtons();
  updateMute();
  updateAutoStop();
  updateBrainMode();

  function openSettings() {
    settingsPanel.hidden = false;
    settingsBackdrop.hidden = false;
    settingsBtn.setAttribute('aria-expanded', 'true');
    refreshMics();
    loadVoices();
    refreshKeyStatus();
    refreshGeminiStatus();
    if (settings.brainMode === 'local') checkBrain();
  }

  function closeSettings() {
    settingsPanel.hidden = true;
    settingsBackdrop.hidden = true;
    settingsBtn.setAttribute('aria-expanded', 'false');
  }

  settingsBtn.addEventListener('click', function () {
    if (settingsPanel.hidden) openSettings();
    else closeSettings();
  });
  settingsClose.addEventListener('click', closeSettings);
  settingsBackdrop.addEventListener('click', closeSettings);

  modelGroup.addEventListener('click', function (event) {
    const button = event.target.closest('[data-model]');
    if (!button) return;
    const model = button.dataset.model;
    if (model !== 'small' && model !== 'medium') return;
    if (settings.modelSize === model) return;
    settings.modelSize = model;
    saveSettings();
    updateModelButtons();
    speechMessage.textContent = 'مدل صوتی در حال آماده‌سازی است…';
    speechStatus.dataset.state = 'loading';
    speechStatus.textContent = 'در حال آماده‌سازی';
    speechApi.configure({ modelSize: model });
  });

  rateGroup.addEventListener('click', function (event) {
    const button = event.target.closest('[data-rate]');
    if (!button) return;
    const rate = Number(button.dataset.rate);
    if (![0.85, 1, 1.15].includes(rate)) return;
    settings.rate = rate;
    saveSettings();
    updateRateButtons();
  });

  autoStopToggle.addEventListener('click', function () {
    settings.autoStop = !settings.autoStop;
    saveSettings();
    updateAutoStop();
  });

  silenceGroup.addEventListener('click', function (event) {
    const button = event.target.closest('[data-silence]');
    if (!button || button.disabled) return;
    const value = Number(button.dataset.silence);
    if (![3000, 5000, 8000].includes(value)) return;
    settings.silenceMs = value;
    saveSettings();
    updateAutoStop();
  });

  muteToggle.addEventListener('click', function () {
    if (appMode === 'meeting' && settings.muted) {
      showNotice('در حالت جلسه صدا خاموش می‌ماند. برای صدا، حالت را عوض کن.');
      return;
    }
    settings.muted = !settings.muted;
    saveSettings();
    updateMute();
    if (settings.muted) stopSpeaking();
  });

  micSelect.addEventListener('change', function () {
    settings.micId = micSelect.value;
    saveSettings();
  });

  voiceSelect.addEventListener('change', function () {
    settings.voiceId = voiceSelect.value;
    saveSettings();
    updateVoiceButtons();
  });

  function micOption(device, index) {
    const option = document.createElement('option');
    option.value = device.deviceId;
    option.textContent = device.label || `میکروفون ${index + 1}`;
    return option;
  }

  function renderMicOptions(inputs) {
    micSelect.replaceChildren();
    const fallback = document.createElement('option');
    fallback.value = '';
    fallback.textContent = 'میکروفون پیش‌فرض';
    micSelect.append(fallback);

    inputs.forEach(function (device, index) {
      micSelect.append(micOption(device, index));
    });

    if (settings.micId && inputs.some((device) => device.deviceId === settings.micId)) {
      micSelect.value = settings.micId;
    } else if (settings.micId) {
      const saved = document.createElement('option');
      saved.value = settings.micId;
      saved.textContent = 'میکروفون ذخیره‌شده (در دسترس نیست)';
      micSelect.append(saved);
      micSelect.value = settings.micId;
    } else {
      micSelect.value = '';
    }
  }

  async function refreshMics() {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== 'function') return;
    let inputs = [];
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      inputs = devices.filter((device) => device.kind === 'audioinput');
    } catch (error) {
      return;
    }

    if (inputs.length > 0 && inputs.every((device) => !device.label)) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((track) => track.stop());
        const devices = await navigator.mediaDevices.enumerateDevices();
        inputs = devices.filter((device) => device.kind === 'audioinput');
      } catch (error) {
        /* permission denied: labels stay empty */
      }
    }

    renderMicOptions(inputs);
  }

  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
    navigator.mediaDevices.addEventListener('devicechange', function () {
      if (!settingsPanel.hidden) refreshMics();
    });
  }

  // ---------- speech API ----------

  function demoSpeechApi() {
    const state = {
      status: 'ready',
      modelSize: 'small',
      message: 'حالت پیش‌نمایش',
      hotkeys: false,
    };
    return {
      getState: async () => ({ ...state }),
      configure: async (options) => ({ ...state, modelSize: options?.modelSize || 'small' }),
      retry: async () => ({ ...state }),
      transcribe: async () => ({
        ok: true,
        text: 'این یک متن آزمایشی است. مسیر صدا در پیش‌نمایش کار می‌کند.',
        language: 'fa',
      }),
      transcribePartial: async () => ({ ok: true, text: '' }),
      onEvent: () => () => {},
    };
  }

  const speechApi =
    window.jarvis && window.jarvis.speech && typeof window.jarvis.speech.getState === 'function'
      ? window.jarvis.speech
      : demoSpeechApi();

  function demoTtsApi() {
    return {
      voices: async () => ({
        ok: true,
        voices: [
          {
            id: 'fa_IR-amir-medium',
            label: 'فارسی — amir (متوسط)',
            language: 'fa',
            languageLabel: 'فارسی',
          },
        ],
        defaultVoice: 'fa_IR-amir-medium',
        missingPersian: null,
        voicesDir: '',
      }),
      preview: async () => ({ ok: false, message: 'پخش صدا در پیش‌نمایش در دسترس نیست.' }),
      speak: async () => ({ ok: false, message: 'پخش صدا در پیش‌نمایش در دسترس نیست.' }),
      stop: async () => ({ ok: true }),
      onEvent: () => () => {},
    };
  }

  const ttsApi =
    window.jarvis && window.jarvis.tts && typeof window.jarvis.tts.voices === 'function'
      ? window.jarvis.tts
      : demoTtsApi();

  function demoBrainApi() {
    const listeners = [];
    const emit = (event) => listeners.slice().forEach((callback) => callback(event));
    return {
      ask: async ({ text }) => {
        setTimeout(() => {
          const answer = `«${text}» را گرفتم. این پاسخ آزمایشی است؛ مغز اصلی وصل نیست.`;
          emit({ type: 'delta', text: answer });
          emit({ type: 'sentence', text: answer });
          emit({ type: 'done', text: answer });
        }, 650);
        return { ok: true, id: 'demo' };
      },
      stop: async () => ({ ok: true }),
      check: async () => ({
        ok: false,
        mode: 'ollama',
        message: 'Ollama در پیش‌نمایش در دسترس نیست.',
        guide: { commands: ['ollama serve', 'ollama pull qwen2.5'] },
      }),
      keyStatus: async () => ({ hasKey: false }),
      saveKey: async () => ({ ok: false, hasKey: false, message: 'در پیش‌نمایش در دسترس نیست.' }),
      clearKey: async () => ({ ok: true, hasKey: false }),
      onEvent: (callback) => {
        listeners.push(callback);
        return () => {};
      },
    };
  }

  const brainApi =
    window.jarvis && window.jarvis.brain && typeof window.jarvis.brain.ask === 'function'
      ? window.jarvis.brain
      : demoBrainApi();

  function demoToolsApi() {
    return {
      respond: async () => ({ ok: true }),
      log: async () => [],
      onConfirm: () => () => {},
      onEvent: () => () => {},
    };
  }

  const toolsApi =
    window.jarvis && window.jarvis.tools && typeof window.jarvis.tools.respond === 'function'
      ? window.jarvis.tools
      : demoToolsApi();

  const modeApi =
    window.jarvis && window.jarvis.mode && typeof window.jarvis.mode.set === 'function'
      ? window.jarvis.mode
      : { set: async (mode) => ({ ok: true, mode }) };

  function demoMemoryApi() {
    return {
      list: async () => [],
      delete: async () => ({ ok: false, memories: [] }),
      clear: async () => ({ ok: true, memories: [] }),
    };
  }

  const memoryApi =
    window.jarvis && window.jarvis.memory && typeof window.jarvis.memory.list === 'function'
      ? window.jarvis.memory
      : demoMemoryApi();

  function demoConversationsApi() {
    return {
      current: async () => ({ conversation: null, conversations: [] }),
      list: async () => [],
      new: async () => ({ ok: true, conversation: null }),
      load: async () => ({ ok: false, conversation: null }),
    };
  }

  const conversationsApi =
    window.jarvis &&
    window.jarvis.conversations &&
    typeof window.jarvis.conversations.current === 'function'
      ? window.jarvis.conversations
      : demoConversationsApi();

  // ---------- tools: confirmation, log and timers ----------

  let pendingToolConfirm = null;

  function closeToolConfirm(approved) {
    if (!pendingToolConfirm) return;
    const request = pendingToolConfirm;
    pendingToolConfirm = null;
    toolConfirmOverlay.hidden = true;
    toolsApi.respond({ id: request.id, approved: Boolean(approved) }).catch(function () {});
  }

  function showToolConfirm(request) {
    if (!request || !request.id) return;
    pendingToolConfirm = request;
    toolConfirmTool.textContent = request.title || request.tool || '';
    toolConfirmSummary.textContent = request.summary || '';
    toolConfirmOverlay.hidden = false;
    toolApprove.focus();
  }

  toolApprove.addEventListener('click', function () {
    closeToolConfirm(true);
  });
  toolDeny.addEventListener('click', function () {
    closeToolConfirm(false);
  });

  function playAlertSound() {
    try {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      const context = new AudioContextClass();
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(880, context.currentTime);
      oscillator.frequency.setValueAtTime(1180, context.currentTime + 0.18);
      gain.gain.setValueAtTime(0.0001, context.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.16, context.currentTime + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.55);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start();
      oscillator.stop(context.currentTime + 0.58);
      oscillator.onended = function () {
        context.close().catch(function () {});
      };
    } catch (error) {
      /* audio output may be unavailable */
    }
  }

  function onToolsEvent(event) {
    if (!event || event.type !== 'timer') return;
    const message = event.message || 'یادآوری';
    showNotice(`یادآور: ${message}`, { sticky: true });
    if (appMode === 'meeting') return;
    playAlertSound();
    enqueueSpeech(`یادآوری: ${message}`);
  }

  function toolNameLabel(name) {
    const labels = {
      get_system_info: 'اطلاعات سیستم',
      read_file: 'خواندن فایل',
      make_directory: 'ساختن پوشه',
      write_file: 'نوشتن فایل',
      delete_path: 'حذف فایل',
      open_item: 'باز کردن',
      screenshot: 'اسکرین‌شات',
      ocr_screenshot: 'OCR تصویر',
      clipboard_read: 'خواندن کلیپ‌بورد',
      clipboard_write: 'نوشتن کلیپ‌بورد',
      set_volume: 'تنظیم صدا',
      set_timer: 'تایمر',
      run_powershell: 'PowerShell',
      system_power: 'خاموش/ری‌استارت',
    };
    return labels[name] || String(name || 'ابزار');
  }

  function renderToolLog(entries) {
    toolLogList.replaceChildren();
    if (!Array.isArray(entries) || entries.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'tool-log-empty';
      empty.textContent = 'هنوز ابزاری اجرا نشده است.';
      toolLogList.append(empty);
      return;
    }
    for (const entry of entries) {
      const card = document.createElement('div');
      card.className = 'tool-log-entry';
      const top = document.createElement('div');
      top.className = 'tool-log-top';
      const name = document.createElement('span');
      name.className = 'tool-log-tool';
      name.textContent = toolNameLabel(entry.tool);
      const time = document.createElement('span');
      time.className = 'tool-log-time';
      try {
        time.textContent = new Date(entry.time).toLocaleString('fa-IR');
      } catch (error) {
        time.textContent = String(entry.time || '');
      }
      top.append(name, time);

      const badge = document.createElement('span');
      badge.className = 'tool-badge';
      badge.dataset.ok = String(Boolean(entry.ok));
      badge.textContent = entry.rejected
        ? 'رد شد'
        : entry.risk === 'high' || entry.mode === 'meeting'
          ? entry.approved
            ? entry.ok
              ? 'تأیید و اجرا شد'
              : 'تأیید شد، خطا'
            : 'بدون تأیید، اجرا نشد'
          : entry.ok
            ? 'اجرا شد'
            : 'خطا';

      const result = document.createElement('p');
      result.className = 'tool-log-result';
      result.textContent = String(entry.result || '').slice(0, 600);

      let argsText = '';
      try {
        argsText = JSON.stringify(entry.args || {});
      } catch (error) {
        argsText = '';
      }
      if (argsText && argsText !== '{}') {
        const args = document.createElement('p');
        args.className = 'tool-log-args';
        args.textContent = argsText.slice(0, 400);
        card.append(top, badge, args, result);
      } else {
        card.append(top, badge, result);
      }
      toolLogList.append(card);
    }
  }

  async function openToolLog() {
    toolLogOverlay.hidden = false;
    toolLogList.replaceChildren();
    const loading = document.createElement('p');
    loading.className = 'tool-log-empty';
    loading.textContent = 'در حال خواندن گزارش…';
    toolLogList.append(loading);
    try {
      renderToolLog(await toolsApi.log(100));
    } catch (error) {
      renderToolLog([]);
    }
  }

  toolLogOpen.addEventListener('click', openToolLog);
  toolLogClose.addEventListener('click', function () {
    toolLogOverlay.hidden = true;
  });

  try {
    toolsApi.onConfirm(showToolConfirm);
    toolsApi.onEvent(onToolsEvent);
  } catch (error) {
    /* ignore broken subscriptions */
  }

  // ---------- modes ----------

  try {
    const savedMode = localStorage.getItem(MODE_KEY);
    if (MODE_META[savedMode]) appMode = savedMode;
  } catch (error) {
    appMode = 'home';
  }

  function closeModeMenu() {
    modeMenu.hidden = true;
    modeBadge.setAttribute('aria-expanded', 'false');
  }

  function applyMode(mode, options) {
    if (!MODE_META[mode]) return;
    const opts = options || {};
    const previousMode = appMode;
    appMode = mode;
    modeLabel.textContent = MODE_META[mode].label;
    modeBadge.dataset.mode = mode;
    modeMenu.querySelectorAll('[data-mode]').forEach(function (button) {
      button.setAttribute('aria-checked', String(button.dataset.mode === mode));
    });
    document.body.dataset.mode = mode;
    if (opts.persist !== false) {
      try {
        localStorage.setItem(MODE_KEY, mode);
      } catch (error) {
        /* ignore storage errors */
      }
    }
    modeApi.set(mode).catch(function () {});
    const wasVoice = previousMode === 'voice';
    if (mode !== 'voice') {
      voicePaused = false;
      clearTimeout(voiceResumeTimer);
      stopCaptionLoop();
      if (wasVoice && (recording || starting)) stopListening({ cancel: true });
      setVoiceAnswer('');
      setVoiceCaption('');
    }

    if (mode === 'meeting') {
      if (recording || starting) stopListening({ cancel: true });
      if (pendingToolConfirm) closeToolConfirm(false);
      settings.muted = true;
      saveSettings();
      updateMute();
      stopSpeaking();
      micBtn.disabled = true;
      micBtn.title = 'در حالت جلسه میکروفون خاموش است';
      if (opts.notify) {
        showNotice('حالت جلسه: میکروفون و صدا خاموش است. پاسخ‌ها فقط متنی‌اند.', {
          sticky: true,
        });
      }
    } else {
      micBtn.disabled = false;
      micBtn.title = 'برای صحبت نگه دار (Ctrl+Alt+Space)';
      speechSuppressed = false;
      if (mode === 'home' || mode === 'voice') {
        settings.muted = false;
        saveSettings();
        updateMute();
      }
      if (mode === 'voice') {
        settings.muted = false;
        voicePaused = false;
        setVoiceAnswer('');
        setVoiceCaption('');
        setVoiceState('گوش می‌دهم…');
        maybeResumeVoice();
      } else if (opts.notify) {
        showNotice(mode === 'home' ? 'حالت خانه فعال شد.' : 'حالت کار فعال شد.');
      }
    }
    updateVoiceUi();
    refreshHeader();
  }

  modeBadge.addEventListener('click', function () {
    const opening = modeMenu.hidden;
    modeMenu.hidden = !opening;
    modeBadge.setAttribute('aria-expanded', String(opening));
    if (opening) {
      const active = modeMenu.querySelector('[data-mode="' + appMode + '"]');
      if (active) active.focus();
    }
  });

  modeMenu.addEventListener('click', function (event) {
    const button = event.target.closest('[data-mode]');
    if (!button) return;
    applyMode(button.dataset.mode);
    closeModeMenu();
    modeBadge.focus();
  });

  document.addEventListener('click', function (event) {
    if (modeMenu.hidden) return;
    if (modeMenu.contains(event.target) || modeBadge.contains(event.target)) return;
    closeModeMenu();
  });

  // ---------- conversation history ----------

  function clearChatView() {
    chat.querySelectorAll('.msg').forEach(function (message) {
      message.remove();
    });
    empty.hidden = false;
  }

  function renderConversation(conversation) {
    clearChatView();
    if (!conversation) return;
    conversationId = conversation.id || '';
    const messages = Array.isArray(conversation.messages) ? conversation.messages : [];
    for (const message of messages) {
      if (message.role !== 'user' && message.role !== 'assistant') continue;
      const element = appendMessage(message.role, message.content);
      element.classList.remove('streaming', 'typing');
    }
    empty.hidden = messages.length > 0;
    if (messages.length > 0) scrollToEnd();
  }

  async function startNewChat() {
    if (busy) cancelCurrentAnswer();
    try {
      const result = await conversationsApi.new();
      if (!result || !result.ok) {
        showNotice('ساختن گفتگوی تازه انجام نشد.');
        return;
      }
      renderConversation(result.conversation);
      historyOverlay.hidden = true;
      closeSettings();
      showNotice('گفتگوی تازه آماده است.');
      input.focus();
    } catch (error) {
      showNotice('ساختن گفتگوی تازه انجام نشد.');
    }
  }

  function renderHistory(entries) {
    historyList.replaceChildren();
    if (!Array.isArray(entries) || entries.length === 0) {
      const none = document.createElement('p');
      none.className = 'tool-log-empty';
      none.textContent = 'هنوز گفتگویی ذخیره نشده است.';
      historyList.append(none);
      return;
    }
    for (const entry of entries) {
      const card = document.createElement('div');
      card.className = 'tool-log-entry conversation-entry';
      const button = document.createElement('button');
      button.type = 'button';
      const title = document.createElement('span');
      title.className = 'tool-log-tool';
      title.textContent = entry.title || 'گفتگوی تازه';
      const meta = document.createElement('span');
      meta.className = 'tool-log-time';
      let when = '';
      try {
        when = new Date(entry.updated_at).toLocaleString('fa-IR');
      } catch (error) {
        when = '';
      }
      meta.textContent = `${when} · ${Number(entry.message_count) || 0} پیام`;
      const preview = document.createElement('p');
      preview.className = 'tool-log-result';
      preview.textContent = String(entry.preview || '').slice(0, 140);
      button.append(title, document.createElement('br'), meta);
      button.addEventListener('click', async function () {
        if (busy) cancelCurrentAnswer();
        try {
          const result = await conversationsApi.load(entry.id);
          if (!result || !result.ok) {
            showNotice('باز کردن گفتگو انجام نشد.');
            return;
          }
          renderConversation(result.conversation);
          historyOverlay.hidden = true;
          closeSettings();
          input.focus();
        } catch (error) {
          showNotice('باز کردن گفتگو انجام نشد.');
        }
      });
      card.append(button, preview);
      historyList.append(card);
    }
  }

  async function openHistory() {
    historyOverlay.hidden = false;
    historyList.replaceChildren();
    const loading = document.createElement('p');
    loading.className = 'tool-log-empty';
    loading.textContent = 'در حال خواندن گفتگوها…';
    historyList.append(loading);
    try {
      renderHistory(await conversationsApi.list());
    } catch (error) {
      renderHistory([]);
    }
  }

  async function restoreConversation() {
    try {
      const result = await conversationsApi.current();
      if (result && result.conversation) renderConversation(result.conversation);
    } catch (error) {
      /* start empty if history cannot be read */
    }
  }

  newChatBtn.addEventListener('click', startNewChat);
  conversationsNew.addEventListener('click', startNewChat);
  historyNew.addEventListener('click', startNewChat);
  conversationsOpen.addEventListener('click', openHistory);
  historyClose.addEventListener('click', function () {
    historyOverlay.hidden = true;
  });

  // ---------- memory ----------

  const MEMORY_LABELS = {
    name: 'اسم',
    favorite_apps: 'برنامه‌ی پرکاربرد',
    work_hours: 'ساعت کار',
    preference: 'ترجیح',
    note: 'یادداشت',
  };

  function renderMemory(entries) {
    memoryList.replaceChildren();
    if (!Array.isArray(entries) || entries.length === 0) {
      const none = document.createElement('p');
      none.className = 'tool-log-empty';
      none.textContent = 'هنوز چیزی یاد نگرفته‌ام.';
      memoryList.append(none);
      return;
    }
    for (const entry of entries) {
      const card = document.createElement('div');
      card.className = 'tool-log-entry';
      const top = document.createElement('div');
      top.className = 'tool-log-top';
      const label = document.createElement('span');
      label.className = 'tool-log-tool';
      label.textContent = MEMORY_LABELS[entry.key] || entry.key || 'یادداشت';
      const time = document.createElement('span');
      time.className = 'tool-log-time';
      try {
        time.textContent = new Date(entry.created_at).toLocaleDateString('fa-IR');
      } catch (error) {
        time.textContent = '';
      }
      top.append(label, time);
      const value = document.createElement('p');
      value.className = 'memory-value';
      value.textContent = entry.value;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'ghost-btn memory-delete';
      remove.textContent = 'پاک کردن';
      remove.addEventListener('click', async function () {
        remove.disabled = true;
        try {
          const result = await memoryApi.delete(entry.id);
          renderMemory(result && Array.isArray(result.memories) ? result.memories : []);
          showNotice('این مورد از حافظه پاک شد.');
        } catch (error) {
          remove.disabled = false;
          showNotice('پاک کردن این مورد انجام نشد.');
        }
      });
      card.append(top, value, remove);
      memoryList.append(card);
    }
  }

  async function openMemory() {
    memoryOverlay.hidden = false;
    memoryList.replaceChildren();
    const loading = document.createElement('p');
    loading.className = 'tool-log-empty';
    loading.textContent = 'در حال خواندن حافظه…';
    memoryList.append(loading);
    try {
      renderMemory(await memoryApi.list());
    } catch (error) {
      renderMemory([]);
    }
  }

  memoryOpen.addEventListener('click', openMemory);
  memoryClose.addEventListener('click', function () {
    memoryOverlay.hidden = true;
  });
  memoryClear.addEventListener('click', async function () {
    if (!window.confirm('همه‌ی چیزهایی که یاد گرفته‌ام پاک شود؟')) return;
    try {
      await memoryApi.clear();
      renderMemory([]);
      showNotice('حافظه پاک شد.');
    } catch (error) {
      showNotice('پاک کردن حافظه انجام نشد.');
    }
  });

  // ---------- notices ----------

  function showNotice(text, options) {
    if (!text) return;
    notice.hidden = false;
    noticeText.textContent = text;
    clearTimeout(noticeTimer);
    const sticky = options && options.sticky;
    if (!sticky) {
      noticeTimer = setTimeout(function () {
        notice.hidden = true;
      }, 9000);
    }
  }

  function hideNotice() {
    clearTimeout(noticeTimer);
    notice.hidden = true;
  }

  noticeClose.addEventListener('click', hideNotice);

  // ---------- voice list ----------

  function renderVoiceOptions() {
    voiceSelect.replaceChildren();
    if (ttsState.voices.length === 0) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = 'صدایی نصب نیست';
      voiceSelect.append(option);
      voiceSelect.disabled = true;
      return;
    }
    voiceSelect.disabled = false;
    for (const voice of ttsState.voices) {
      const option = document.createElement('option');
      option.value = voice.id;
      option.textContent = voice.label;
      voiceSelect.append(option);
    }
    if (settings.voiceId && ttsState.voices.some((voice) => voice.id === settings.voiceId)) {
      voiceSelect.value = settings.voiceId;
    } else {
      voiceSelect.value = ttsState.voices[0].id;
    }
  }

  function updateVoiceButtons() {
    voicePreview.disabled = !settings.voiceId;
    voiceHint.textContent = ttsState.voices.length
      ? `${ttsState.voices.length} صدا نصب است`
      : 'صدایی نصب نیست';
    const hasPersian = ttsState.voices.some((voice) => voice.language === 'fa');
    voiceNote.textContent = hasPersian
      ? ''
      : 'برای شنیدن پاسخ فارسی، صدای فارسی را نصب کن.';
  }

  function showVoiceGuide(guide) {
    const info = guide || ttsState.missingPersian;
    if (!info) return;
    voiceGuide.hidden = false;
    if (info.dir) voiceDir.textContent = info.dir;
    if (Array.isArray(info.files) && info.files.length > 0) {
      const codes = voiceGuide.querySelectorAll('.guide-files code');
      codes.forEach(function (code, index) {
        if (info.files[index]) code.textContent = info.files[index];
      });
    }
    voiceGuide.dataset.page = info.downloadPage || 'https://huggingface.co/rhasspy/piper-voices/tree/main/fa/fa_IR';
  }

  function updateVoiceGuide() {
    const hasPersian = ttsState.voices.some((voice) => voice.language === 'fa');
    if (hasPersian) {
      voiceGuide.hidden = true;
      return;
    }
    if (ttsState.missingPersian) showVoiceGuide(ttsState.missingPersian);
    else voiceGuide.hidden = true;
  }

  async function loadVoices() {
    try {
      const result = await ttsApi.voices();
      if (!result || !result.ok) {
        voiceNote.textContent = result?.message || 'فهرست صداها خوانده نشد.';
        return;
      }
      ttsState.voices = Array.isArray(result.voices) ? result.voices : [];
      ttsState.defaultVoice = result.defaultVoice || '';
      ttsState.voicesDir = result.voicesDir || '';
      ttsState.missingPersian = result.missingPersian || null;
      ttsState.loaded = true;

      if (!settings.voiceId || !ttsState.voices.some((voice) => voice.id === settings.voiceId)) {
        settings.voiceId = ttsState.defaultVoice || (ttsState.voices[0] ? ttsState.voices[0].id : '');
        saveSettings();
      }
      renderVoiceOptions();
      updateVoiceButtons();
      updateVoiceGuide();
    } catch (error) {
      voiceNote.textContent = 'فهرست صداها خوانده نشد.';
    }
  }

  voiceGuideOpen.addEventListener('click', function () {
    const url =
      voiceGuide.dataset.page || 'https://huggingface.co/rhasspy/piper-voices/tree/main/fa/fa_IR';
    if (window.jarvis && typeof window.jarvis.openExternal === 'function') {
      window.jarvis.openExternal(url);
    }
  });

  // ---------- brain settings ----------

  function currentBrainConfig() {
    return {
      mode: settings.brainMode === 'openai' ? 'openai' : 'ollama',
      brainMode: settings.brainMode,
      ollamaUrl: settings.ollamaUrl || DEFAULT_OLLAMA_URL,
      ollamaModel: settings.ollamaModel || DEFAULT_OLLAMA_MODEL,
      openaiBaseUrl: settings.openaiBase || DEFAULT_OPENAI_BASE,
      openaiModel: settings.openaiModel || DEFAULT_OPENAI_MODEL,
    };
  }

  function updateBrainMode() {
    const active = settings.brainMode === 'openai' ? 'local' : settings.brainMode;
    for (const button of brainModeGroup.querySelectorAll('[data-brain]')) {
      button.setAttribute('aria-checked', String(button.dataset.brain === active));
    }
    const local = active === 'local';
    ollamaFields.hidden = !local;
    openaiFields.hidden = true;
    if (geminiFields) geminiFields.hidden = local;
    brainHint.textContent = local
      ? 'Ollama محلی'
      : active === 'gemini'
        ? 'همه‌ی پرسش‌ها با Gemini'
        : 'ساده محلی، سخت با Gemini';
  }

  async function refreshGeminiStatus() {
    if (!geminiHint) return;
    try {
      const status = await window.jarvis.gemini.status();
      const hasKey = Boolean(status && status.hasKey);
      geminiHint.textContent = hasKey ? 'کلید ذخیره شده' : 'کلید ذخیره نشده';
      geminiKeyClear.hidden = !hasKey;
      if (hasKey && status.available) {
        geminiMessage.textContent = 'Gemini آماده است.';
      } else if (hasKey) {
        geminiMessage.textContent = 'کلید هست، اما اتصال Gemini در دسترس نیست. اپ بی‌صدا از مدل محلی استفاده می‌کند.';
      } else {
        geminiMessage.textContent = 'بدون کلید، جارویس فقط از مدل محلی استفاده می‌کند.';
      }
    } catch (error) {
      geminiMessage.textContent = 'وضعیت Gemini خوانده نشد.';
    }
  }

  function showBrainGuide(guide) {
    if (!guide) {
      ollamaGuide.hidden = true;
      return;
    }
    ollamaGuide.hidden = false;
    const commands = Array.isArray(guide.commands) && guide.commands.length > 0
      ? guide.commands
      : ['ollama serve', `ollama pull ${settings.ollamaModel}`];
    ollamaCommands.replaceChildren();
    for (const command of commands) {
      const code = document.createElement('code');
      code.textContent = command;
      ollamaCommands.append(code);
    }
    ollamaOpen.dataset.page = guide.downloadPage || 'https://ollama.com/download';
  }

  async function checkBrain() {
    brainCheck.disabled = true;
    brainStatus.dataset.state = 'loading';
    brainStatus.textContent = 'در حال بررسی';
    brainMessage.textContent = 'اتصال مغز را بررسی می‌کنم…';
    try {
      const result = await brainApi.check(currentBrainConfig());
      if (result && result.ok) {
        brainStatus.dataset.state = 'ready';
        brainStatus.textContent = 'آماده';
        showBrainGuide(null);
      } else {
        brainStatus.dataset.state = 'error';
        brainStatus.textContent = 'در دسترس نیست';
        showBrainGuide(result?.mode === 'openai' ? null : result?.guide);
      }
      brainMessage.textContent = result?.message || 'نتیجه‌ای برنگشت.';
    } catch (error) {
      brainStatus.dataset.state = 'error';
      brainStatus.textContent = 'خطا';
      brainMessage.textContent = 'بررسی مغز انجام نشد. دوباره تلاش کن.';
    } finally {
      brainCheck.disabled = false;
    }
  }

  async function refreshKeyStatus() {
    try {
      const status = await brainApi.keyStatus();
      const hasKey = Boolean(status && status.hasKey);
      keyHint.textContent = hasKey ? 'ذخیره شده' : 'ذخیره نشده';
      brainKeyClear.hidden = !hasKey;
      if (hasKey) {
        keyMessage.textContent = 'کلید فقط روی این کامپیوتر ذخیره شده و در لاگ چاپ نمی‌شود.';
      } else if (!keyMessage.textContent) {
        keyMessage.textContent = '';
      }
    } catch (error) {
      /* the settings panel still works without key status */
    }
  }

  brainModeGroup.addEventListener('click', function (event) {
    const button = event.target.closest('[data-brain]');
    if (!button) return;
    const mode = button.dataset.brain;
    if (!['local', 'gemini', 'hybrid'].includes(mode)) return;
    settings.brainMode = mode;
    saveSettings();
    updateBrainMode();
    refreshGeminiStatus();
    if (mode === 'local') checkBrain();
  });

  if (geminiKeySave) {
    geminiKeySave.addEventListener('click', async function () {
      const key = geminiKey.value.trim();
      if (!key) {
        geminiMessage.textContent = 'کلید Gemini را وارد کن.';
        return;
      }
      geminiKeySave.disabled = true;
      try {
        const result = await window.jarvis.gemini.saveKey(key);
        geminiKey.value = '';
        geminiMessage.textContent = result && result.ok ? 'کلید Gemini ذخیره شد.' : result?.message || 'ذخیره نشد.';
        await refreshGeminiStatus();
      } finally {
        geminiKeySave.disabled = false;
      }
    });

    geminiKeyClear.addEventListener('click', async function () {
      await window.jarvis.gemini.clearKey();
      geminiMessage.textContent = 'کلید Gemini پاک شد.';
      await refreshGeminiStatus();
    });
  }

  brainCheck.addEventListener('click', checkBrain);

  ollamaUrl.addEventListener('change', function () {
    settings.ollamaUrl = ollamaUrl.value.trim() || DEFAULT_OLLAMA_URL;
    ollamaUrl.value = settings.ollamaUrl;
    saveSettings();
  });

  ollamaModel.addEventListener('change', function () {
    settings.ollamaModel = ollamaModel.value.trim() || DEFAULT_OLLAMA_MODEL;
    ollamaModel.value = settings.ollamaModel;
    saveSettings();
  });

  openaiBase.addEventListener('change', function () {
    settings.openaiBase = openaiBase.value.trim() || DEFAULT_OPENAI_BASE;
    openaiBase.value = settings.openaiBase;
    saveSettings();
  });

  openaiModel.addEventListener('change', function () {
    settings.openaiModel = openaiModel.value.trim() || DEFAULT_OPENAI_MODEL;
    openaiModel.value = settings.openaiModel;
    saveSettings();
  });

  brainKeySave.addEventListener('click', async function () {
    const key = openaiKey.value.trim();
    if (!key) {
      keyMessage.textContent = 'کلید را وارد کن.';
      return;
    }
    brainKeySave.disabled = true;
    try {
      const result = await brainApi.saveKey(key);
      openaiKey.value = '';
      if (result && result.ok) {
        keyMessage.textContent = 'کلید ذخیره شد. فقط روی این کامپیوتر می‌ماند.';
      } else {
        keyMessage.textContent = result?.message || 'ذخیره‌ی کلید انجام نشد.';
      }
      await refreshKeyStatus();
    } finally {
      brainKeySave.disabled = false;
    }
  });

  brainKeyClear.addEventListener('click', async function () {
    try {
      await brainApi.clearKey();
      keyMessage.textContent = 'کلید پاک شد.';
      await refreshKeyStatus();
    } catch (error) {
      keyMessage.textContent = 'پاک کردن کلید انجام نشد.';
    }
  });

  ollamaOpen.addEventListener('click', function () {
    const url = ollamaOpen.dataset.page || 'https://ollama.com/download';
    if (window.jarvis && typeof window.jarvis.openExternal === 'function') {
      window.jarvis.openExternal(url);
    }
  });

  ollamaUrl.value = settings.ollamaUrl;
  ollamaModel.value = settings.ollamaModel;
  openaiBase.value = settings.openaiBase;
  openaiModel.value = settings.openaiModel;

  voicePreview.addEventListener('click', async function () {
    if (!settings.voiceId || ttsState.voices.length === 0) {
      updateVoiceGuide();
      showNotice(
        ttsState.voices.length === 0
          ? 'صدایی نصب نیست. راهنمای نصب صدا در تنظیمات است.'
          : 'اول یک صدا را از فهرست انتخاب کن.',
        { sticky: true },
      );
      return;
    }
    stopSpeaking();
    voicePreview.disabled = true;
    try {
      const result = await ttsApi.preview({ voice: settings.voiceId, rate: settings.rate });
      if (!result || !result.ok) {
        showNotice(result?.message || 'ساخت نمونه‌ی صدا انجام نشد.');
        if (result?.guide) showVoiceGuide(result.guide);
        return;
      }
      await speaker.enqueue(result.wav);
    } catch (error) {
      console.error('[jarvis-ui] voice preview failed:', error);
      showNotice('پخش نمونه‌ی صدا انجام نشد.');
    } finally {
      voicePreview.disabled = false;
    }
  });

  // ---------- speaker ----------

  function reportLevel(level) {
    if (orb) orb.setLevel(level);
    if (voiceLevelBar) {
      const width = Math.max(0, Math.min(1, level * 1.6));
      voiceLevelBar.style.transform = `scaleX(${width.toFixed(3)})`;
      voiceLevelBar.dataset.active = width > 0.04 ? 'true' : 'false';
    }
    const now = performance.now();
    if (now - levelsStamp > 100) {
      levelsStamp = now;
      orbCanvas.dataset.level = level.toFixed(3);
    }
  }

  const speaker = new window.JarvisSpeaker({
    onLevel: reportLevel,
    onState: function () {
      updateOrbMode();
      refreshHeader();
      updateSpeakStop();
    },
  });

  function isSpeaking() {
    return speechPending || speaker.active;
  }

  function updateOrbMode() {
    if (!orb) return;
    if (recording) orb.setMode('listening');
    else if (isSpeaking()) orb.setMode('speaking');
    else orb.setMode('idle');
    document.body.classList.toggle('is-speaking', isSpeaking());
  }

  function updateSpeakStop() {
    speakStop.hidden = !isSpeaking();
    if (stopAllBtn) {
      stopAllBtn.hidden = !(recording || transcribing || busy || isSpeaking());
    }
  }

  const speechQueue = [];
  let speechPumping = false;
  let speechSuppressed = false;
  let voiceGuideAnnounced = false;

  function stopSpeaking() {
    speechSuppressed = true;
    speechQueue.length = 0;
    speechPumping = false;
    speechPending = false;
    speaker.stop();
    ttsApi.stop().catch(function () {});
    updateOrbMode();
    refreshHeader();
    updateSpeakStop();
  }

  speakStop.addEventListener('click', stopSpeaking);

  function hasPersianVoice() {
    return ttsState.voices.some((voice) => voice.language === 'fa');
  }

  async function enqueueSpeech(text) {
    const sentence = String(text || '').trim();
    if (!sentence || appMode === 'meeting' || settings.muted || speechSuppressed) return;
    if (!ttsState.loaded) await loadVoices();
    if (!hasPersianVoice()) {
      if (!voiceGuideAnnounced) {
        voiceGuideAnnounced = true;
        showVoiceGuide();
        showNotice('صدای فارسی نصب نیست. راهنمای دانلود در تنظیمات است.', { sticky: true });
      }
      return;
    }
    speechQueue.push(sentence);
    pumpSpeech();
  }

  async function pumpSpeech() {
    if (speechPumping || speechQueue.length === 0 || appMode === 'meeting' || settings.muted) return;
    speechPumping = true;
    speechPending = true;
    updateOrbMode();
    refreshHeader();
    updateSpeakStop();
    const sentence = speechQueue.shift();
    try {
      const result = await ttsApi.speak({
        text: sentence,
        voice: settings.voiceId,
        rate: settings.rate,
      });
      if (!result || !result.ok) {
        speechPumping = false;
        speechPending = false;
        speechQueue.length = 0;
        showNotice(result?.message || 'خواندن پاسخ انجام نشد.');
        if (result?.guide) showVoiceGuide(result.guide);
        updateOrbMode();
        refreshHeader();
        updateSpeakStop();
      }
    } catch (error) {
      speechPumping = false;
      speechPending = false;
      speechQueue.length = 0;
      updateOrbMode();
      refreshHeader();
      updateSpeakStop();
    }
  }

  function onTtsEvent(event) {
    if (!event || appMode === 'meeting') return;
    if (event.type === 'speech-start') {
      speechPending = true;
      updateOrbMode();
      refreshHeader();
      updateSpeakStop();
    } else if (event.type === 'audio') {
      speaker.enqueue(event.wav);
    } else if (event.type === 'speech-end') {
      speechPending = false;
      speechPumping = false;
      if (speechQueue.length > 0 && !settings.muted) {
        pumpSpeech();
      } else {
        updateOrbMode();
        refreshHeader();
        updateSpeakStop();
        if (appMode === 'voice') maybeResumeVoice();
      }
    } else if (event.type === 'error') {
      speechPending = false;
      speechPumping = false;
      speechQueue.length = 0;
      speaker.stop();
      showNotice(event.message || 'خواندن پاسخ انجام نشد.');
      if (event.code === 'voice_missing') showVoiceGuide(event.guide);
      updateOrbMode();
      refreshHeader();
      updateSpeakStop();
    }
  }

  try {
    ttsApi.onEvent(onTtsEvent);
  } catch (error) {
    /* ignore broken subscriptions */
  }

  // ---------- voice assistant mode ----------

  let voicePaused = false;
  let voicePartialTimer = 0;
  let voicePartialBusy = false;
  let voiceResumeTimer = 0;

  function setVoiceCaption(text) {
    if (!voiceCaption) return;
    voiceCaption.textContent = text || '';
  }

  function setVoiceAnswer(text) {
    if (!voiceAnswer) return;
    voiceAnswer.textContent = text || '';
    voiceAnswer.hidden = !text;
  }

  function setVoiceState(text) {
    if (voiceStateLabel) voiceStateLabel.textContent = text || '';
  }

  function updateVoiceUi() {
    if (!voiceMode) return;
    voiceMode.hidden = appMode !== 'voice';
    if (appMode !== 'voice') return;
    let label = 'گوش می‌دهم…';
    if (voicePaused) label = 'موقتاً متوقف شد';
    else if (transcribing) label = 'متن را آماده می‌کنم…';
    else if (busy || brainStreaming) label = 'فکر می‌کنم…';
    else if (isSpeaking()) label = 'دارم جواب می‌دهم…';
    else if (!recording) label = 'آماده‌ام…';
    setVoiceState(label);
    voiceStopBtn.textContent = voicePaused ? 'شروع دوباره' : 'توقف موقت';
    if (voiceCut) voiceCut.textContent = busy || isSpeaking() || recording ? 'قطع' : 'گوش می‌دهم';
  }

  // One click stops the recording, the answer and the voice, in that order.
  function stopAll() {
    clearTimeout(voiceResumeTimer);
    clearTimeout(recordingTimer);
    if (recording || starting) stopListening({ cancel: true });
    cancelCurrentAnswer();
    stopSpeaking();
    setVoiceCaption('');
    updateVoiceUi();
    refreshHeader();
    if (appMode === 'voice' && !voicePaused) maybeResumeVoice();
  }

  async function screenLook() {
    if (!window.jarvis || !window.jarvis.screen) {
      showNotice('دیدن صفحه در این نسخه نیست.');
      return;
    }
    showNotice('صفحه را می‌بینم…');
    try {
      const result = await window.jarvis.screen.look();
      const text =
        result && result.ok && result.text
          ? result.text
          : (result && result.message) || 'دیدن صفحه انجام نشد.';
      hideNotice();
      if (appMode === 'voice') {
        setVoiceAnswer(text);
        enqueueSpeech(text);
      } else {
        appendMessage('assistant', text);
        enqueueSpeech(text);
      }
    } catch (error) {
      hideNotice();
      showNotice('دیدن صفحه انجام نشد.');
    }
  }

  async function pushCaptionPartial() {
    if (voicePaused || voicePartialBusy || !recording || appMode !== 'voice') return;
    if (!recorder.active) return;
    const audio = recorder.snapshotBase64(6);
    if (!audio) return;
    voicePartialBusy = true;
    try {
      const result = await speechApi.transcribePartial({ audio, language: 'fa' });
      if (recording && appMode === 'voice' && result && result.ok && result.text) {
        setVoiceCaption(result.text);
      }
    } catch (error) {
      /* captions are best effort */
    } finally {
      voicePartialBusy = false;
    }
  }

  function startCaptionLoop() {
    stopCaptionLoop();
    voicePartialTimer = setInterval(pushCaptionPartial, 2500);
  }

  function stopCaptionLoop() {
    clearInterval(voicePartialTimer);
    voicePartialTimer = 0;
    voicePartialBusy = false;
  }

  function maybeResumeVoice() {
    if (appMode !== 'voice' || voicePaused) return;
    clearTimeout(voiceResumeTimer);
    voiceResumeTimer = setTimeout(function () {
      if (appMode !== 'voice' || voicePaused) return;
      if (recording || starting || transcribing || busy || isSpeaking()) return;
      if (speechState.status !== 'ready') return;
      startListening();
    }, 600);
  }

  voiceStopBtn.addEventListener('click', function () {
    voicePaused = !voicePaused;
    clearTimeout(voiceResumeTimer);
    if (voicePaused) {
      if (recording || starting) stopListening({ cancel: true });
      stopCaptionLoop();
    } else {
      maybeResumeVoice();
    }
    updateVoiceUi();
  });

  voiceExit.addEventListener('click', function () {
    applyMode('home');
  });

  voiceCut.addEventListener('click', function () {
    if (speechState.status !== 'ready' && !voicePaused) {
      showNotice(
        speechState.status === 'error'
          ? speechState.message || 'هسته‌ی صدا آماده نیست.'
          : 'هسته‌ی صدا هنوز آماده نیست. چند لحظه صبر کن.',
      );
      return;
    }
    if (voicePaused) {
      voicePaused = false;
      updateVoiceUi();
      maybeResumeVoice();
      return;
    }
    if (!recording && !busy && !isSpeaking() && speechState.status === 'ready') {
      startListening();
      return;
    }
    stopAll();
  });

  if (voiceLook) voiceLook.addEventListener('click', screenLook);
  if (screenLookBtn) screenLookBtn.addEventListener('click', screenLook);
  if (stopAllBtn) stopAllBtn.addEventListener('click', stopAll);
  if (micRefresh) {
    micRefresh.addEventListener('click', function () {
      Promise.resolve(refreshMics()).catch(function (error) {
        console.error('[jarvis-ui] mic refresh failed:', error);
        showNotice('خواندن فهرست میکروفون‌ها انجام نشد.');
      });
    });
  }

  // ---------- header and speech state ----------

  function refreshHeader() {
    if (recording) {
      stateLabel.textContent = 'در حال شنیدن';
      stageNote.textContent = 'گوش می‌دهم…';
      return;
    }
    if (transcribing) {
      stateLabel.textContent = 'در حال تبدیل';
      stageNote.textContent = 'متن را آماده می‌کنم…';
      return;
    }
    if (isSpeaking()) {
      stateLabel.textContent = 'در حال صحبت';
      stageNote.textContent = 'دارم می‌خوانم…';
      return;
    }
    if (brainStreaming) {
      stateLabel.textContent = brainText ? 'در حال نوشتن' : 'در حال فکر کردن';
      stageNote.textContent = brainText ? 'دارم جواب را می‌نویسم…' : 'دارم فکر می‌کنم…';
      return;
    }
    if (readyText) {
      stateLabel.textContent = 'متن آماده است';
      stageNote.textContent = 'بررسی کن و بفرست.';
      return;
    }
    stageNote.textContent = 'در خدمتم، رادمن';
    if (speechState.status === 'ready') stateLabel.textContent = 'آماده';
    else if (speechState.status === 'error') stateLabel.textContent = 'خطای صدا';
    else stateLabel.textContent = 'صدا آماده می‌شود';
  }

  function applySpeechState(next) {
    if (!next) return;
    const wasError = speechState.status === 'error';
    Object.assign(speechState, next);

    const labels = {
      starting: 'در حال آماده‌سازی',
      loading: 'در حال آماده‌سازی',
      ready: 'آماده',
      error: 'خطا',
    };
    speechStatus.dataset.state = speechState.status;
    speechStatus.textContent = labels[speechState.status] || 'در حال آماده‌سازی';
    speechMessage.textContent =
      speechState.status === 'ready'
        ? `مدل ${speechState.modelSize === 'medium' ? 'متوسط' : 'کوچک'} روی این کامپیوتر آماده است.`
        : speechState.message || 'مدل صوتی در حال آماده‌سازی است…';
    speechRetry.hidden = speechState.status !== 'error';
    hotkeyNote.textContent = speechState.hotkeys
      ? ''
      : 'میان‌بر سراسری در این سیستم فعال نشد. از دکمه‌ی میکروفون استفاده کن.';

    if (speechState.status === 'error' && !wasError) {
      showNotice(speechState.message || 'هسته‌ی صدا آماده نیست.', { sticky: true });
    }
    if (speechState.status === 'ready' && wasError) hideNotice();
    if (speechState.status === 'ready' && !ttsState.loaded) loadVoices();
    if (speechState.status === 'ready') maybeResumeVoice();

    updateVoiceUi();
    refreshHeader();
  }

  speechRetry.addEventListener('click', async function () {
    speechRetry.disabled = true;
    try {
      const next = await speechApi.retry();
      if (next) applySpeechState(next);
      ttsState.loaded = false;
      await loadVoices();
    } finally {
      speechRetry.disabled = false;
    }
  });

  // ---------- microphone ----------

  const recorder = new window.MicRecorder({
    onLevel: reportLevel,
    onError: function (error) {
      showNotice(error?.message || 'خطای میکروفون.');
    },
    onSilence: function () {
      if (recording) stopListening();
    },
  });

  function micErrorMessage(error) {
    const name = error && error.name;
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      return 'دسترسی به میکروفون داده نشد. در تنظیمات ویندوز اجازه‌ی میکروفون را روشن کن.';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return 'میکروفونی پیدا نشد. یک میکروفون وصل کن.';
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return 'میکروفون در دسترس نیست. شاید اپ دیگری از آن استفاده می‌کند.';
    }
    return error?.message || 'ضبط صدا شروع نشد. دوباره تلاش کن.';
  }

  function setListeningUi(active) {
    document.body.classList.toggle('is-listening', active);
    micBtn.setAttribute('aria-pressed', String(active));
    micBtn.classList.toggle('is-active', active);
    updateOrbMode();
    refreshHeader();
    updateSpeakStop();
  }

  async function startRecording() {
    recorder.setVad({ enabled: settings.autoStop, silenceMs: settings.silenceMs });
    await recorder.start(settings.micId);
    startCaptionLoop();
  }

  async function startListening() {
    if (recording || starting || transcribing) return;
    if (appMode === 'meeting') {
      showNotice('در حالت جلسه میکروفون خاموش است. برای صحبت، حالت را عوض کن.', {
        sticky: true,
      });
      return;
    }
    if (speechState.status !== 'ready') {
      showNotice(
        speechState.status === 'error'
          ? speechState.message || 'هسته‌ی صدا آماده نیست.'
          : 'هسته‌ی صدا هنوز آماده نیست. چند لحظه صبر کن.',
      );
      return;
    }

    if (isSpeaking()) stopSpeaking();
    hideNotice();
    if (!settingsPanel.hidden) closeSettings();
    starting = true;
    startOutcome = null;
    try {
      await startRecording();
    } catch (error) {
      if (error && error.name === 'OverconstrainedError' && settings.micId) {
        settings.micId = '';
        saveSettings();
        try {
          await startRecording();
        } catch (secondError) {
          starting = false;
          showNotice(micErrorMessage(secondError));
          return;
        }
      } else {
        starting = false;
        showNotice(micErrorMessage(error));
        return;
      }
    }
    starting = false;

    // Keep the button in line with the real recorder, not with a flag.
    if (!recorder.active) {
      recording = false;
      setListeningUi(false);
      showNotice('ضبط صدا شروع نشد. میکروفون را بررسی کن و دوباره تلاش کن.');
      return;
    }

    // The mode can change while the permission prompt is open. Close the
    // microphone instead of starting a meeting recording.
    if (appMode === 'meeting') {
      startOutcome = null;
      try {
        await recorder.stop({ cancel: true });
      } catch (error) {
        /* the stream is already closed */
      }
      setListeningUi(false);
      showNotice('حالت جلسه فعال شد؛ میکروفون بسته شد.');
      return;
    }

    // The key or button may have been released while the microphone started.
    if (startOutcome) {
      const outcome = startOutcome;
      startOutcome = null;
      recording = true;
      stopListening({ cancel: outcome === 'cancel' });
      return;
    }

    recording = true;
    readyText = false;
    setListeningUi(true);
    if (appMode === 'voice') {
      setVoiceAnswer('');
      setVoiceCaption('');
    }
    clearTimeout(recordingTimer);
    recordingTimer = setTimeout(function () {
      stopListening();
    }, MAX_RECORDING_MS);
  }

  async function stopListening(options) {
    const cancel = Boolean(options && options.cancel);
    if (starting) {
      startOutcome = cancel ? 'cancel' : 'stop';
      return;
    }
    if (!recording) return;
    recording = false;
    clearTimeout(recordingTimer);
    stopCaptionLoop();
    setListeningUi(false);
    if (orb) orb.setLevel(0);
    orbCanvas.dataset.level = '0';

    let result = null;
    try {
      result = await recorder.stop({ cancel });
    } catch (error) {
      showNotice('ضبط صدا به‌درستی بسته نشد.');
      return;
    }

    if (cancel) {
      showNotice('ضبط لغو شد.');
      refreshHeader();
      return;
    }

    if (!result || result.duration < 0.4) {
      if (appMode !== 'voice') showNotice('ضبط خیلی کوتاه بود. دوباره نگه دار و بگو.');
      refreshHeader();
      maybeResumeVoice();
      return;
    }

    transcribing = true;
    refreshHeader();
    updateSpeakStop();
    try {
      const response = await speechApi.transcribe({
        audio: window.MicAudio.pcmToBase64(result.pcm),
        language: 'fa',
      });
      if (!response || !response.ok) {
        if (appMode === 'voice') {
          setVoiceCaption('');
          setVoiceState('دوباره تلاش می‌کنم…');
          return;
        }
        showNotice(response?.message || 'تبدیل صدا به متن انجام نشد. دوباره تلاش کن.');
        return;
      }
      const text = String(response.text || '').trim();
      if (!text) {
        if (appMode === 'voice') {
          setVoiceCaption('');
          setVoiceState('صحبتی نشنیدم؛ گوش می‌دهم…');
          return;
        }
        showNotice('صحبتی شنیده نشد. واضح‌تر بگو.');
        return;
      }
      if (appMode === 'voice') {
        setVoiceCaption(text);
        sendText(text);
        return;
      }
      input.value = text;
      input.focus();
      input.setSelectionRange(text.length, text.length);
      readyText = true;
    } catch (error) {
      if (appMode !== 'voice') {
        showNotice(error?.message || 'تبدیل صدا به متن انجام نشد. دوباره تلاش کن.');
      }
    } finally {
      transcribing = false;
      refreshHeader();
      updateSpeakStop();
      maybeResumeVoice();
    }
  }

  function onSpeechEvent(event) {
    if (!event) return;
    if (event.type === 'state') {
      applySpeechState(event.state);
    } else if (event.type === 'ptt-start') {
      startListening();
    } else if (event.type === 'ptt-stop') {
      stopListening();
    } else if (event.type === 'ptt-cancel') {
      stopListening({ cancel: true });
    }
  }

  try {
    speechApi.onEvent(onSpeechEvent);
  } catch (error) {
    /* ignore broken subscriptions */
  }

  speechApi.getState().then(applySpeechState).catch(function () {});
  speechApi.configure({ modelSize: settings.modelSize }).catch(function () {});
  loadVoices();

  micBtn.addEventListener('pointerdown', function (event) {
    event.preventDefault();
    if (recording) {
      stopListening();
      return;
    }
    startListening();
  });
  window.addEventListener('pointerup', function () {
    if (recording && !settings.autoStop) stopListening();
  });
  micBtn.addEventListener('pointercancel', function () {
    stopListening({ cancel: true });
  });
  micBtn.addEventListener('keydown', function (event) {
    if ((event.code === 'Space' || event.code === 'Enter') && !event.repeat) {
      event.preventDefault();
      startListening();
    }
  });
  micBtn.addEventListener('keyup', function (event) {
    if (event.code === 'Space' || event.code === 'Enter') {
      event.preventDefault();
      stopListening();
    }
  });
  micBtn.addEventListener('contextmenu', function (event) {
    event.preventDefault();
  });

  document.addEventListener('keydown', function (event) {
    if (!modeMenu.hidden && event.key === 'Escape') {
      event.preventDefault();
      closeModeMenu();
      modeBadge.focus();
      return;
    }
    if (!toolConfirmOverlay.hidden) {
      if (event.key === 'Enter') {
        event.preventDefault();
        closeToolConfirm(true);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        closeToolConfirm(false);
      }
      return;
    }
    if (!toolLogOverlay.hidden) {
      if (event.key === 'Escape') {
        event.preventDefault();
        toolLogOverlay.hidden = true;
      }
      return;
    }
    if (!historyOverlay.hidden) {
      if (event.key === 'Escape') {
        event.preventDefault();
        historyOverlay.hidden = true;
      }
      return;
    }
    if (!memoryOverlay.hidden) {
      if (event.key === 'Escape') {
        event.preventDefault();
        memoryOverlay.hidden = true;
      }
      return;
    }
    if (event.key !== 'Escape') return;
    if (isSpeaking()) {
      stopSpeaking();
      return;
    }
    if (busy) {
      cancelCurrentAnswer();
      return;
    }
    if (!settingsPanel.hidden) closeSettings();
  });

  input.addEventListener('input', function () {
    readyText = false;
    refreshHeader();
  });

  // ---------- chat ----------

  let busy = false;
  let brainStreaming = false;
  let brainText = '';
  let currentAnswer = null;
  let activeRequestId = null;
  let answerWatchdog = 0;

  // اگر هیچ رویدادی از مغز نیاید، دکمه‌ی ارسال برای همیشه قفل نماند.
  function armAnswerWatchdog() {
    clearTimeout(answerWatchdog);
    answerWatchdog = setTimeout(function () {
      answerWatchdog = 0;
      if (!busy) return;
      brainApi.stop().catch(function () {});
      if (currentAnswer) {
        currentAnswer.classList.remove('typing', 'streaming');
        if (!brainText.trim()) currentAnswer.remove();
      }
      stopSpeaking();
      finishAnswer();
      showNotice('پاسخ نیامد. دوباره بفرست یا مغز را در تنظیمات بررسی کن.', { sticky: true });
    }, 120000);
  }

  function scrollToEnd() {
    chat.scrollTo({ top: chat.scrollHeight, behavior: 'smooth' });
  }

  function appendMessage(role, text) {
    empty.hidden = true;
    const element = document.createElement('div');
    element.className = `msg ${role}`;
    element.dataset.role = role;
    element.dir = 'auto';
    element.textContent = text;
    chat.appendChild(element);
    scrollToEnd();
    return element;
  }

  function appendTyping() {
    empty.hidden = true;
    const element = document.createElement('div');
    element.className = 'msg assistant typing';
    element.dataset.role = 'typing';
    element.setAttribute('aria-label', 'جارویس در حال نوشتن است');
    element.innerHTML = '<span></span><span></span><span></span>';
    chat.appendChild(element);
    scrollToEnd();
    return element;
  }

  function finishAnswer() {
    busy = false;
    brainStreaming = false;
    activeRequestId = null;
    clearTimeout(answerWatchdog);
    answerWatchdog = 0;
    cancelAnswer.hidden = true;
    form.classList.remove('is-busy');
    currentAnswer = null;
    updateVoiceUi();
    updateSpeakStop();
    refreshHeader();
    if (appMode !== 'voice') input.focus();
    maybeResumeVoice();
  }

  function cancelCurrentAnswer() {
    if (!busy) return;
    if (pendingToolConfirm) closeToolConfirm(false);
    brainApi.stop().catch(function () {});
    if (currentAnswer) {
      currentAnswer.classList.remove('typing', 'streaming');
      if (!brainText.trim()) currentAnswer.remove();
    }
    stopSpeaking();
    finishAnswer();
  }

  cancelAnswer.addEventListener('click', cancelCurrentAnswer);

  function onBrainEvent(event) {
    if (!event || !busy) return;
    if (event.type === 'delta') {
      brainText += String(event.text || '');
      if (currentAnswer) {
        if (currentAnswer.classList.contains('typing')) {
          currentAnswer.classList.remove('typing');
          currentAnswer.replaceChildren();
        }
        currentAnswer.textContent = brainText;
        currentAnswer.classList.add('streaming');
        scrollToEnd();
      }
      refreshHeader();
    } else if (event.type === 'sentence') {
      enqueueSpeech(event.text);
    } else if (event.type === 'replace') {
      brainText = String(event.text || '');
      if (currentAnswer) {
        currentAnswer.classList.remove('typing', 'streaming');
        currentAnswer.textContent = brainText;
      }
      if (appMode === 'voice') setVoiceAnswer(brainText);
    } else if (event.type === 'done') {
      const answer = String(event.text || brainText || '').trim();
      if (currentAnswer) {
        currentAnswer.classList.remove('typing', 'streaming');
        currentAnswer.textContent = answer || 'پاسخی از مغز نرسید. دوباره تلاش کن.';
      }
      if (appMode === 'voice') setVoiceAnswer(answer);
      finishAnswer();
    } else if (event.type === 'stopped') {
      if (currentAnswer) {
        currentAnswer.classList.remove('typing', 'streaming');
        if (brainText.trim()) currentAnswer.textContent = brainText;
        else currentAnswer.remove();
      }
      finishAnswer();
    } else if (event.type === 'error') {
      const message = event.message || 'ارتباط با مغز برقرار نشد. دوباره تلاش کن.';
      if (currentAnswer) {
        currentAnswer.classList.remove('typing', 'streaming');
        currentAnswer.textContent = brainText.trim() || message;
      }
      if (event.guide) showBrainGuide(event.guide);
      stopSpeaking();
      showNotice(message, { sticky: true });
      finishAnswer();
    }
  }

  try {
    brainApi.onEvent(onBrainEvent);
  } catch (error) {
    /* ignore broken subscriptions */
  }

  async function sendText(rawText) {
    const text = String(rawText || '').trim();
    if (!text || busy) return false;

    busy = true;
    brainStreaming = true;
    armAnswerWatchdog();
    speechSuppressed = false;
    brainText = '';
    activeRequestId = null;
    form.classList.add('is-busy');
    cancelAnswer.hidden = false;
    input.value = '';
    readyText = false;
    appendMessage('user', text);
    const typing = appendTyping();
    currentAnswer = typing;
    refreshHeader();
    updateSpeakStop();

    try {
      const result = await brainApi.ask({
        text,
        config: currentBrainConfig(),
        appMode,
      });
      if (!result || !result.ok) {
        typing.remove();
        currentAnswer = null;
        showNotice(result?.message || 'ارتباط با مغز برقرار نشد. دوباره تلاش کن.', {
          sticky: true,
        });
        finishAnswer();
        return false;
      }
      activeRequestId = result.id;
      if (!busy) brainApi.stop();
      return true;
    } catch (error) {
      typing.remove();
      currentAnswer = null;
      showNotice('ارتباط با مغز برقرار نشد. دوباره تلاش کن.', { sticky: true });
      finishAnswer();
      return false;
    }
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    if (!input.value.trim() || busy) return;
    sendText(input.value);
  });

  applyMode(appMode, { persist: false, notify: false });
  restoreConversation();
  refreshKeyStatus().catch(function () {});
  if (settings.brainMode === 'local') setTimeout(checkBrain, 500);
  refreshHeader();
  updateSpeakStop();
  document.body.dataset.ready = 'true';
})();
