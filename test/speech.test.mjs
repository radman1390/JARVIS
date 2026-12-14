// End-to-end test of the speech path: WAV audio -> WebSocket -> faster-whisper text.
// There is no real microphone in the cloud container, so the test feeds a WAV file.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const WebSocket = require('ws');

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(testDir, '..');
const coreDir = path.join(root, 'jarvis-core');
const modelsDir = path.join(coreDir, 'models');
const token = 'local-test-token';
const modelSize = process.env.JARVIS_TEST_MODEL || 'small';

const venvPython =
  process.platform === 'win32'
    ? path.join(coreDir, '.venv', 'Scripts', 'python.exe')
    : path.join(coreDir, '.venv', 'bin', 'python');
const python = process.env.JARVIS_PYTHON || (fs.existsSync(venvPython) ? venvPython : process.platform === 'win32' ? 'py' : 'python3');

function loadWav(file) {
  const buffer = fs.readFileSync(file);
  assert.equal(buffer.toString('ascii', 0, 4), 'RIFF', `${file} is not a WAV file`);
  const dataIndex = buffer.indexOf(Buffer.from('data'));
  assert.ok(dataIndex > 0, 'WAV data chunk not found');
  const sampleRate = buffer.readUInt32LE(24);
  const channels = buffer.readUInt16LE(22);
  const bits = buffer.readUInt16LE(34);
  const size = buffer.readUInt32LE(dataIndex + 4);
  assert.equal(sampleRate, 16000, 'fixture must be 16 kHz');
  assert.equal(channels, 1, 'fixture must be mono');
  assert.equal(bits, 16, 'fixture must be 16-bit');
  return buffer.subarray(dataIndex + 8, dataIndex + 8 + size);
}

function normalize(text) {
  return String(text)
    .replace(/[.،؟!,:;«»"']/g, ' ')
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/\s+/g, ' ')
    .trim();
}

function startCore() {
  const child = spawn(
    python,
    ['-u', 'server.py', '--port', '0', '--token', token, '--models-dir', modelsDir],
    {
      cwd: coreDir,
      env: { ...process.env, PYTHONUNBUFFERED: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
    if (process.env.JARVIS_TEST_VERBOSE) process.stderr.write(chunk);
  });

  const ready = new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => reject(new Error(`core did not start: ${stderr.slice(-800)}`)), 30000);
    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString();
      for (const line of buffer.split('\n')) {
        if (!line.trim()) continue;
        try {
          const event = JSON.parse(line);
          if (event.event === 'listening') {
            clearTimeout(timer);
            resolve(event.port);
          }
        } catch {
          /* regular log line */
        }
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`core exited (${code}): ${stderr.slice(-800)}`));
    });
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });

  return { child, ready, getStderr: () => stderr };
}

function connect(port, useToken = token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${useToken}`);
    const timer = setTimeout(() => reject(new Error('WebSocket connect timeout')), 5000);
    ws.once('open', () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function createClient(ws) {
  let nextId = 0;
  const pending = new Map();

  ws.on('message', (data) => {
    const message = JSON.parse(data.toString());
    if (message.id && pending.has(message.id)) {
      const { resolve, timer } = pending.get(message.id);
      pending.delete(message.id);
      clearTimeout(timer);
      resolve(message);
    }
  });

  function request(type, payload, timeoutMs) {
    const id = `t${++nextId}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`no answer for ${type}`));
      }, timeoutMs);
      pending.set(id, { resolve, timer });
      ws.send(JSON.stringify({ id, type, ...payload }));
    });
  }

  return { request };
}

const faAudio = loadWav(path.join(testDir, 'fixtures', 'fa-sample.wav'));
const enAudio = loadWav(path.join(testDir, 'fixtures', 'en-sample.wav'));
console.log(`speech test: model=${modelSize}, fa audio=${(faAudio.length / 2 / 16000).toFixed(1)}s, en audio=${(enAudio.length / 2 / 16000).toFixed(1)}s`);

const core = startCore();
let ws = null;
let exitCode = 0;

try {
  const port = await core.ready;
  console.log(`speech core listening on 127.0.0.1:${port}`);

  // A wrong token must be rejected.
  const unauthorized = new WebSocket(`ws://127.0.0.1:${port}/?token=wrong`);
  const closeCode = await new Promise((resolve, reject) => {
    unauthorized.once('close', (code) => resolve(code));
    unauthorized.once('error', reject);
  });
  assert.equal(closeCode, 1008, 'wrong token must close the socket');
  console.log('PASS  unauthorized client rejected');

  ws = await connect(port);
  const client = createClient(ws);

  const load = await client.request('load', { model: modelSize }, 900000);
  assert.equal(load.type, 'ready', `model load failed: ${load.message || ''}`);
  console.log(`PASS  model ${load.model} loaded in ${load.load_seconds}s`);

  const started = Date.now();
  const fa = await client.request('transcribe', { audio: faAudio.toString('base64'), language: 'auto' }, 300000);
  assert.equal(fa.type, 'transcript', `transcription failed: ${fa.message || ''}`);
  const faText = normalize(fa.text);
  console.log(`  fa transcript: "${fa.text}" (${fa.language}, ${fa.duration}s)`);
  assert.ok(faText.length > 5, 'Persian transcript is empty');
  const faHits = ['سلام', 'راد', 'آزمایش', 'ازمایش', 'صوت', 'سوط', 'جار', 'است'].filter((word) =>
    faText.includes(word),
  );
  assert.ok(faHits.length >= 3, `Persian transcript misses the spoken words (hits: ${faHits.join(', ')})`);
  assert.equal(fa.language, 'fa', 'Persian audio must be detected as fa');
  console.log(`PASS  Persian audio -> text in ${Date.now() - started}ms`);

  const en = await client.request('transcribe', { audio: enAudio.toString('base64'), language: 'auto' }, 300000);
  assert.equal(en.type, 'transcript', `transcription failed: ${en.message || ''}`);
  const enText = normalize(en.text).toLowerCase();
  console.log(`  en transcript: "${en.text}" (${en.language}, ${en.duration}s)`);
  assert.match(enText, /radman|jarvis|voice|test/, 'English transcript misses the spoken words');
  assert.equal(en.language, 'en', 'English audio must be detected as en');
  console.log('PASS  English audio -> text');

  const empty = await client.request('transcribe', { audio: '', language: 'auto' }, 30000);
  assert.equal(empty.type, 'error');
  assert.equal(empty.code, 'audio');
  assert.ok(empty.message.length > 5);
  console.log(`PASS  empty audio returns a clear error: ${empty.message}`);

  const again = await client.request('transcribe', { audio: enAudio.toString('base64'), language: 'auto' }, 300000);
  assert.equal(again.type, 'transcript', 'core must stay usable after an error');
  console.log('PASS  core stays alive after an error');
} catch (error) {
  exitCode = 1;
  console.error('FAIL ', error.message);
  const stderr = core.getStderr();
  if (stderr) console.error(stderr.slice(-2000));
} finally {
  try {
    ws?.close();
  } catch {
    /* ignore */
  }
  core.child.kill('SIGTERM');
}

async function testSpeechService() {
  const { SpeechCore } = require('../electron/speech.js');
  const os = await import('node:os');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-service-'));
  const service = new SpeechCore({ appRoot: root, userDataDir: tempDir, modelsDir });
  const previousOffline = process.env.HF_HUB_OFFLINE;
  process.env.HF_HUB_OFFLINE = '1'; // prove the cached model works without the network

  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('speech service did not become ready')), 120000);
    service.on('state', (state) => {
      if (state.status === 'ready') {
        clearTimeout(timer);
        resolve(state);
      } else if (state.status === 'error') {
        clearTimeout(timer);
        reject(new Error(state.message || 'speech service error'));
      }
    });
  });

  try {
    await service.start();
    const state = await ready;
    assert.equal(state.modelSize, modelSize);
    const result = await service.transcribe(faAudio.toString('base64'));
    assert.ok(result.text.length > 5, 'speech service returned empty text');
    assert.equal(result.language, 'fa');
    console.log(`PASS  Electron speech bridge -> core -> text offline: "${result.text}"`);
  } finally {
    await service.stop();
    if (previousOffline === undefined) delete process.env.HF_HUB_OFFLINE;
    else process.env.HF_HUB_OFFLINE = previousOffline;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

async function testMissingModel() {
  const { SpeechCore } = require('../electron/speech.js');
  const os = await import('node:os');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-no-model-'));
  const previous = process.env.HF_HUB_OFFLINE;
  process.env.HF_HUB_OFFLINE = '1';

  const service = new SpeechCore({ appRoot: root, userDataDir: tempDir });
  const states = [];
  service.on('state', (state) => states.push(state));

  try {
    await service.start();
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
      if (states.some((state) => state.status === 'error')) break;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    const failure = states.find((state) => state.status === 'error');
    assert.ok(failure, 'a missing model must produce an error state');
    assert.match(failure.message, /مدل صوتی/, 'the error message must be clear and Persian');
    console.log(`PASS  missing model is reported: ${failure.message}`);
  } finally {
    await service.stop();
    if (previous === undefined) delete process.env.HF_HUB_OFFLINE;
    else process.env.HF_HUB_OFFLINE = previous;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

if (exitCode === 0) {
  try {
    await testSpeechService();
    await testMissingModel();
  } catch (error) {
    exitCode = 1;
    console.error('FAIL ', error.message);
  }
}

console.log(exitCode === 0 ? '\nSpeech path test passed (audio file instead of a live microphone).' : '\nSpeech path test failed.');
process.exit(exitCode);
