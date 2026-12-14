// End-to-end TTS test: text -> Piper (local) -> streamed WAV chunks.
// Writes test/artifacts/tts-output.wav so the audio can be checked.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const WebSocket = require('ws');

const testDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(testDir, '..');
const coreDir = path.join(root, 'jarvis-core');
const voicesDir = path.join(coreDir, 'voices');
const artifactDir = path.join(testDir, 'artifacts');
fs.mkdirSync(artifactDir, { recursive: true });

const venvPython =
  process.platform === 'win32'
    ? path.join(coreDir, '.venv', 'Scripts', 'python.exe')
    : path.join(coreDir, '.venv', 'bin', 'python');
const python = process.env.JARVIS_PYTHON || (fs.existsSync(venvPython) ? venvPython : process.platform === 'win32' ? 'py' : 'python3');

function readWav(buffer) {
  assert.equal(buffer.toString('ascii', 0, 4), 'RIFF', 'expected a WAV file');
  const dataIndex = buffer.indexOf(Buffer.from('data'));
  assert.ok(dataIndex > 0, 'WAV data chunk not found');
  return {
    sampleRate: buffer.readUInt32LE(24),
    channels: buffer.readUInt16LE(22),
    bits: buffer.readUInt16LE(34),
    pcm: buffer.subarray(dataIndex + 8, dataIndex + 8 + buffer.readUInt32LE(dataIndex + 4)),
  };
}

function rms(pcm) {
  let sum = 0;
  const samples = pcm.length / 2;
  for (let i = 0; i < pcm.length; i += 2) {
    const value = pcm.readInt16LE(i) / 32768;
    sum += value * value;
  }
  return Math.sqrt(sum / Math.max(1, samples));
}

function startCore(dir, token) {
  const child = spawn(python, ['-u', 'server.py', '--port', '0', '--token', token, '--voices-dir', dir], {
    cwd: coreDir,
    env: { ...process.env, PYTHONUNBUFFERED: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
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
          /* ordinary log line */
        }
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`core exited (${code}): ${stderr.slice(-800)}`));
    });
    child.once('error', reject);
  });

  return { child, ready, getStderr: () => stderr };
}

function createClient(ws) {
  let nextId = 0;
  const pending = new Map();
  const streamHandlers = [];

  ws.on('message', (data) => {
    const message = JSON.parse(data.toString());
    if (message.id && pending.has(message.id)) {
      const { resolve, timer } = pending.get(message.id);
      pending.delete(message.id);
      clearTimeout(timer);
      resolve(message);
      return;
    }
    for (const handler of streamHandlers) handler(message);
  });

  return {
    request(type, payload, timeoutMs = 30000) {
      const id = `r${++nextId}`;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`no answer for ${type}`));
        }, timeoutMs);
        pending.set(id, { resolve, timer });
        ws.send(JSON.stringify({ id, type, ...payload }));
      });
    },
    stream(speechId, text, voice, rate, handlers) {
      streamHandlers.push(handlers.onMessage);
      ws.send(JSON.stringify({ id: speechId, type: 'speak', text, voice, rate }));
    },
    stop(speechId) {
      ws.send(JSON.stringify({ type: 'tts-stop', id: speechId }));
    },
  };
}

const token = 'tts-test-token';
const core = startCore(voicesDir, token);
let ws = null;
let exitCode = 0;

try {
  const port = await core.ready;
  const open = new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/?token=${token}`);
    socket.once('open', () => resolve(socket));
    socket.once('error', reject);
  });
  ws = await open;
  const client = createClient(ws);

  // 1. Installed voices and the Persian default.
  const listed = await client.request('tts-voices', {});
  assert.equal(listed.type, 'tts-voices');
  const ids = listed.voices.map((voice) => voice.id);
  console.log('  voices:', listed.voices.map((voice) => `${voice.id} (${voice.label})`).join(', '));
  assert.ok(ids.includes('fa_IR-amir-medium'), 'Persian voice must be installed');
  assert.ok(ids.includes('en_US-lessac-medium'), 'English voice must be installed');
  assert.equal(listed.defaultVoice, 'fa_IR-amir-medium', 'default voice must be Persian');
  assert.equal(listed.missingPersian, null);
  console.log('PASS  voice list with Persian default');

  // 2. Short preview for the settings panel.
  const preview = await client.request('tts-preview', { voice: 'fa_IR-amir-medium', rate: 1 }, 60000);
  assert.equal(preview.type, 'tts-preview');
  const previewWav = readWav(Buffer.from(preview.wav, 'base64'));
  assert.ok(previewWav.pcm.length > 16000, 'preview must contain audio');
  assert.ok(rms(previewWav.pcm) > 0.005, 'preview must not be silent');
  fs.writeFileSync(path.join(artifactDir, 'tts-preview.wav'), Buffer.from(preview.wav, 'base64'));
  console.log(`PASS  preview voice (${(previewWav.pcm.length / 2 / previewWav.sampleRate).toFixed(2)}s)`);

  // 3. Stream a multi-sentence answer and measure when each chunk arrives.
  const chunks = [];
  const started = Date.now();
  const events = [];
  const finished = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('speech did not finish')), 60000);
    client.stream('s1', 'سلام رادمن. من جارویس هستم. این یک آزمایش صوتی است.', 'fa_IR-amir-medium', 1.0, {
      onMessage(message) {
        if (message.id !== 's1') return;
        events.push({ type: message.type, at: Date.now() - started });
        if (message.type === 'audio') chunks.push({ raw: message.wav, at: Date.now() - started });
        if (message.type === 'speech-end') {
          clearTimeout(timer);
          resolve(message);
        }
        if (message.type === 'error') {
          clearTimeout(timer);
          reject(new Error(message.message));
        }
      },
    });
  });

  const end = await finished;
  assert.ok(chunks.length >= 2, `speech must stream sentence chunks (${chunks.length})`);
  const firstAudioAt = chunks[0].at;
  assert.ok(end.canceled === false);
  assert.ok(firstAudioAt < events.at(-1).at, 'first audio must arrive before the end message');
  console.log(`PASS  streaming: ${chunks.length} chunks, first audio at ${firstAudioAt}ms, end at ${events.at(-1).at}ms`);

  const decoded = chunks.map((chunk) => readWav(Buffer.from(chunk.raw, 'base64')));
  const sampleRate = decoded[0].sampleRate;
  decoded.forEach((chunk) => {
    assert.equal(chunk.sampleRate, sampleRate);
    assert.equal(chunk.channels, 1);
    assert.equal(chunk.bits, 16);
  });
  const pcm = Buffer.concat(decoded.map((chunk) => chunk.pcm));
  const duration = pcm.length / 2 / sampleRate;
  assert.ok(duration > 1.5, `speech must be longer than 1.5s (${duration.toFixed(2)}s)`);
  assert.ok(rms(pcm) > 0.005, 'speech audio must not be silent');

  // Build one complete WAV file from all chunks.
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  fs.writeFileSync(path.join(artifactDir, 'tts-output.wav'), Buffer.concat([header, pcm]));
  console.log(`PASS  audio output: ${duration.toFixed(2)}s, RMS ${rms(pcm).toFixed(3)} → test/artifacts/tts-output.wav`);

  // 4. Stop must end a long speech quickly.
  const longText = Array.from({ length: 8 }, (_, i) => `این جمله شماره ${i + 1} برای آزمایش توقف است.`).join(' ');
  const stopEvents = [];
  let stoppedAt = null;
  let firstStopAudio = false;
  const stopped = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('stop did not end the speech')), 20000);
    client.stream('s2', longText, 'fa_IR-amir-medium', 1.0, {
      onMessage(message) {
        if (message.id !== 's2') return;
        stopEvents.push(message.type);
        if (message.type === 'audio' && !firstStopAudio) {
          firstStopAudio = true;
          stoppedAt = Date.now();
          client.stop('s2');
        }
        if (message.type === 'speech-end') {
          clearTimeout(timer);
          resolve(message);
        }
      },
    });
  });
  const stopEnd = await stopped;
  assert.equal(stopEnd.canceled, true, 'speech must report that it was canceled');
  assert.ok(Date.now() - stoppedAt < 10000, 'stop must take effect quickly');
  console.log(`PASS  stop speaking: canceled at ${Date.now() - stoppedAt}ms after the request`);

  // 5. A missing voice gives a clear error and keeps the core alive.
  const missingError = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('missing voice error not received')), 20000);
    client.stream('s3', 'سلام', 'xx_XX-missing-medium', 1.0, {
      onMessage(message) {
        if (message.id === 's3' && message.type === 'error') {
          clearTimeout(timer);
          resolve(message);
        }
      },
    });
  });
  const error = await missingError;
  assert.equal(error.code, 'voice_missing');
  assert.ok(error.message.length > 5);
  assert.ok(error.guide.files.includes('xx_XX-missing-medium.onnx'));
  console.log(`PASS  missing voice error: ${error.message}`);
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

console.log(exitCode === 0 ? '\nTTS path test passed (text → Piper → streamed WAV).' : '\nTTS path test failed.');
process.exit(exitCode);
