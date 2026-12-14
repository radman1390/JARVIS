'use strict';

const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const WebSocket = require('ws');

const MODEL_SIZES = Object.freeze(['small', 'medium']);
const DEFAULT_MODEL = 'medium';

const MESSAGES = {
  starting: 'هسته‌ی صدا در حال روشن شدن است…',
  loading: 'مدل صوتی در حال آماده‌سازی است…',
  noPython: 'پایتون پیدا نشد. برای کار صدا Python 3.10 یا بالاتر را نصب کن.',
  noCore: 'فایل‌های هسته‌ی صدا پیدا نشدند.',
  missingDeps: 'کتابخانه‌های هسته‌ی صدا نصب نیستند. راهنمای نصب را ببین.',
  offlineModel: 'مدل صوتی روی این کامپیوتر نیست. برای بار اول به اینترنت وصل شو.',
  crashed: 'هسته‌ی صدا متوقف شد. دوباره تلاش کن.',
  timeout: 'هسته‌ی صدا پاسخ نداد. دوباره تلاش کن.',
  ready: '',
};

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function resolvePython(coreDir, platform = process.platform) {
  const override = process.env.JARVIS_PYTHON;
  if (override) return { command: override, args: [] };

  const venv =
    platform === 'win32'
      ? path.join(coreDir, '.venv', 'Scripts', 'python.exe')
      : path.join(coreDir, '.venv', 'bin', 'python');
  if (fs.existsSync(venv)) return { command: venv, args: [] };

  if (platform === 'win32') {
    return { command: 'py', args: ['-3'] };
  }
  return { command: 'python3', args: [] };
}

function friendlyFailure(stderr) {
  const text = String(stderr || '');
  if (/ModuleNotFoundError|No module named/i.test(text)) {
    return { message: MESSAGES.missingDeps, detail: text.slice(-600) };
  }
  if (/No such file or directory|ENOENT/i.test(text)) {
    return { message: MESSAGES.noPython, detail: text.slice(-600) };
  }
  return { message: MESSAGES.crashed, detail: text.slice(-600) };
}

class SpeechCore extends EventEmitter {
  constructor({ appRoot, userDataDir, modelsDir, voicesDir }) {
    super();
    this.coreDir = path.join(appRoot, 'jarvis-core');
    this.modelsDir = modelsDir || path.join(userDataDir, 'models');
    this.voicesDir = voicesDir || path.join(userDataDir, 'voices');
    this.logFile = path.join(userDataDir, 'logs', 'speech-core.log');
    this.state = {
      status: 'starting',
      modelSize: DEFAULT_MODEL,
      message: MESSAGES.starting,
      hotkeys: false,
    };
    this.child = null;
    this.ws = null;
    this.pending = new Map();
    this.loadChain = Promise.resolve();
    this.connected = false;
    this.stopping = false;
    this.desiredModel = DEFAULT_MODEL;
    this.port = null;
    this.token = null;
    this.logStream = null;
    this.stderrTail = '';
    this.requestId = 0;
    this.currentSpeechId = null;
  }

  getState() {
    return { ...this.state };
  }

  setState(patch) {
    this.state = { ...this.state, ...patch };
    this.emit('state', this.getState());
  }

  async start() {
    if (this.child && this.connected) return this.getState();
    this.stopping = false;
    this.setState({ status: 'starting', message: MESSAGES.starting });
    await this._spawn();
    return this.getState();
  }

  setModel(size) {
    this.desiredModel = MODEL_SIZES.includes(size) ? size : DEFAULT_MODEL;
    if (this.connected) this._loadDesired();
    return this.getState();
  }

  async retry() {
    await this.stop({ keepState: true });
    try {
      await this.start();
    } catch (error) {
      this.setState({
        status: 'error',
        message: error.userMessage || MESSAGES.crashed,
        detail: error.detail || String(error.message || error),
      });
    }
    return this.getState();
  }

  async _spawn() {
    fs.mkdirSync(this.modelsDir, { recursive: true });
    fs.mkdirSync(this.voicesDir, { recursive: true });
    fs.mkdirSync(path.dirname(this.logFile), { recursive: true });

    const script = path.join(this.coreDir, 'server.py');
    if (!fs.existsSync(script)) {
      this.setState({ status: 'error', message: MESSAGES.noCore, detail: script });
      return;
    }

    this.port = await getFreePort();
    this.token = crypto.randomBytes(16).toString('hex');
    const python = resolvePython(this.coreDir);
    this.logStream = fs.createWriteStream(this.logFile, { flags: 'a' });
    this._log(`\n--- core start ${new Date().toISOString()} (${python.command}) ---\n`);
    this.stderrTail = '';

    const child = spawn(
      python.command,
      [
        ...python.args,
        '-u',
        script,
        '--host',
        '127.0.0.1',
        '--port',
        String(this.port),
        '--token',
        this.token,
        '--models-dir',
        this.modelsDir,
        '--voices-dir',
        this.voicesDir,
      ],
      {
        cwd: this.coreDir,
        env: {
          ...process.env,
          PYTHONUNBUFFERED: '1',
          JARVIS_MODELS_DIR: this.modelsDir,
        },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );

    this.child = child;

    child.stdout.on('data', (chunk) => this._log(chunk.toString()));
    child.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      this.stderrTail = `${this.stderrTail}${text}`.slice(-4000);
      this._log(text);
    });

    child.on('error', (error) => {
      this.child = null;
      const message = error.code === 'ENOENT' ? MESSAGES.noPython : MESSAGES.crashed;
      this.setState({ status: 'error', message, detail: error.message });
    });

    child.on('exit', (code, signal) => {
      this.child = null;
      this._closeSocket();
      if (this.stopping) return;
      const failure = friendlyFailure(this.stderrTail);
      this.setState({
        status: 'error',
        message: failure.message,
        detail: failure.detail || `exit ${code} ${signal || ''}`.trim(),
      });
    });

    try {
      await this._connectWithRetry(25000);
    } catch (error) {
      this._closeSocket();
      const failure = friendlyFailure(this.stderrTail);
      this.setState({
        status: 'error',
        message: failure.message === MESSAGES.crashed ? MESSAGES.timeout : failure.message,
        detail: failure.detail,
      });
      return;
    }

    this._loadDesired();
  }

  async _connectWithRetry(timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    let lastError = null;
    while (Date.now() < deadline && !this.stopping) {
      try {
        await this._connect();
        return;
      } catch (error) {
        lastError = error;
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
    }
    throw lastError || new Error('timeout');
  }

  _connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${this.port}/?token=${this.token}`, {
        maxPayload: 16 * 1024 * 1024,
      });
      const timer = setTimeout(() => {
        ws.terminate();
        reject(new Error('connect timeout'));
      }, 3000);

      ws.once('open', () => {
        clearTimeout(timer);
        this.ws = ws;
        this.connected = true;
        this._attachSocket(ws);
        resolve();
      });
      ws.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
  }

  _attachSocket(ws) {
    ws.on('message', (data) => {
      let message;
      try {
        message = JSON.parse(data.toString());
      } catch (error) {
        return;
      }
      if (
        message.id &&
        this.currentSpeechId &&
        message.id === this.currentSpeechId &&
        ['speech-start', 'audio', 'speech-end', 'error'].includes(message.type)
      ) {
        if (message.type === 'speech-end' || message.type === 'error') {
          this.currentSpeechId = null;
        }
        this.emit('tts', message);
        return;
      }

      const pending = this.pending.get(message.id);
      if (pending) {
        this.pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.type === 'error') {
          const error = new Error(message.message || MESSAGES.crashed);
          error.code = message.code;
          error.userMessage = message.code === 'model' ? MESSAGES.offlineModel : message.message;
          error.detail = message.detail || '';
          error.guide = message.guide || null;
          pending.reject(error);
        } else {
          pending.resolve(message);
        }
      }
    });

    ws.on('close', () => {
      this.connected = false;
      this.ws = null;
      if (this.currentSpeechId) {
        this.currentSpeechId = null;
        this.emit('tts', { type: 'error', code: 'core_closed', message: MESSAGES.crashed });
      }
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error(MESSAGES.crashed));
      }
      this.pending.clear();
    });

    ws.on('error', () => {
      /* close handler reports the state */
    });
  }

  _request(type, payload, timeoutMs) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      const error = new Error(MESSAGES.crashed);
      error.userMessage = MESSAGES.crashed;
      return Promise.reject(error);
    }
    const id = `r${++this.requestId}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        const error = new Error(MESSAGES.timeout);
        error.userMessage = MESSAGES.timeout;
        reject(error);
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, type, ...payload }));
    });
  }

  _loadDesired() {
    this.loadChain = this.loadChain
      .catch(() => {})
      .then(() => this._loadLoop());
    return this.loadChain;
  }

  async _loadLoop() {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const size = this.desiredModel;
      if (this.state.status === 'ready' && this.state.modelSize === size) return;
      this.setState({ status: 'loading', modelSize: size, message: MESSAGES.loading });
      try {
        await this._request('load', { model: size }, 900000);
        this.setState({ status: 'ready', modelSize: size, message: '', detail: '' });
        if (this.desiredModel === size) return;
      } catch (error) {
        this.setState({
          status: 'error',
          modelSize: size,
          message: error.userMessage || MESSAGES.offlineModel,
          detail: error.detail || '',
        });
        return;
      }
    }
  }

  async listVoices() {
    const result = await this._request('tts-voices', {}, 30000);
    return {
      voices: result.voices || [],
      defaultVoice: result.defaultVoice || '',
      missingPersian: result.missingPersian || null,
      voicesDir: result.voicesDir || this.voicesDir,
    };
  }

  async previewVoice(voice, rate) {
    const result = await this._request('tts-preview', { voice, rate }, 120000);
    return {
      wav: result.wav,
      sampleRate: result.sampleRate,
      voice: result.voice,
    };
  }

  async speak(text, { voice, rate } = {}) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      const error = new Error(MESSAGES.crashed);
      error.userMessage = MESSAGES.crashed;
      throw error;
    }
    const id = `tts-${Date.now()}-${++this.requestId}`;
    this.currentSpeechId = id;
    this.ws.send(
      JSON.stringify({
        id,
        type: 'speak',
        text: String(text || ''),
        voice: voice || '',
        rate: Number(rate) || 1,
      }),
    );
    return id;
  }

  stopSpeaking() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'tts-stop', id: this.currentSpeechId || undefined }));
    }
    this.currentSpeechId = null;
    return true;
  }

  async transcribe(audioBase64, language = 'fa') {
    if (this.state.status !== 'ready') {
      const error = new Error(this.state.message || MESSAGES.loading);
      error.userMessage = error.message;
      throw error;
    }
    const result = await this._request(
      'transcribe',
      { audio: audioBase64, language: language || 'fa' },
      240000,
    );
    return {
      text: result.text,
      language: result.language,
      duration: result.duration,
    };
  }

  // A short caption of the audio heard so far. Never waits for the model.
  async transcribePartial(audioBase64, language = 'fa') {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || this.state.status !== 'ready') {
      return { text: '', busy: false };
    }
    try {
      const result = await this._request(
        'transcribe-partial',
        { audio: audioBase64, language: language || 'fa' },
        25000,
      );
      return { text: String(result.text || ''), busy: Boolean(result.busy) };
    } catch (error) {
      return { text: '', busy: false };
    }
  }

  async stop({ keepState = false } = {}) {
    this.stopping = true;
    this.currentSpeechId = null;
    this._closeSocket();
    const child = this.child;
    this.child = null;
    if (child) {
      try {
        child.kill('SIGTERM');
      } catch (error) {
        /* ignore */
      }
    }
    if (this.logStream) {
      try {
        this.logStream.end();
      } catch (error) {
        /* ignore */
      }
      this.logStream = null;
    }
    if (!keepState) {
      this.setState({ status: 'starting', message: MESSAGES.starting });
    }
  }

  _closeSocket() {
    this.connected = false;
    if (this.ws) {
      try {
        this.ws.removeAllListeners();
        this.ws.close();
      } catch (error) {
        /* ignore */
      }
      this.ws = null;
    }
  }

  _log(text) {
    this.logStream?.write(text);
  }
}

module.exports = {
  SpeechCore,
  MODEL_SIZES,
  DEFAULT_MODEL,
  MESSAGES,
  getFreePort,
  resolvePython,
  friendlyFailure,
};
