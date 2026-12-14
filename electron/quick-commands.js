'use strict';

// Fast, model-free handling of short everyday commands such as
// "یوتیوب رو باز کن" or "سرچ کن هواشناسی". These never reach the brain model.

const SITES = [
  { aliases: ['یوتیوب', 'یوتوب', 'youtube'], url: 'https://www.youtube.com', search: 'https://www.youtube.com/results?search_query=' },
  { aliases: ['گوگل مپ', 'نقشه گوگل', 'google maps', 'نقشه'], url: 'https://www.google.com/maps', search: 'https://www.google.com/maps/search/' },
  { aliases: ['گوگل', 'google'], url: 'https://www.google.com', search: 'https://www.google.com/search?q=' },
  { aliases: ['جیمیل', 'جی میل', 'ایمیل', 'gmail'], url: 'https://mail.google.com', search: 'https://www.google.com/search?q=' },
  { aliases: ['اینستاگرام', 'اینستا', 'instagram'], url: 'https://www.instagram.com', search: 'https://www.google.com/search?q=site%3Ainstagram.com+' },
  { aliases: ['تلگرام', 'telegram'], url: 'https://web.telegram.org', search: 'https://www.google.com/search?q=site%3Atelegram.org+' },
  { aliases: ['واتساپ', 'واتس اپ', 'whatsapp'], url: 'https://web.whatsapp.com', search: 'https://www.google.com/search?q=site%3Awhatsapp.com+' },
  { aliases: ['ویکی پدیا', 'ویکی‌پدیا', 'wikipedia'], url: 'https://fa.wikipedia.org', search: 'https://fa.wikipedia.org/w/index.php?search=' },
  { aliases: ['گیت هاب', 'گیت‌هاب', 'github'], url: 'https://github.com', search: 'https://github.com/search?q=' },
  { aliases: ['آپارات', 'aparat'], url: 'https://www.aparat.com', search: 'https://www.aparat.com/search?q=' },
  { aliases: ['دیجی کالا', 'دیجی‌کالا', 'digikala'], url: 'https://www.digikala.com', search: 'https://www.digikala.com/search/?q=' },
  { aliases: ['توییتر', 'ایکس', 'twitter', 'x'], url: 'https://x.com', search: 'https://www.google.com/search?q=site%3Ax.com+' },
  { aliases: ['فیسبوک', 'facebook'], url: 'https://www.facebook.com', search: 'https://www.google.com/search?q=site%3Afacebook.com+' },
  { aliases: ['لینکدین', 'linkedin'], url: 'https://www.linkedin.com', search: 'https://www.google.com/search?q=site%3Alinkedin.com+' },
  { aliases: ['هواشناسی', 'وضع هوا', 'weather'], url: 'https://www.google.com/search?q=هواشناسی', search: 'https://www.google.com/search?q=هواشناسی+' },
  { aliases: ['ترجمه', 'ترجمه گوگل', 'translate'], url: 'https://translate.google.com', search: 'https://translate.google.com/?sl=auto&tl=fa&text=' },
  { aliases: ['بله', 'بله مسنجر'], url: 'https://web.bale.ai', search: 'https://www.google.com/search?q=' },
  { aliases: ['ایتا', 'ایتا مسنجر'], url: 'https://web.eitaa.com', search: 'https://www.google.com/search?q=' },
  { aliases: ['روبیکا'], url: 'https://rubika.ir', search: 'https://www.google.com/search?q=' },
];

// Windows programs that open with a short name.
const APPS = [
  { aliases: ['نوت پد', 'نوت‌پد', 'notepad'], target: 'notepad' },
  { aliases: ['ماشین حساب', 'calculator', 'calc'], target: 'calc' },
  { aliases: ['نقاشی', 'پینت', 'paint', 'mspaint'], target: 'mspaint' },
  { aliases: ['تنظیمات', 'settings'], target: 'ms-settings:' },
  { aliases: ['فایل ها', 'فایل‌ها', 'اکسپلورر', 'explorer', 'پوشه ها'], target: 'explorer' },
  { aliases: ['کروم', 'chrome'], target: 'chrome' },
  { aliases: ['اج', 'edge', 'مایکروسافت اج'], target: 'msedge' },
  { aliases: ['فایرفاکس', 'firefox'], target: 'firefox' },
  { aliases: ['ورد', 'word'], target: 'winword' },
  { aliases: ['اکسل', 'excel'], target: 'excel' },
  { aliases: ['پاورپوینت', 'powerpoint'], target: 'powerpnt' },
  { aliases: ['اسپاتیفای', 'spotify'], target: 'spotify:' },
  { aliases: ['وی ال سی', 'vlc'], target: 'vlc' },
  { aliases: ['ترمینال', 'terminal', 'windows terminal'], target: 'wt' },
  { aliases: ['پیام رسان', 'تله گرام'], target: 'telegram' },
  { aliases: ['پینت ۳ دی', 'paint 3d'], target: 'mspaint' },
];

const OPEN_VERBS = ['باز کن', 'بازکن', 'برو به', 'بریم به', 'برو', 'اوپن', 'باز کنی', 'open'];
const SEARCH_VERBS = [
  'سرچ کن',
  'سرچ',
  'جستجو کن',
  'جست‌وجو کن',
  'جست و جو کن',
  'جستجو',
  'بگرد',
  'پیدا کن',
  'search',
];
const FILLERS = ['لطفا', 'لطفاً', 'میشه', 'می‌شه', 'برام', 'برای من', 'رو', 'را', 'یه', 'یک'];

function cleanText(text) {
  let value = String(text == null ? '' : text)
    .replace(/[\u200c\u200f\u200e]/g, ' ')
    .replace(/[؟?!,،؛:"'«»]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  for (const filler of FILLERS) {
    value = value.replace(new RegExp(`(^|\\s)${filler}(?=\\s|$)`, 'g'), ' ');
  }
  return value.replace(/\s+/g, ' ').trim();
}

function findSite(query) {
  const text = ` ${query} `;
  return (
    SITES.find((site) => site.aliases.some((alias) => text.includes(` ${alias} `))) || null
  );
}

function findApp(query) {
  const text = ` ${query} `;
  return APPS.find((app) => app.aliases.some((alias) => text.includes(` ${alias} `))) || null;
}

function withoutNames(query, site, app) {
  const tokens = String(query || '').split(' ').filter(Boolean);
  const names = [...(site ? site.aliases : []), ...(app ? app.aliases : [])];
  for (const name of names) {
    const parts = name.split(' ').filter(Boolean);
    for (let i = 0; i <= tokens.length - parts.length; i += 1) {
      if (parts.every((part, index) => tokens[i + index] === part)) {
        tokens.splice(i, parts.length);
        i -= 1;
      }
    }
  }
  return tokens.join(' ').replace(/\s+/g, ' ').trim();
}

function looksLikeUrl(query) {
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/.test(query) && !/\s/.test(query);
}

function isScreenLook(text) {
  const value = cleanText(text);
  if (!value) return false;
  const patterns = [
    'صفحه مو ببین',
    'صفحه م رو ببین',
    'صفحه ام رو ببین',
    'صفحه رو ببین',
    'صفحه را ببین',
    'صفحه من رو ببین',
    'صفحه من را ببین',
    'صفحه رو نگاه کن',
    'صفحه مو نگاه کن',
    'ببین صفحه',
    'صفحه را نگاه کن',
    'screen look',
    'look at my screen',
  ];
  return patterns.some((pattern) => value.includes(cleanText(pattern))) || /(^|\s)صفحه(\s|$)/.test(value) && /(ببین|نگاه)/.test(value);
}

function stripVerb(query, verbs) {
  for (const verb of verbs) {
    if (query.startsWith(`${verb} `)) return { verb, rest: query.slice(verb.length + 1).trim() };
    if (query.endsWith(` ${verb}`)) return { verb, rest: query.slice(0, -verb.length - 1).trim() };
  }
  return null;
}

function buildSearchUrl(site, terms) {
  const template = (site && site.search) || 'https://www.google.com/search?q=';
  return `${template}${encodeURIComponent(terms)}`;
}

function matchQuickCommand(rawText) {
  const original = String(rawText == null ? '' : rawText).trim();
  if (!original || original.length > 120) return null;
  if (isScreenLook(original)) return { kind: 'screen' };

  const text = cleanText(original);
  if (!text) return null;

  const searchHit = stripVerb(text, SEARCH_VERBS);
  if (searchHit) {
    const site = findSite(searchHit.rest);
    const terms = withoutNames(searchHit.rest, site, null);
    if (!terms) {
      return {
        kind: 'open',
        target: site ? site.url : 'https://www.google.com',
        reply: site ? `${site.aliases[0]} را باز کردم.` : 'گوگل را باز کردم.',
      };
    }
    const url = buildSearchUrl(site, terms);
    return {
      kind: 'search',
      target: url,
      reply: site ? `«${terms}» را در ${site.aliases[0]} جست‌وجو کردم.` : `«${terms}» را در وب جست‌وجو کردم.`,
    };
  }

  const openHit = stripVerb(text, OPEN_VERBS);
  if (openHit) {
    let query = openHit.rest;
    if (!query) {
      return { kind: 'open', target: 'https://www.google.com', reply: 'گوگل را باز کردم.' };
    }
    const site = findSite(query);
    if (site) {
      const terms = withoutNames(query, site, null);
      const target = terms ? buildSearchUrl(site, terms) : site.url;
      return {
        kind: 'open',
        target,
        reply: terms
          ? `«${terms}» را در ${site.aliases[0]} باز کردم.`
          : `${site.aliases[0]} را باز کردم.`,
      };
    }
    const app = findApp(query);
    if (app) {
      return { kind: 'open', target: app.target, reply: `${app.aliases[0]} را باز کردم.` };
    }
    if (looksLikeUrl(query)) {
      return { kind: 'open', target: `https://${query.replace(/^https?:\/\//, '')}`, reply: 'سایت را باز کردم.' };
    }
    const url = buildSearchUrl(null, query);
    return { kind: 'search', target: url, reply: `«${query}» را در وب جست‌وجو کردم.` };
  }

  return null;
}

module.exports = {
  matchQuickCommand,
  isScreenLook,
  cleanText,
  SITES,
  APPS,
};
