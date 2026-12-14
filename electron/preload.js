'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  const handler = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('jarvis', {
  ask: (text) => ipcRenderer.invoke('jarvis:ask', String(text)),
  platform: process.platform,
  speech: {
    getState: () => ipcRenderer.invoke('speech:get-state'),
    configure: (options) => ipcRenderer.invoke('speech:configure', options),
    retry: () => ipcRenderer.invoke('speech:retry'),
    transcribe: (payload) => ipcRenderer.invoke('speech:transcribe', payload),
    transcribePartial: (payload) => ipcRenderer.invoke('speech:transcribe-partial', payload),
    onEvent: (callback) => subscribe('speech:event', callback),
  },
  brain: {
    ask: (payload) => ipcRenderer.invoke('brain:ask', payload),
    stop: () => ipcRenderer.invoke('brain:stop'),
    check: (config) => ipcRenderer.invoke('brain:check', config),
    keyStatus: () => ipcRenderer.invoke('brain:key-status'),
    saveKey: (key) => ipcRenderer.invoke('brain:save-key', String(key || '')),
    clearKey: () => ipcRenderer.invoke('brain:clear-key'),
    onEvent: (callback) => subscribe('brain:event', callback),
  },
  gemini: {
    status: () => ipcRenderer.invoke('gemini:status'),
    saveKey: (key) => ipcRenderer.invoke('gemini:save-key', String(key || '')),
    clearKey: () => ipcRenderer.invoke('gemini:clear-key'),
  },
  screen: {
    look: () => ipcRenderer.invoke('screen:look'),
  },
  tts: {
    voices: () => ipcRenderer.invoke('tts:voices'),
    preview: (payload) => ipcRenderer.invoke('tts:preview', payload),
    speak: (payload) => ipcRenderer.invoke('tts:speak', payload),
    stop: () => ipcRenderer.invoke('tts:stop'),
    onEvent: (callback) => subscribe('tts:event', callback),
  },
  tools: {
    respond: (payload) => ipcRenderer.invoke('tools:respond', payload),
    log: (limit) => ipcRenderer.invoke('tools:log', limit),
    onConfirm: (callback) => subscribe('tools:confirm', callback),
    onEvent: (callback) => subscribe('tools:event', callback),
  },
  mode: {
    set: (mode) => ipcRenderer.invoke('mode:set', mode),
  },
  memory: {
    list: () => ipcRenderer.invoke('memory:list'),
    delete: (id) => ipcRenderer.invoke('memory:delete', id),
    clear: () => ipcRenderer.invoke('memory:clear'),
  },
  conversations: {
    current: () => ipcRenderer.invoke('conversations:current'),
    list: () => ipcRenderer.invoke('conversations:list'),
    new: () => ipcRenderer.invoke('conversations:new'),
    load: (id) => ipcRenderer.invoke('conversations:load', id),
  },
  openExternal: (url) => ipcRenderer.invoke('app:open-external', url),
});
