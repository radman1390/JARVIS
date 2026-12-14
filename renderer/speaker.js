(function () {
  'use strict';

  // Plays streamed WAV chunks from the local Piper core, one after another.
  class Speaker {
    constructor(options = {}) {
      this.onLevel = options.onLevel || null;
      this.onState = options.onState || null;
      this.ctx = null;
      this.analyser = null;
      this.gain = null;
      this.queue = [];
      this.sources = new Set();
      this.playing = false;
      this.generation = 0;
      this.raf = 0;
      this.levelData = null;
    }

    get active() {
      return this.playing;
    }

    async _ensureContext() {
      if (!this.ctx) {
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        this.ctx = new AudioContextClass();
        this.analyser = this.ctx.createAnalyser();
        this.analyser.fftSize = 1024;
        this.analyser.smoothingTimeConstant = 0.6;
        this.gain = this.ctx.createGain();
        this.gain.gain.value = 1;
        this.analyser.connect(this.gain);
        this.gain.connect(this.ctx.destination);
        this.levelData = new Float32Array(this.analyser.fftSize);
      }
      if (this.ctx.state === 'suspended') {
        try {
          await this.ctx.resume();
        } catch (error) {
          /* the browser may keep audio suspended until a gesture */
        }
      }
    }

    async _decode(base64) {
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      return this.ctx.decodeAudioData(bytes.buffer);
    }

    async enqueue(base64) {
      if (!base64) return;
      await this._ensureContext();
      let buffer;
      try {
        buffer = await this._decode(base64);
      } catch (error) {
        return;
      }
      this.queue.push(buffer);
      if (!this.playing) this._start();
    }

    _start() {
      this.playing = true;
      this.generation += 1;
      const generation = this.generation;
      if (this.onState) this.onState(true);
      this._levelLoop();
      this._drain(generation);
    }

    async _drain(generation) {
      while (this.queue.length > 0 && generation === this.generation) {
        const buffer = this.queue.shift();
        await this._play(buffer);
      }
      if (generation === this.generation) {
        this.playing = false;
        if (this.raf) cancelAnimationFrame(this.raf);
        this.raf = 0;
        if (this.onLevel) this.onLevel(0);
        if (this.onState) this.onState(false);
      }
    }

    _play(buffer) {
      return new Promise((resolve) => {
        if (!this.ctx) {
          resolve();
          return;
        }
        const source = this.ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(this.analyser);
        this.sources.add(source);
        source.onended = () => {
          this.sources.delete(source);
          resolve();
        };
        source.start();
      });
    }

    _levelLoop() {
      if (!this.playing || !this.analyser) return;
      this.analyser.getFloatTimeDomainData(this.levelData);
      let sum = 0;
      for (let i = 0; i < this.levelData.length; i += 1) {
        sum += this.levelData[i] * this.levelData[i];
      }
      const rms = Math.sqrt(sum / this.levelData.length);
      const db = 20 * Math.log10(rms + 1e-8);
      const level = Math.max(0, Math.min(1, (db + 55) / 55));
      if (this.onLevel) this.onLevel(level);
      this.raf = requestAnimationFrame(() => this._levelLoop());
    }

    stop() {
      this.generation += 1;
      this.queue = [];
      for (const source of this.sources) {
        try {
          source.stop();
        } catch (error) {
          /* ignore */
        }
      }
      this.sources.clear();
      if (this.raf) cancelAnimationFrame(this.raf);
      this.raf = 0;
      if (this.playing) {
        this.playing = false;
        if (this.onState) this.onState(false);
      }
      if (this.onLevel) this.onLevel(0);
    }
  }

  window.JarvisSpeaker = Speaker;
})();
