'use strict';

// Pure helpers used by the Electron main process. Kept free of `electron`
// imports so they can be unit tested in a normal Node process.

const TRAY_LABELS = Object.freeze({
  show: 'نمایش',
  quit: 'خروج',
});

function buildWindowOptions({
  platform = process.platform,
  preloadPath,
  iconPath,
  width = 460,
  height = 740,
} = {}) {
  return {
    width,
    height,
    minWidth: 380,
    minHeight: 580,
    frame: false,
    transparent: true,
    roundedCorners: true,
    hasShadow: true,
    resizable: true,
    maximizable: false,
    fullscreenable: false,
    backgroundColor: '#00000000',
    // Windows 11 system blur behind the glass surface.
    backgroundMaterial: platform === 'win32' ? 'acrylic' : 'none',
    title: 'JARVIS',
    show: false,
    autoHideMenuBar: true,
    skipTaskbar: false,
    ...(iconPath ? { icon: iconPath } : {}),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      // در پس‌زمینه هم تایمرها و میکروفون کند نشوند؛ دکمه‌ها پس از فوکوس از دست دادن باید کار کنند.
      backgroundThrottling: false,
    },
  };
}

function closeAction({ isQuitting }) {
  return isQuitting ? 'close' : 'hide';
}

function buildTrayTemplate({ onShow, onQuit }) {
  return [
    { label: TRAY_LABELS.show, click: onShow },
    { type: 'separator' },
    { label: TRAY_LABELS.quit, click: onQuit },
  ];
}

function normalizeQuestion(raw) {
  return String(raw == null ? '' : raw)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500)
    .trim();
}

function tempReply(question) {
  const text = normalizeQuestion(question);
  if (!text) return 'پیام خالی است. یک جمله بنویس.';

  const replies = [
    `«${text}» را گرفتم. این پاسخ آزمایشی است؛ هنوز به مغز اصلی وصل نیستم.`,
    `پیامت رسید: «${text}». مسیر ورودی و پاسخ سالم است.`,
    `دریافت شد. فعلاً فقط می‌توانم تأیید کنم که «${text}» به دستم رسیده.`,
  ];

  const length = Array.from(text).length;
  return replies[length % replies.length];
}

function delay(ms = 650) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

module.exports = {
  TRAY_LABELS,
  buildWindowOptions,
  closeAction,
  buildTrayTemplate,
  normalizeQuestion,
  tempReply,
  delay,
};
