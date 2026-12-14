import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  BrainService,
  SYSTEM_PROMPT,
  splitSentences,
  buildMessages,
  createKeyStore,
  normalizeUrl,
} from '../electron/brain.js';

function tmpDir(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `jarvis-${name}-`));
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

function collect(service) {
  const events = [];
  service.on('event', (event) => events.push({ ...event, at: Date.now() }));
  return events;
}

function waitFor(events, predicate, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      const found = events.find(predicate);
      if (found) {
        clearInterval(timer);
        resolve(found);
      } else if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        reject(new Error('timed out waiting for event'));
      }
    }, 15);
  });
}

test('brain helpers: sentences split early and history keeps the system prompt', () => {
  const split = splitSentences('سلام. حالت چطوره؟ من خوبم', false);
  assert.deepEqual(split.sentences, ['سلام.', 'حالت چطوره؟']);
  assert.equal(split.rest, ' من خوبم');
  const flushed = splitSentences(split.rest, true);
  assert.deepEqual(flushed.sentences, ['من خوبم']);

  const messages = buildMessages(
    [
      { role: 'user', content: 'قبلی' },
      { role: 'assistant', content: 'جواب قبلی' },
    ],
    'سؤال جدید',
  );
  assert.equal(messages[0].role, 'system');
  assert.match(messages[0].content, /JARVIS/);
  assert.match(messages[0].content, /فارسی/);
  assert.equal(messages.at(-1).content, 'سؤال جدید');
  const modeMessages = buildMessages([], 'سؤال', {
    appMode: 'meeting',
    memory: 'اسم: رادمن',
  });
  assert.match(modeMessages[0].content, /حالت جلسه/);
  assert.match(modeMessages[0].content, /اسم: رادمن/);
  const homeMessages = buildMessages([], 'سؤال', { appMode: 'home' });
  assert.match(homeMessages[0].content, /حالت خانه/);
  assert.equal(normalizeUrl('http://localhost:11434///'), 'http://localhost:11434');
  assert.equal(normalizeUrl('ftp://bad', 'http://127.0.0.1:11434'), 'http://127.0.0.1:11434');
});

test('ollama path: availability, streaming, sentences and session history', async () => {
  const received = [];
  const server = http.createServer((request, response) => {
    if (request.method === 'GET' && request.url === '/api/tags') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ models: [{ name: 'qwen2.5:latest' }] }));
      return;
    }
    if (request.method === 'POST' && request.url === '/api/chat') {
      let body = '';
      request.on('data', (chunk) => {
        body += chunk;
      });
      request.on('end', () => {
        received.push(JSON.parse(body));
        response.writeHead(200, { 'content-type': 'application/x-ndjson' });
        response.write(`${JSON.stringify({ message: { content: 'سلام رادمن. ' }, done: false })}\n`);
        setTimeout(() => {
          response.write(`${JSON.stringify({ message: { content: 'این یک تست واقعی مسیر جریان است.' }, done: false })}\n`);
          response.end(`${JSON.stringify({ message: { content: '' }, done: true })}\n`);
        }, 80);
      });
      return;
    }
    response.writeHead(404).end();
  });
  await listen(server);
  const port = server.address().port;
  const service = new BrainService({ configDir: tmpDir('ollama') });
  const events = collect(service);
  const config = { mode: 'ollama', ollamaUrl: `http://127.0.0.1:${port}`, ollamaModel: 'qwen2.5' };

  const checked = await service.check(config);
  assert.equal(checked.ok, true);
  assert.equal(checked.reachable, true);
  assert.equal(checked.modelPresent, true);

  const asked = await service.ask({ text: 'سلام، حالت چطوره؟', config });
  assert.equal(asked.ok, true);
  const sentence = await waitFor(events, (event) => event.type === 'sentence');
  const done = await waitFor(events, (event) => event.type === 'done');
  assert.match(sentence.text, /سلام رادمن/);
  assert.ok(sentence.at <= done.at, 'the first sentence must arrive before completion');
  assert.match(done.text, /تست واقعی/);

  assert.equal(received.length, 1);
  assert.equal(received[0].model, 'qwen2.5');
  assert.equal(received[0].messages[0].role, 'system');
  assert.equal(received[0].messages[0].content, SYSTEM_PROMPT);
  assert.equal(received[0].messages.at(-1).content, 'سلام، حالت چطوره؟');

  // A second turn carries the first user and assistant messages.
  await service.ask({ text: 'باز هم بگو', config });
  await waitFor(events, (event) => event.type === 'done' && received.length === 2);
  const second = received[1];
  const contents = second.messages.map((message) => `${message.role}:${message.content}`);
  assert.ok(contents.includes('user:سلام، حالت چطوره؟'));
  assert.ok(contents.some((line) => line.startsWith('assistant:سلام رادمن')));

  await close(server);
});

test('ollama path: missing server gives a short Persian guide', async () => {
  const server = http.createServer();
  await listen(server);
  const port = server.address().port;
  await close(server);

  const service = new BrainService({ configDir: tmpDir('down') });
  const result = await service.check({
    mode: 'ollama',
    ollamaUrl: `http://127.0.0.1:${port}`,
    ollamaModel: 'qwen2.5',
  });
  assert.equal(result.ok, false);
  assert.equal(result.reachable, false);
  assert.match(result.message, /Ollama/);
  assert.deepEqual(result.guide.commands, ['ollama serve', 'ollama pull qwen2.5']);

  const events = collect(service);
  const asked = await service.ask({
    text: 'سلام',
    config: { mode: 'ollama', ollamaUrl: `http://127.0.0.1:${port}`, ollamaModel: 'qwen2.5' },
  });
  assert.equal(asked.ok, true);
  const error = await waitFor(events, (event) => event.type === 'error');
  assert.match(error.message, /Ollama/);
  assert.ok(Array.isArray(error.guide.commands));
});

test('openai path: key stays out of output and logs, stream and cancel work', async () => {
  const seen = [];
  const logs = [];
  const key = 'sk-test-secret-1234567890';
  const server = http.createServer((request, response) => {
    if (request.method === 'GET' && request.url === '/models') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ data: [{ id: 'fake-model' }] }));
      return;
    }
    if (request.method === 'POST' && request.url === '/chat/completions') {
      seen.push(request.headers.authorization);
      let body = '';
      request.on('data', (chunk) => {
        body += chunk;
      });
      request.on('end', () => {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write('data: {"choices":[{"delta":{"content":"یک پاسخ "}}]}\n\n');
        setTimeout(() => {
          response.write('data: {"choices":[{"delta":{"content":"کوتاه از سرویس ساختگی."}}]}\n\n');
          response.end('data: [DONE]\n\n');
        }, 60);
      });
      return;
    }
    response.writeHead(404).end();
  });
  await listen(server);
  const port = server.address().port;
  const dir = tmpDir('openai');
  const keyStore = createKeyStore({
    configDir: dir,
    encrypt: (buffer) => Buffer.from(buffer.toString('utf8').split('').reverse().join('')),
    decrypt: (buffer) => buffer.toString('utf8').split('').reverse().join(''),
  });
  const service = new BrainService({ configDir: dir, keyStore });
  const log = (line) => logs.push(String(line));
  log('brain test starts');

  const saved = service.saveApiKey(key);
  assert.equal(saved.ok, true);
  assert.equal(service.getKeyStatus().hasKey, true);

  const config = {
    mode: 'openai',
    openaiBaseUrl: `http://127.0.0.1:${port}`,
    openaiModel: 'fake-model',
  };
  const checked = await service.check(config);
  assert.equal(checked.ok, true);

  const events = collect(service);
  const asked = await service.ask({ text: 'سلام', config });
  assert.equal(asked.ok, true);
  const done = await waitFor(events, (event) => event.type === 'done');
  assert.match(done.text, /سرویس ساختگی/);
  assert.equal(seen[0], `Bearer ${key}`);

  const serialized = JSON.stringify({ events, logs, checked, saved });
  assert.equal(serialized.includes(key), false, 'the API key must never appear in events or logs');
  assert.equal(seen.join(' ').includes('undefined'), false);

  // Cancel a slow stream: the service reports stopped and keeps the partial text.
  const slowServer = http.createServer((request, response) => {
    if (request.method !== 'POST') {
      response.writeHead(404).end();
      return;
    }
    request.resume();
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write('data: {"choices":[{"delta":{"content":"شروع پاسخ طولانی "}}]}\n\n');
    setTimeout(() => {
      response.write('data: {"choices":[{"delta":{"content":"ادامه"}}]}\n\n');
    }, 1000);
  });
  await listen(slowServer);
  const slowPort = slowServer.address().port;
  const slowEvents = collect(service);
  await service.ask({
    text: 'یک پاسخ طولانی',
    config: { ...config, openaiBaseUrl: `http://127.0.0.1:${slowPort}` },
  });
  await waitFor(slowEvents, (event) => event.type === 'delta');
  service.stop();
  const stopped = await waitFor(slowEvents, (event) => event.type === 'stopped');
  assert.equal(stopped.type, 'stopped');

  await close(server);
  await close(slowServer);
});

test('tools: the model can call a tool, then stream the final answer', async () => {
  const requests = [];
  const server = http.createServer((request, response) => {
    if (request.method !== 'POST' || request.url !== '/api/chat') {
      response.writeHead(404).end();
      return;
    }
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
    });
    request.on('end', () => {
      const data = JSON.parse(body);
      requests.push(data);
      response.writeHead(200, { 'content-type': 'application/x-ndjson' });
      if (requests.length === 1) {
        response.end(
          `${JSON.stringify({
            message: {
              content: '',
              tool_calls: [{ function: { name: 'get_system_info', arguments: { scope: 'all' } } }],
            },
            done: true,
          })}\n`,
        );
      } else {
        response.end(
          `${JSON.stringify({ message: { content: 'ابزار را اجرا کردم. زمان: ۱۲:۰۰.' }, done: true })}\n`,
        );
      }
    });
  });
  await listen(server);
  const port = server.address().port;
  const executed = [];
  const tools = {
    definitions: () => [
      {
        type: 'function',
        function: { name: 'get_system_info', description: 'info', parameters: { type: 'object', properties: {} } },
      },
    ],
    execute: async (name, args) => {
      executed.push({ name, args });
      return { ok: true, text: 'زمان: ۱۲:۰۰' };
    },
  };
  const service = new BrainService({ configDir: tmpDir('tools'), tools });
  const events = collect(service);
  const config = { mode: 'ollama', ollamaUrl: `http://127.0.0.1:${port}`, ollamaModel: 'qwen2.5' };

  await service.ask({ text: 'الان ساعت چند است؟', config });
  const toolEvent = await waitFor(events, (event) => event.type === 'tool');
  const done = await waitFor(events, (event) => event.type === 'done');
  assert.equal(toolEvent.name, 'get_system_info');
  assert.equal(toolEvent.ok, true);
  assert.match(done.text, /ابزار را اجرا کردم/);
  assert.deepEqual(executed, [{ name: 'get_system_info', args: { scope: 'all' } }]);

  assert.equal(requests.length, 2);
  assert.ok(Array.isArray(requests[0].tools));
  assert.equal(requests[0].tools[0].function.name, 'get_system_info');
  assert.ok(
    requests[1].messages.some(
      (message) => message.role === 'tool' && message.content.includes('زمان: ۱۲:۰۰'),
    ),
    'the tool result must go back to the model',
  );
  await close(server);
});

test('openai path: missing key is rejected before any request', async () => {
  const service = new BrainService({ configDir: tmpDir('nokey') });
  const result = await service.ask({
    text: 'سلام',
    config: { mode: 'openai', openaiBaseUrl: 'http://127.0.0.1:1', openaiModel: 'x' },
  });
  assert.equal(result.ok, false);
  assert.match(result.message, /کلید/);
});

test('key store writes a local file with no plain key', () => {
  const dir = tmpDir('keystore');
  const store = createKeyStore({ configDir: dir });
  store.setKey('plain-secret-value');
  const file = path.join(dir, 'brain-secrets.json');
  const text = fs.readFileSync(file, 'utf8');
  assert.equal(text.includes('plain-secret-value'), false);
  assert.equal(store.getKey(), 'plain-secret-value');
  store.clear();
  assert.equal(store.hasKey(), false);
});
