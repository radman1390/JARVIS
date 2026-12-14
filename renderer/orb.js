(function () {
  'use strict';

  const TAU = Math.PI * 2;

  const PALETTES = {
    dark: {
      glow: '88, 226, 255',
      coreA: '#f4feff',
      coreB: '#5ce0ff',
      highlight: 'rgba(255, 255, 255, 0.5)',
    },
    light: {
      glow: '14, 143, 168',
      coreA: '#ffffff',
      coreB: '#63dcea',
      highlight: 'rgba(255, 255, 255, 0.85)',
    },
  };

  // The assistant voice uses a warm gold palette, clearly different from the
  // cyan listening state.
  const SPEAKING_PALETTES = {
    dark: {
      glow: '255, 186, 104',
      coreA: '#fff8ec',
      coreB: '#ffc46b',
      highlight: 'rgba(255, 255, 255, 0.6)',
    },
    light: {
      glow: '186, 108, 16',
      coreA: '#fffdf8',
      coreB: '#f2a63c',
      highlight: 'rgba(255, 255, 255, 0.85)',
    },
  };

  function createOrb(canvas) {
    const stub = { setTheme: function () {} };
    if (!canvas || typeof canvas.getContext !== 'function') return stub;

    const ctx = canvas.getContext('2d');
    if (!ctx) return stub;

    let width = 0;
    let height = 0;
    let theme = 'dark';
    let time = 0;
    let raf = 0;
    let lastFrame = 0;
    let level = 0;
    let levelTarget = 0;
    let mode = 'idle';
    let palette = PALETTES.dark;

    const reduced =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const motion = reduced ? 0.35 : 1;

    function drawArc(cx, cy, radius, start, span, rotation, alpha, lineWidth) {
      const p = palette;
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, radius, start + rotation, start + span + rotation);
      ctx.strokeStyle = `rgba(${p.glow}, ${alpha})`;
      ctx.lineWidth = lineWidth;
      ctx.lineCap = 'round';
      ctx.shadowColor = `rgba(${p.glow}, 0.5)`;
      ctx.shadowBlur = 10;
      ctx.stroke();
      ctx.restore();
    }

    function drawWave(cx, cy, radius, amplitude, lobes, speed, alpha, lineWidth) {
      const p = palette;
      ctx.beginPath();
      const steps = 132;
      for (let i = 0; i <= steps; i += 1) {
        const angle = (i / steps) * TAU;
        const wobble =
          Math.sin(angle * lobes + time * speed * motion) * amplitude * motion +
          Math.sin(angle * (lobes * 2 + 1) - time * speed * 0.65 * motion) * amplitude * 0.32;
        const r = radius + wobble;
        const x = cx + Math.cos(angle) * r;
        const y = cy + Math.sin(angle) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.strokeStyle = `rgba(${p.glow}, ${alpha})`;
      ctx.lineWidth = lineWidth;
      ctx.stroke();
    }

    function draw() {
      if (width < 2 || height < 2) return;

      const p = mode === 'speaking' ? SPEAKING_PALETTES[theme] : PALETTES[theme];
      palette = p;
      const pace = mode === 'speaking' ? 2.6 : mode === 'listening' ? 1.25 : 1;
      const cx = width / 2;
      const cy = height / 2;
      const base = Math.min(width, height) * 0.245;
      level += (levelTarget - level) * 0.18;
      const audio = Math.max(0, Math.min(1, level));
      const energy = mode === 'speaking' ? Math.max(audio, 0.22) : audio;
      const breath = 1 + 0.045 * Math.sin(time * 1.1) * motion + energy * 0.09;

      ctx.clearRect(0, 0, width, height);

      // Soft atmosphere around the orb.
      const halo = ctx.createRadialGradient(cx, cy, base * 0.15, cx, cy, base * 2.55);
      const haloAlpha = (theme === 'dark' ? 0.24 : 0.17) + energy * 0.18;
      halo.addColorStop(0, `rgba(${p.glow}, ${haloAlpha})`);
      halo.addColorStop(0.46, `rgba(${p.glow}, ${haloAlpha * 0.32})`);
      halo.addColorStop(1, `rgba(${p.glow}, 0)`);
      ctx.fillStyle = halo;
      ctx.fillRect(0, 0, width, height);

      // Breathing wave rings.
      drawWave(cx, cy, base * (1.42 + energy * 0.08), 4.6 + energy * 16, 6, 1.15 * pace, 0.4 + energy * 0.25, 1.1 + energy * 0.9);
      drawWave(cx, cy, base * (1.58 + energy * 0.1), 3.1 + energy * 10, 10, -0.85 * pace, 0.17 + energy * 0.25, 1);

      // Voice ring: visible while the microphone or the assistant voice is active.
      if (energy > 0.01) {
        drawArc(cx, cy, base * (1.36 + energy * 0.5), 0, TAU, 0, 0.12 + energy * 0.5, 1 + energy * 2.2);
      }

      // Rotating arcs.
      drawArc(cx, cy, base * 1.13, 0.15, 1.15, time * pace * 0.35 * motion, 0.48 + energy * 0.2, 1.4);
      drawArc(cx, cy, base * 1.13, 0.15 + Math.PI, 0.45, time * pace * 0.35 * motion, 0.2 + energy * 0.2, 1.2);
      drawArc(cx, cy, base * 1.27, 2.4, 0.7, -time * pace * 0.24 * motion, 0.26 + energy * 0.2, 1);

      // Core.
      const r = base * breath;
      ctx.save();
      ctx.shadowColor = `rgba(${p.glow}, 0.7)`;
      ctx.shadowBlur = base * (0.75 + energy * 0.9);
      const core = ctx.createRadialGradient(cx - r * 0.3, cy - r * 0.34, r * 0.04, cx, cy, r);
      core.addColorStop(0, p.coreA);
      core.addColorStop(0.42, p.coreB);
      core.addColorStop(0.78, `rgba(${p.glow}, 0.5)`);
      core.addColorStop(1, `rgba(${p.glow}, 0)`);
      ctx.fillStyle = core;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, TAU);
      ctx.fill();
      ctx.restore();

      // Slow inner arc.
      drawArc(cx, cy, r * 0.62, time * pace * 0.2 * motion, 2.1, 0.9, theme === 'dark' ? 0.32 : 0.24, 1);

      // Highlight.
      ctx.beginPath();
      ctx.ellipse(cx - r * 0.28, cy - r * 0.32, r * 0.3, r * 0.2, -0.5, 0, TAU);
      ctx.fillStyle = p.highlight;
      ctx.fill();

      // Orbiting sparks.
      for (let i = 0; i < 3; i += 1) {
        const angle = time * pace * 0.32 * motion + (i * TAU) / 3;
        const orbit = base * (1.5 + (i % 2) * 0.12);
        const x = cx + Math.cos(angle) * orbit;
        const y = cy + Math.sin(angle) * orbit * 0.92;
        ctx.beginPath();
        ctx.arc(x, y, 1.4 + i * 0.35, 0, TAU);
        ctx.fillStyle = `rgba(${p.glow}, ${0.55 - i * 0.12})`;
        ctx.shadowColor = `rgba(${p.glow}, 0.8)`;
        ctx.shadowBlur = 8;
        ctx.fill();
      }
      ctx.shadowBlur = 0;
    }

    function frame(now) {
      if (!lastFrame) lastFrame = now;
      const dt = Math.min(now - lastFrame, 64);
      lastFrame = now;
      time += (dt / 1000) * motion;
      draw();
      raf = requestAnimationFrame(frame);
    }

    function resize() {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = Math.max(1, Math.round(rect.width));
      height = Math.max(1, Math.round(rect.height));
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      draw();
    }

    function start() {
      if (raf) return;
      lastFrame = 0;
      raf = requestAnimationFrame(frame);
    }

    function pause() {
      if (!raf) return;
      cancelAnimationFrame(raf);
      raf = 0;
    }

    canvas.dataset.mode = 'idle';
    resize();
    start();

    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(resize);
      observer.observe(canvas);
    } else {
      window.addEventListener('resize', resize);
    }

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) pause();
      else start();
    });

    return {
      setTheme: function (next) {
        theme = next === 'light' ? 'light' : 'dark';
        draw();
      },
      setLevel: function (next) {
        const value = Number(next);
        levelTarget = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
      },
      setMode: function (next) {
        mode = next === 'speaking' || next === 'listening' ? next : 'idle';
        canvas.dataset.mode = mode;
        draw();
      },
      destroy: function () {
        pause();
      },
    };
  }

  window.JarvisOrb = { createOrb: createOrb };
})();
