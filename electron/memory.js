'use strict';

// Local memory. Conversations and learned facts stay in a small SQLite file
// (with a JSON fallback for old runtimes). Nothing in this module uses the
// network.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

let DatabaseSync = null;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch (error) {
  DatabaseSync = null;
}

const MAX_MEMORIES = 100;
const MAX_MEMORY_VALUE = 500;

function cleanText(value, limit) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, limit);
}

function now() {
  return Date.now();
}

function titleFrom(text) {
  const title = cleanText(text, 64);
  return title || 'گفتگوی تازه';
}

class MemoryStore {
  constructor({ dir } = {}) {
    this.dir = dir || path.join(process.env.APPDATA || process.cwd(), 'JARVIS');
    fs.mkdirSync(this.dir, { recursive: true });
    this.mode = 'sqlite';
    this.data = null;
    this.db = null;
    try {
      if (!DatabaseSync) throw new Error('node:sqlite is not available');
      this.db = new DatabaseSync(path.join(this.dir, 'memory.db'));
      this.db.exec('PRAGMA journal_mode = WAL;');
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS conversations (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS messages (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          conversation_id TEXT NOT NULL,
          role TEXT NOT NULL,
          content TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS memories (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          key TEXT NOT NULL,
          value TEXT NOT NULL,
          category TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          UNIQUE(key, value)
        );
        CREATE TABLE IF NOT EXISTS meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_messages_conversation
          ON messages(conversation_id, id);
      `);
    } catch (error) {
      this.mode = 'json';
      this.db = null;
      this._loadJson();
    }
  }

  _loadJson() {
    const file = path.join(this.dir, 'memory.json');
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      this.data = {
        conversations: Array.isArray(parsed.conversations) ? parsed.conversations : [],
        messages: Array.isArray(parsed.messages) ? parsed.messages : [],
        memories: Array.isArray(parsed.memories) ? parsed.memories : [],
        meta: parsed.meta && typeof parsed.meta === 'object' ? parsed.meta : {},
        nextMessageId: Number(parsed.nextMessageId) || 1,
        nextMemoryId: Number(parsed.nextMemoryId) || 1,
      };
    } catch (error) {
      this.data = {
        conversations: [],
        messages: [],
        memories: [],
        meta: {},
        nextMessageId: 1,
        nextMemoryId: 1,
      };
    }
  }

  _saveJson() {
    const file = path.join(this.dir, 'memory.json');
    const temp = `${file}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(this.data), 'utf8');
    fs.renameSync(temp, file);
  }

  _metaGet(key) {
    if (this.mode === 'json') return this.data.meta[key] || '';
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
    return row ? row.value : '';
  }

  _metaSet(key, value) {
    if (this.mode === 'json') {
      this.data.meta[key] = value;
      this._saveJson();
      return;
    }
    this.db
      .prepare('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = ?')
      .run(key, value, value);
  }

  ensureActiveConversation() {
    let id = this._metaGet('active_conversation');
    if (id && this.getConversation(id)) return id;
    id = this.createConversation().id;
    return id;
  }

  createConversation(title = 'گفتگوی تازه') {
    const id = `conv-${now()}-${crypto.randomBytes(4).toString('hex')}`;
    const created = now();
    const safeTitle = cleanText(title, 80) || 'گفتگوی تازه';
    if (this.mode === 'json') {
      this.data.conversations.push({ id, title: safeTitle, created_at: created, updated_at: created });
    } else {
      this.db
        .prepare('INSERT INTO conversations(id, title, created_at, updated_at) VALUES (?, ?, ?, ?)')
        .run(id, safeTitle, created, created);
    }
    this._metaSet('active_conversation', id);
    return { id, title: safeTitle, created_at: created, updated_at: created, messages: [] };
  }

  setActiveConversation(id) {
    const conversation = this.getConversation(id);
    if (!conversation) return null;
    this._metaSet('active_conversation', id);
    return conversation;
  }

  getActiveConversation() {
    const id = this.ensureActiveConversation();
    return this.getConversation(id);
  }

  getConversation(id) {
    if (!id) return null;
    if (this.mode === 'json') {
      const conversation = this.data.conversations.find((item) => item.id === id);
      if (!conversation) return null;
      return {
        ...conversation,
        messages: this.data.messages
          .filter((message) => message.conversation_id === id)
          .sort((a, b) => a.id - b.id),
      };
    }
    const conversation = this.db.prepare('SELECT * FROM conversations WHERE id = ?').get(id);
    if (!conversation) return null;
    const messages = this.db
      .prepare('SELECT id, role, content, created_at FROM messages WHERE conversation_id = ? ORDER BY id')
      .all(id);
    return { ...conversation, messages: messages.map((message) => ({ ...message })) };
  }

  appendMessage(conversationId, role, content) {
    if (!conversationId) return null;
    const safeRole = role === 'assistant' ? 'assistant' : 'user';
    const text = String(content == null ? '' : content).slice(0, 20000);
    if (!text.trim()) return null;
    const created = now();
    let message;
    if (this.mode === 'json') {
      const conversation = this.data.conversations.find((item) => item.id === conversationId);
      if (!conversation) return null;
      message = {
        id: this.data.nextMessageId++,
        conversation_id: conversationId,
        role: safeRole,
        content: text,
        created_at: created,
      };
      this.data.messages.push(message);
      if (conversation.title === 'گفتگوی تازه' && safeRole === 'user') {
        conversation.title = titleFrom(text);
      }
      conversation.updated_at = created;
      this._saveJson();
      return message;
    }
    const conversation = this.db
      .prepare('SELECT id, title FROM conversations WHERE id = ?')
      .get(conversationId);
    if (!conversation) return null;
    const info = this.db
      .prepare('INSERT INTO messages(conversation_id, role, content, created_at) VALUES (?, ?, ?, ?)')
      .run(conversationId, safeRole, text, created);
    if (conversation.title === 'گفتگوی تازه' && safeRole === 'user') {
      this.db
        .prepare('UPDATE conversations SET title = ? WHERE id = ?')
        .run(titleFrom(text), conversationId);
    }
    this.db
      .prepare('UPDATE conversations SET updated_at = ? WHERE id = ?')
      .run(created, conversationId);
    return {
      id: Number(info.lastInsertRowid),
      conversation_id: conversationId,
      role: safeRole,
      content: text,
      created_at: created,
    };
  }

  listConversations(limit = 30) {
    const count = Math.max(1, Math.min(100, Number(limit) || 30));
    if (this.mode === 'json') {
      return [...this.data.conversations]
        .sort((a, b) => b.updated_at - a.updated_at)
        .slice(0, count)
        .map((conversation) => {
          const messages = this.data.messages.filter((item) => item.conversation_id === conversation.id);
          const last = messages[messages.length - 1];
          return {
            ...conversation,
            message_count: messages.length,
            preview: last ? last.content.slice(0, 120) : '',
          };
        });
    }
    const rows = this.db
      .prepare(`
        SELECT c.id, c.title, c.created_at, c.updated_at,
          (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count,
          (SELECT content FROM messages m WHERE m.conversation_id = c.id ORDER BY id DESC LIMIT 1) AS preview
        FROM conversations c
        ORDER BY c.updated_at DESC
        LIMIT ?
      `)
      .all(count);
    return rows.map((row) => ({ ...row }));
  }

  getHistory(conversationId, limit = 20) {
    const conversation = this.getConversation(conversationId);
    if (!conversation) return [];
    const messages = conversation.messages
      .filter((message) => message.role === 'user' || message.role === 'assistant')
      .map((message) => ({ role: message.role, content: message.content }));
    return messages.slice(-limit);
  }

  getActiveHistory(limit = 20) {
    return this.getHistory(this.ensureActiveConversation(), limit);
  }

  listMemories() {
    if (this.mode === 'json') {
      return [...this.data.memories].sort((a, b) => b.created_at - a.created_at);
    }
    return this.db
      .prepare('SELECT id, key, value, category, created_at FROM memories ORDER BY created_at DESC, id DESC')
      .all()
      .map((row) => ({ ...row }));
  }

  addMemory({ key, value, category = 'note' }) {
    const safeKey = cleanText(key, 50);
    const safeValue = cleanText(value, MAX_MEMORY_VALUE);
    if (!safeKey || !safeValue) return null;
    if (this.mode === 'json') {
      const exists = this.data.memories.some(
        (item) => item.key === safeKey && item.value === safeValue,
      );
      if (exists) return null;
      const memory = {
        id: this.data.nextMemoryId++,
        key: safeKey,
        value: safeValue,
        category: cleanText(category, 30) || 'note',
        created_at: now(),
      };
      this.data.memories.push(memory);
      this._saveJson();
      return memory;
    }
    const info = this.db
      .prepare('INSERT OR IGNORE INTO memories(key, value, category, created_at) VALUES (?, ?, ?, ?)')
      .run(safeKey, safeValue, cleanText(category, 30) || 'note', now());
    if (Number(info.changes) === 0) return null;
    const row = this.db
      .prepare('SELECT id, key, value, category, created_at FROM memories WHERE id = ?')
      .get(Number(info.lastInsertRowid));
    if (this.listMemories().length > MAX_MEMORIES) {
      const old = this.db
        .prepare('SELECT id FROM memories ORDER BY created_at ASC, id ASC LIMIT ?')
        .all(this.listMemories().length - MAX_MEMORIES);
      for (const item of old) this.db.prepare('DELETE FROM memories WHERE id = ?').run(item.id);
    }
    return { ...row };
  }

  deleteMemory(id) {
    const numeric = Number(id);
    if (!Number.isFinite(numeric)) return false;
    if (this.mode === 'json') {
      const before = this.data.memories.length;
      this.data.memories = this.data.memories.filter((item) => item.id !== numeric);
      this._saveJson();
      return this.data.memories.length < before;
    }
    const info = this.db.prepare('DELETE FROM memories WHERE id = ?').run(numeric);
    return Number(info.changes) > 0;
  }

  clearMemories() {
    if (this.mode === 'json') {
      this.data.memories = [];
      this._saveJson();
      return;
    }
    this.db.exec('DELETE FROM memories;');
  }

  // Small, deterministic extraction of common facts. No model call, no network.
  learnFromText(text) {
    const source = String(text == null ? '' : text).trim();
    if (!source || source.endsWith('؟') || source.endsWith('?')) return [];
    const learned = [];
    const add = (key, value, category) => {
      const cleaned = String(value || '')
        .replace(/[.،!]+$/, '')
        .replace(/\s+(?:است|هست|می‌باشد)$/, '')
        .trim();
      if (!cleaned) return;
      const memory = this.addMemory({ key, value: cleaned, category });
      if (memory) learned.push(memory);
    };

    const name =
      source.match(/(?:اسم|نام)\s*(?:من|م)\s*(?:هست|است)?\s*([^.،!؟\n]{2,40})/i) ||
      source.match(/my name is\s+([^.،!؟\n]{2,40})/i);
    if (name) add('name', name[1].trim(), 'profile');

    const app =
      source.match(/من\s+(?:از|با)\s+([^.،!؟\n]{2,50})\s+(?:استفاده می‌کنم|کار می‌کنم)/i) ||
      source.match(/I use\s+([^.،!؟\n]{2,50})/i);
    if (app) add('favorite_apps', app[1].trim(), 'habits');

    const hours = source.match(
      /(?:ساعت\s*(?:کاری|کار)?\s*(?:من)?\s*)?(?:از\s*)?([0-9۰-۹]{1,2}(?::[0-9۰-۹]{2})?)\s*(?:تا|الی)\s*([0-9۰-۹]{1,2}(?::[0-9۰-۹]{2})?)/,
    );
    if (hours && /(?:کار|کارم|ساعت)/.test(source)) {
      add('work_hours', `${hours[1]} تا ${hours[2]}`, 'routine');
    }

    const preference = source.match(
      /(?:من\s+)?(?:دوست دارم|ترجیح می‌دهم|علاقه دارم)\s+([^.،!؟\n]{2,80})/i,
    ) || source.match(/I prefer\s+([^.،!؟\n]{2,80})/i);
    if (preference) add('preference', preference[1].trim(), 'preference');

    return learned;
  }

  getMemoryContext(limit = 10) {
    const labels = {
      name: 'اسم',
      favorite_apps: 'برنامه‌ی پرکاربرد',
      work_hours: 'ساعت کار',
      preference: 'ترجیح',
      note: 'یادداشت',
    };
    return this.listMemories()
      .slice(0, limit)
      .map((memory) => `${labels[memory.key] || memory.key}: ${memory.value}`)
      .join('\n')
      .slice(0, 1200);
  }

  close() {
    if (this.db) {
      try {
        this.db.close();
      } catch (error) {
        /* ignore */
      }
      this.db = null;
    }
  }
}

module.exports = { MemoryStore, titleFrom, cleanText };
