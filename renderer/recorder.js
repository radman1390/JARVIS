(function () {
  'use strict';

  const TARGET_RATE = 16000;
  const BASE_SPEECH_THRESHOLD = 0.02;
  const NOISE_FACTOR = 3;
  const STARTUP_IGNORE_MS = 400;

  function mergeChunks(chunks) {
    let length = 0;
    for (const chunk of chunks) length += chunk.length;
    const merged = new Float32Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }
    return merged;
  }

  function toPcm16(input, inputRate) {
    let data = input;
    if (inputRate && Math.abs(inputRate - TARGET_RATE) > 1 && input.length > 1) {
      const ratio = inputRate / TARGET_RATE;
      const outLength = Math.max(1, Math.floor(input.length / ratio));
      const out = new Float32Array(outLength);
      for (let i = 0; i < outLength; i += 1) {
        const position = i * ratio;
        const i0 = Math.floor(position);
        const i1 = Math.min(i0 + 1, input.length - 1);
        const mix = position - i0;
        out[i] = input[i0] * (1 - mix) + input[i1] * mix;
      }
      data = out;
    }
    const pcm = new Int16Array(data.length);
    for (let i = 0; i < data.length; i += 1) {
      const sample = Math.max(-1, Math.min(1, data[i]));
      pcm[i] = Math.round(sample < 0 ? sample * 32768 : sample * 32767);
    }
    return pcm;
  }

  function pcmToBase64(pcm) {
    const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    let binary = '';
    const block = 0x8000;
    for (let i = 0; i < bytes.length; i += block) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + block));
    }
    return btoa(binary);
  }

  class MicRecorder {
    constructor(options = {}) {
      this.onLevel = options.onLevel || null;
      this.onError = options.onError || null;
      this.onSilence = options.onSilence || null;
      this.stream = null;
      this.ctx = null;
      this.source = null;
      this.processor = null;
      this.analyser = null;
      this.chunks = [];
      this.total = 0;
      this.sampleRate = TARGET_RATE;
      this.raf = 0;
      this.level = 0;
      this.vad = { enabled: false, silenceMs: 5000 };
      this.noiseFloor = 0.003;
      this.speechSeen = false;
      this.lastVoiceAt = 0;
      this.autoStopFired = false;
      this.loudFrames = 0;
      this.startedAt = 0;
    }

    get active() {
      return Boolean(this.stream);
    }

    setVad(options) {
      const next = options || {};
      this.vad = {
        enabled: Boolean(next.enabled),
        silenceMs: Math.max(1000, Number(next.silenceMs) || 5000),
      };
      this.speechSeen = false;
      this.lastVoiceAt = 0;
      this.autoStopFired = false;
      this.loudFrames = 0;
      this.startedAt = 0;
    }

    async start(deviceId) {
      if (this.stream) await this.stop({ cancel: true });
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        throw new Error('این سیستم میکروفون را پشتیبانی نمی‌کند.');
      }

      const audio = {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      };
      if (deviceId) audio.deviceId = { exact: deviceId };

      this.stream = await navigator.mediaDevices.getUserMedia({ audio, video: false });

      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioContextClass();
      if (this.ctx.state === 'suspended') await this.ctx.resume();

      this.sampleRate = this.ctx.sampleRate;
      this.source = this.ctx.createMediaStreamSource(this.stream);
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 1024;
      this.analyser.smoothingTimeConstant = 0.65;
      this.source.connect(this.analyser);

      this.chunks = [];
      this.total = 0;
      this.noiseFloor = 0.003;
      this.speechSeen = false;
      this.lastVoiceAt = 0;
      this.autoStopFired = false;
      this.loudFrames = 0;
      this.startedAt = performance.now();
      this.processor = this.ctx.createScriptProcessor(4096, 1, 1);
      this.processor.onaudioprocess = (event) => {
        const channel = event.inputBuffer.getChannelData(0);
        this.chunks.push(new Float32Array(channel));
        this.total += channel.length;
      };

      // A muted sink keeps the processor running without playing the mic back.
      this.silent = this.ctx.createGain();
      this.silent.gain.value = 0;
      this.source.connect(this.processor);
      this.processor.connect(this.silent);
      this.silent.connect(this.ctx.destination);

      this.levelData = new Float32Array(this.analyser.fftSize);
      this.level = 0;
      this._loop();
      return true;
    }

    _checkSilence(rms) {
      if (!this.vad.enabled) return;
      const now = performance.now();
      const elapsed = now - (this.startedAt || now);

      // The first moments hold clicks and speaker noise; do not treat them as speech.
      if (elapsed < STARTUP_IGNORE_MS) {
        this.noiseFloor = this.noiseFloor * 0.9 + rms * 0.1;
        return;
      }

      const threshold = Math.max(BASE_SPEECH_THRESHOLD, this.noiseFloor * NOISE_FACTOR);

      if (!this.speechSeen) {
        if (rms > threshold) {
          this.loudFrames += 1;
          // Two loud frames in a row (about 250 ms) start the speech.
          if (this.loudFrames >= 2) {
            this.speechSeen = true;
            this.lastVoiceAt = now;
          }
        } else {
          this.loudFrames = 0;
          this.noiseFloor = this.noiseFloor * 0.95 + rms * 0.05;
        }
        return;
      }

      // Once speaking, a much lower level keeps the recording open, so a soft
      // word in the middle of a sentence does not stop it.
      const continueThreshold = Math.max(BASE_SPEECH_THRESHOLD * 0.55, threshold * 0.5);
      if (rms > continueThreshold) {
        this.lastVoiceAt = now;
        return;
      }
      if (this.autoStopFired) return;
      // Do not stop very early, even when the user pauses after a short word.
      const minimum = Math.max(this.vad.silenceMs + 600, 1800);
      if (now - this.lastVoiceAt >= this.vad.silenceMs && elapsed >= minimum) {
        this.autoStopFired = true;
        if (this.onSilence) this.onSilence();
      }
    }

    _loop() {
      if (!this.analyser) return;
      this.analyser.getFloatTimeDomainData(this.levelData);
      let sum = 0;
      for (let i = 0; i < this.levelData.length; i += 1) {
        sum += this.levelData[i] * this.levelData[i];
      }
      const rms = Math.sqrt(sum / this.levelData.length);
      const db = 20 * Math.log10(rms + 1e-8);
      const target = Math.max(0, Math.min(1, (db + 55) / 55));
      this.level += (target - this.level) * (target > this.level ? 0.45 : 0.12);
      if (this.onLevel) this.onLevel(this.level);
      this._checkSilence(rms);
      this.raf = requestAnimationFrame(() => this._loop());
    }

    snapshotBase64(maxSeconds) {
      if (!this.chunks.length) return '';
      const limit = Math.max(1, Number(maxSeconds) || 6) * this.sampleRate;
      let length = this.total;
      let start = 0;
      if (length > limit) {
        length = limit;
        start = this.total - limit;
      }
      const samples = mergeChunks(this.chunks);
      const window = start > 0 ? samples.subarray(start) : samples;
      if (window.length < 1600) return '';
      return pcmToBase64(toPcm16(window, this.sampleRate));
    }

    async stop({ cancel = false } = {}) {
      if (!this.stream) return null;

      const duration = this.sampleRate ? this.total / this.sampleRate : 0;
      const sampleRate = this.sampleRate;
      const chunks = this.chunks.slice();

      if (this.raf) cancelAnimationFrame(this.raf);
      this.raf = 0;

      if (this.processor) this.processor.onaudioprocess = null;
      try {
        this.source?.disconnect();
        this.processor?.disconnect();
        this.silent?.disconnect();
      } catch (error) {
        /* ignore */
      }
      try {
        this.stream.getTracks().forEach((track) => track.stop());
      } catch (error) {
        /* ignore */
      }
      try {
        await this.ctx?.close();
      } catch (error) {
        /* ignore */
      }

      this.stream = null;
      this.ctx = null;
      this.source = null;
      this.processor = null;
      this.analyser = null;
      this.silent = null;
      this.chunks = [];
      this.total = 0;
      this.level = 0;
      this.speechSeen = false;
      this.lastVoiceAt = 0;
      this.autoStopFired = false;
      this.loudFrames = 0;
      this.startedAt = 0;
      if (this.onLevel) this.onLevel(0);

      if (cancel) return { canceled: true, duration };

      const samples = mergeChunks(chunks);
      const pcm = toPcm16(samples, sampleRate);
      return { pcm, duration, sampleRate };
    }
  }

  window.MicRecorder = MicRecorder;
  window.MicAudio = { pcmToBase64, toPcm16 };
})();
