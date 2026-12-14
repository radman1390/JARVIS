import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { MemoryStore } from '../electron/memory.js';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-memory-'));
}

test('memory store: conversations survive a close and reopen', () => {
  const dir = tempDir();
  const first = new MemoryStore({ dir });
  const conversation = first.getActiveConversation();
  assert.ok(conversation.id);
  first.appendMessage(conversation.id, 'user', 'سلام، اسم من رادمن است.');
  first.appendMessage(conversation.id, 'assistant', 'سلام رادمن.');
  first.close();

  const reopened = new MemoryStore({ dir });
  const restored = reopened.getActiveConversation();
  assert.equal(restored.id, conversation.id);
  assert.equal(restored.messages.length, 2);
  assert.equal(restored.messages[0].content, 'سلام، اسم من رادمن است.');
  assert.equal(restored.messages[1].role, 'assistant');
  assert.match(reopened.getHistory(restored.id)[0].content, /رادمن/);
  reopened.close();
});

test('memory store: conversation is readable in a second Node process', () => {
  const dir = tempDir();
  const writer = `
    const { MemoryStore } = require(${JSON.stringify(path.join(process.cwd(), 'electron', 'memory.js'))});
    const store = new MemoryStore({ dir: ${JSON.stringify(dir)} });
    const conversation = store.createConversation('گفتگوی دوم');
    store.appendMessage(conversation.id, 'user', 'پیام ماندگار');
    store.appendMessage(conversation.id, 'assistant', 'پاسخ ماندگار');
    store.close();
    console.log(conversation.id);
  `;
  const id = execFileSync(process.execPath, ['-e', writer], { encoding: 'utf8' }).trim();
  const reader = `
    const { MemoryStore } = require(${JSON.stringify(path.join(process.cwd(), 'electron', 'memory.js'))});
    const store = new MemoryStore({ dir: ${JSON.stringify(dir)} });
    const current = store.getActiveConversation();
    if (current.id !== ${JSON.stringify(id)} || current.messages.length !== 2) process.exit(2);
    console.log(current.messages[1].content);
    store.close();
  `;
  const answer = execFileSync(process.execPath, ['-e', reader], { encoding: 'utf8' }).trim();
  assert.equal(answer, 'پاسخ ماندگار');
});

test('memory store: old conversations stay available and a new one becomes active', () => {
  const dir = tempDir();
  const store = new MemoryStore({ dir });
  const oldConversation = store.createConversation('گفتگوی اول');
  store.appendMessage(oldConversation.id, 'user', 'پیام اول');
  store.appendMessage(oldConversation.id, 'assistant', 'پاسخ اول');

  const fresh = store.createConversation();
  assert.notEqual(fresh.id, oldConversation.id);
  assert.equal(store.getActiveConversation().id, fresh.id);
  const list = store.listConversations();
  assert.equal(list.length, 2);
  assert.ok(list.some((item) => item.id === oldConversation.id && item.message_count === 2));

  store.close();
  const reopened = new MemoryStore({ dir });
  assert.equal(reopened.getActiveConversation().id, fresh.id, 'active conversation must persist');
  const loaded = reopened.setActiveConversation(oldConversation.id);
  assert.equal(loaded.messages.length, 2);
  assert.equal(reopened.getActiveConversation().id, oldConversation.id);
  reopened.close();
});

test('memory store: it learns common facts and deletes one or all', () => {
  const dir = tempDir();
  const store = new MemoryStore({ dir });
  const learned = store.learnFromText(
    'اسم من رادمن است. من از VS Code استفاده می‌کنم. ساعت کار من از ۹ تا ۱۷ است. دوست دارم پاسخ‌ها کوتاه باشند.',
  );
  assert.ok(learned.length >= 4, `expected four facts, got ${learned.length}`);
  const keys = store.listMemories().map((item) => item.key);
  assert.ok(keys.includes('name'));
  assert.ok(keys.includes('favorite_apps'));
  assert.ok(keys.includes('work_hours'));
  assert.ok(keys.includes('preference'));
  assert.match(store.getMemoryContext(), /رادمن/);

  // Repeating a fact does not duplicate it.
  store.learnFromText('اسم من رادمن است.');
  const nameEntries = store.listMemories().filter((item) => item.key === 'name');
  assert.equal(nameEntries.length, 1);

  assert.equal(store.deleteMemory(nameEntries[0].id), true);
  assert.equal(store.listMemories().some((item) => item.key === 'name'), false);
  assert.equal(store.deleteMemory(999999), false);

  store.close();
  const reopened = new MemoryStore({ dir });
  assert.ok(reopened.listMemories().length >= 3, 'other memories must survive restart');
  reopened.clearMemories();
  assert.equal(reopened.listMemories().length, 0);
  reopened.close();
});

test('memory store: questions are not stored as habits', () => {
  const dir = tempDir();
  const store = new MemoryStore({ dir });
  assert.deepEqual(store.learnFromText('اسم من چیست؟'), []);
  assert.equal(store.listMemories().length, 0);
  store.close();
});
