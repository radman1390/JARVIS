'use strict';

// Tools the model can call. Low-risk tools run immediately. High-risk tools
// wait for a confirmation that can only come from the user in the renderer.
// Every call, approved or not, goes to a local JSONL log.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const MAX_OUTPUT = 12000;
const MAX_FILE_BYTES = 200 * 1024;
const MAX_LOG_ARG = 1200;
const APP_MODES = ['home', 'work', 'meeting', 'voice'];
const HOME_TOOLS = new Set([
  'get_system_info',
  'open_item',
  'clipboard_read',
  'clipboard_write',
  'set_volume',
  'set_timer',
]);

function clampInt(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.round(number)));
}

function normalizeArgs(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (error) {
      return {};
    }
  }
  return {};
}

function truncate(value, limit = MAX_OUTPUT) {
  const text = String(value == null ? '' : value);
  return text.length > limit ? `${text.slice(0, limit)}\n… (خروجی کوتاه شد)` : text;
}

function clipArg(value) {
  if (typeof value === 'string') return truncate(value, MAX_LOG_ARG);
  if (value && typeof value === 'object') {
    const result = {};
    for (const [key, item] of Object.entries(value)) result[key] = clipArg(item);
    return result;
  }
  return value;
}

function powerShellCommand(platform = process.platform, env = process.env) {
  if (env.JARVIS_PWSH) return env.JARVIS_PWSH;
  return platform === 'win32' ? 'powershell.exe' : 'pwsh';
}

function powerShellArgs(command, platform = process.platform) {
  const args = ['-NoProfile', '-NonInteractive'];
  if (platform === 'win32') args.push('-ExecutionPolicy', 'Bypass');
  args.push('-Command', command);
  return args;
}

function execFileAsync(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      {
        timeout: options.timeout,
        windowsHide: true,
        maxBuffer: 1024 * 1024,
        encoding: 'utf8',
        env: options.env || process.env,
        cwd: options.cwd,
      },
      (error, stdout, stderr) => {
        if (error) {
          error.stdout = stdout;
          error.stderr = stderr;
          reject(error);
          return;
        }
        resolve({ stdout, stderr });
      },
    );
  });
}

function stableId(prefix = 'tool') {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

const OCR_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$path = $env:JARVIS_OCR_PATH
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name.StartsWith('IAsyncOperation')
})[0]
function Await($task, $type) {
  $asTask = $asTaskGeneric.MakeGenericMethod($type)
  $netTask = $asTask.Invoke($null, @($task))
  $netTask.Wait(-1) | Out-Null
  $netTask.Result
}
$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($path)) ([Windows.Storage.StorageFile])
$stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $engine) { throw 'Windows OCR engine is not available.' }
$result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
$result.Text
`;

class ToolRegistry {
  constructor({
    userDataDir,
    platform = process.platform,
    shell = null,
    clipboard = null,
    desktopCapturer = null,
    requestConfirmation = null,
    onTimer = null,
    capture = null,
    ocr = null,
    now = () => Date.now(),
    exec = execFileAsync,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    mode = 'work',
  } = {}) {
    this.mode = APP_MODES.includes(mode) ? mode : 'work';
    this.userDataDir = userDataDir || path.join(os.tmpdir(), 'jarvis-tools');
    this.platform = platform;
    this.shell = shell;
    this.clipboard = clipboard;
    this.desktopCapturer = desktopCapturer;
    this.requestConfirmation = requestConfirmation;
    this.onTimer = onTimer;
    this.captureOverride = capture;
    this.ocrOverride = ocr;
    this.now = now;
    this.exec = exec;
    this.sleep = sleep;
    this.logFile = path.join(this.userDataDir, 'tool-log.jsonl');
    this.screenshotDir = path.join(this.userDataDir, 'screenshots');
    this.timers = new Map();
    this.tools = this._buildTools();
    this.byName = new Map(this.tools.map((tool) => [tool.name, tool]));
  }

  setMode(mode) {
    if (APP_MODES.includes(mode)) this.mode = mode;
    return this.mode;
  }

  isAvailable(name) {
    if (this.mode !== 'home' && this.mode !== 'voice') return true;
    return HOME_TOOLS.has(name);
  }

  definitions() {
    return this.tools.filter((tool) => this.isAvailable(tool.name)).map((tool) => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      },
    }));
  }

  get(name) {
    return this.byName.get(name) || null;
  }

  async execute(name, rawArgs, { source = 'model', signal = null } = {}) {
    const tool = this.get(name);
    const id = stableId('call');
    const args = normalizeArgs(rawArgs);
    if (!tool) {
      const result = { ok: false, text: `ابزار ناشناخته: ${name}` };
      this._log({ id, tool: String(name), args, risk: null, approved: false, ...result, source });
      return result;
    }
    if (!this.isAvailable(name)) {
      const result = {
        ok: false,
        rejected: true,
        text: 'این ابزار در حالت خانه در دسترس نیست. برای کارهای فایلی به حالت کار برو.',
      };
      this._log({ id, tool: name, args, risk: tool.risk, approved: false, ...result, source });
      return result;
    }

    const summary = tool.summarize(args);
    const mustConfirm = tool.risk === 'high' || this.mode === 'meeting';
    let approved = !mustConfirm;
    if (mustConfirm) {
      if (!this.requestConfirmation) {
        const result = { ok: false, text: 'برای این کار تأیید لازم است، اما پنجره‌ی تأیید در دسترس نیست.' };
        this._log({ id, tool: name, args, risk: tool.risk, approved: false, ...result, source });
        return result;
      }
      let decision = false;
      try {
        decision = await this.requestConfirmation({
          id,
          tool: name,
          title: tool.title,
          summary,
          risk: tool.risk,
          args: clipArg(args),
          createdAt: this.now(),
        });
      } catch (error) {
        decision = false;
      }
      approved = decision === true;
      if (!approved) {
        const result = { ok: false, rejected: true, text: 'کاربر با انجام این کار موافقت نکرد.' };
        this._log({ id, tool: name, args, risk: tool.risk, approved: false, ...result, source });
        return result;
      }
      if (signal?.aborted) {
        const result = { ok: false, rejected: true, text: 'پاسخ لغو شد.' };
        this._log({ id, tool: name, args, risk: tool.risk, approved: true, ...result, source });
        return result;
      }
    }

    try {
      const value = await tool.run(args, this);
      const result = {
        ok: value?.ok !== false,
        text: truncate(value?.text || ''),
        ...(value?.data ? { data: value.data } : {}),
      };
      this._log({ id, tool: name, args, risk: tool.risk, approved, ...result, source });
      return result;
    } catch (error) {
      const result = {
        ok: false,
        text: truncate(error?.userMessage || error?.message || 'اجرای ابزار انجام نشد.'),
      };
      this._log({ id, tool: name, args, risk: tool.risk, approved, ...result, source });
      return result;
    }
  }

  _log(entry) {
    try {
      fs.mkdirSync(this.userDataDir, { recursive: true });
      const confirmed =
        entry.risk === 'high' || this.mode === 'meeting'
          ? Boolean(entry.approved)
          : false;
      const line = JSON.stringify({
        time: new Date(this.now()).toISOString(),
        tool: entry.tool,
        args: clipArg(entry.args),
        risk: entry.risk || null,
        mode: this.mode,
        approved: Boolean(entry.approved),
        confirmed,
        ok: Boolean(entry.ok),
        rejected: Boolean(entry.rejected),
        result: truncate(entry.text || '', 2000),
        source: entry.source || 'model',
        id: entry.id,
      });
      fs.appendFileSync(this.logFile, `${line}\n`, 'utf8');
    } catch (error) {
      /* a full disk must not break a tool result */
    }
  }

  readLog(limit = 100) {
    const count = clampInt(limit, 1, 500, 100);
    try {
      const lines = fs.readFileSync(this.logFile, 'utf8').trim().split('\n').filter(Boolean);
      return lines
        .slice(-count)
        .map((line) => {
          try {
            return JSON.parse(line);
          } catch (error) {
            return null;
          }
        })
        .filter(Boolean)
        .reverse();
    } catch (error) {
      return [];
    }
  }

  dispose() {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  _buildTools() {
    return [
      {
        name: 'get_system_info',
        title: 'اطلاعات سیستم',
        risk: 'low',
        description:
          'Read the current local time, battery state, free disk space and the active application. Use this before guessing system facts.',
        parameters: { type: 'object', properties: {} },
        summarize: () => 'خواندن زمان، باتری، فضای دیسک و برنامه‌ی فعال.',
        run: async () => this._systemInfo(),
      },
      {
        name: 'read_file',
        title: 'خواندن فایل متنی',
        risk: 'low',
        description: 'Read a UTF-8 text file from the local disk. Use for text files only.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Absolute or user-relative file path.' },
          },
          required: ['path'],
        },
        summarize: (args) => `خواندن فایل:\n${String(args.path || '')}`,
        run: async (args) => {
          const filePath = this._path(args.path);
          const stat = await fs.promises.stat(filePath);
          if (!stat.isFile()) throw new Error('این مسیر یک فایل نیست.');
          if (stat.size > MAX_FILE_BYTES) throw new Error('فایل برای خواندن بزرگ‌تر از حد مجاز است.');
          const text = await fs.promises.readFile(filePath, 'utf8');
          return { text: truncate(text), data: { path: filePath, bytes: stat.size } };
        },
      },
      {
        name: 'make_directory',
        title: 'ساختن پوشه',
        risk: 'low',
        description: 'Create a directory, including its parents. Does not delete or overwrite files.',
        parameters: {
          type: 'object',
          properties: { path: { type: 'string', description: 'Directory path.' } },
          required: ['path'],
        },
        summarize: (args) => `ساختن پوشه:\n${String(args.path || '')}`,
        run: async (args) => {
          const dir = this._path(args.path);
          await fs.promises.mkdir(dir, { recursive: true });
          return { text: `پوشه ساخته شد: ${dir}`, data: { path: dir } };
        },
      },
      {
        name: 'write_file',
        title: 'نوشتن فایل متنی',
        risk: 'high',
        description:
          'Write UTF-8 text to a file. This changes the file and can overwrite existing content.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'File path.' },
            content: { type: 'string', description: 'Text to write.' },
          },
          required: ['path', 'content'],
        },
        summarize: (args) => {
          const content = String(args.content || '');
          const preview = content.length > 300 ? `${content.slice(0, 300)}…` : content;
          return `نوشتن فایل:\n${String(args.path || '')}\nحجم متن: ${Buffer.byteLength(
            content,
            'utf8',
          )} بایت\nاگر فایل از قبل باشد، محتوایش عوض می‌شود.\n\nنمونه‌ی متن:\n${preview}`;
        },
        run: async (args) => {
          const filePath = this._path(args.path);
          const content = String(args.content == null ? '' : args.content);
          if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) {
            throw new Error('متن برای نوشتن بزرگ‌تر از حد مجاز است.');
          }
          await fs.promises.writeFile(filePath, content, 'utf8');
          return { text: `فایل نوشته شد: ${filePath}`, data: { path: filePath } };
        },
      },
      {
        name: 'delete_path',
        title: 'حذف فایل یا پوشه',
        risk: 'high',
        description: 'Delete a file, or a directory and all of its content. This cannot be undone.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'File or directory path.' },
            recursive: { type: 'boolean', description: 'Allow deleting a directory.' },
          },
          required: ['path'],
        },
        summarize: (args) =>
          `حذف دائمی:\n${String(args.path || '')}${
            args.recursive ? '\nپوشه و همه‌ی محتوای آن حذف می‌شود.' : ''
          }`,
        run: async (args) => {
          const target = this._path(args.path);
          const parsed = path.parse(target);
          if (!target || target === parsed.root) throw new Error('حذف ریشه‌ی دیسک مجاز نیست.');
          const stat = await fs.promises.lstat(target);
          await fs.promises.rm(target, { recursive: Boolean(args.recursive), force: false });
          return {
            text: `${stat.isDirectory() ? 'پوشه' : 'فایل'} حذف شد: ${target}`,
            data: { path: target },
          };
        },
      },
      {
        name: 'open_item',
        title: 'باز کردن برنامه، فایل، پوشه یا آدرس',
        risk: 'low',
        description:
          'Open a web URL, local file, folder, or application name with the operating system.',
        parameters: {
          type: 'object',
          properties: {
            target: { type: 'string', description: 'URL, path, or application name.' },
          },
          required: ['target'],
        },
        summarize: (args) => `باز کردن:\n${String(args.target || '')}`,
        run: async (args) => this._open(String(args.target || '').trim()),
      },
      {
        name: 'screenshot',
        title: 'اسکرین‌شات صفحه',
        risk: 'low',
        description: 'Take a screenshot of the main screen and save it as a PNG file.',
        parameters: { type: 'object', properties: {} },
        summarize: () => 'گرفتن اسکرین‌شات از صفحه و ذخیره‌ی آن.',
        run: async () => {
          const shot = await this._capture();
          return { text: `اسکرین‌شات ذخیره شد: ${shot.path}`, data: shot };
        },
      },
      {
        name: 'ocr_screenshot',
        title: 'خواندن متن تصویر',
        risk: 'low',
        description:
          'Run local Windows OCR on a screenshot, or on an image path. Returns the recognized text.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Optional image path. If empty, take a screenshot.' },
          },
        },
        summarize: () => 'خواندن متن روی تصویر با OCR محلی.',
        run: async (args) => {
          let imagePath = args.path ? this._path(args.path) : '';
          if (!imagePath) {
            const shot = await this._capture();
            imagePath = shot.path;
          }
          const text = await this._ocr(imagePath);
          return { text: text ? truncate(text) : 'متنی روی تصویر پیدا نشد.', data: { path: imagePath } };
        },
      },
      {
        name: 'clipboard_read',
        title: 'خواندن کلیپ‌بورد',
        risk: 'low',
        description: 'Read the current text from the clipboard.',
        parameters: { type: 'object', properties: {} },
        summarize: () => 'خواندن متن کلیپ‌بورد.',
        run: async () => {
          if (!this.clipboard) throw new Error('کلیپ‌بورد در دسترس نیست.');
          const text = String(this.clipboard.readText() || '');
          return { text: text ? truncate(text) : 'کلیپ‌بورد خالی است.', data: { empty: !text } };
        },
      },
      {
        name: 'clipboard_write',
        title: 'نوشتن در کلیپ‌بورد',
        risk: 'low',
        description: 'Replace the clipboard text.',
        parameters: {
          type: 'object',
          properties: { text: { type: 'string', description: 'Text to copy.' } },
          required: ['text'],
        },
        summarize: (args) => `گذاشتن این متن در کلیپ‌بورد:\n${String(args.text || '').slice(0, 500)}`,
        run: async (args) => {
          if (!this.clipboard) throw new Error('کلیپ‌بورد در دسترس نیست.');
          const text = String(args.text == null ? '' : args.text);
          this.clipboard.writeText(text);
          return { text: 'متن در کلیپ‌بورد گذاشته شد.' };
        },
      },
      {
        name: 'set_volume',
        title: 'تنظیم صدای سیستم',
        risk: 'low',
        description: 'Turn the system volume up or down, or toggle mute.',
        parameters: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['up', 'down', 'mute'], description: 'Volume action.' },
          },
          required: ['action'],
        },
        summarize: (args) =>
          args.action === 'mute'
            ? 'قطع یا وصل کردن صدای سیستم.'
            : args.action === 'up'
              ? 'زیاد کردن صدای سیستم.'
              : 'کم کردن صدای سیستم.',
        run: async (args) => this._volume(String(args.action || '')),
      },
      {
        name: 'set_timer',
        title: 'تنظیم تایمر و یادآور',
        risk: 'low',
        description: 'Set a timer in seconds. The app shows the message and plays an alert when it ends.',
        parameters: {
          type: 'object',
          properties: {
            seconds: { type: 'integer', description: 'Delay in seconds (1 to 86400).' },
            message: { type: 'string', description: 'Reminder text.' },
          },
          required: ['seconds', 'message'],
        },
        summarize: (args) =>
          `تنظیم یادآور پس از ${clampInt(args.seconds, 1, 86400, 60)} ثانیه:\n${String(
            args.message || '',
          )}`,
        run: async (args) => {
          const seconds = clampInt(args.seconds, 1, 86400, 60);
          const message = String(args.message || '').trim().slice(0, 500) || 'یادآوری';
          const id = stableId('timer');
          const timer = setTimeout(() => {
            this.timers.delete(id);
            if (this.onTimer) this.onTimer({ id, seconds, message });
          }, seconds * 1000);
          if (typeof timer.unref === 'function') timer.unref();
          this.timers.set(id, timer);
          return {
            text: `یادآور برای ${seconds} ثانیه‌ی دیگر تنظیم شد.`,
            data: { id, seconds, message },
          };
        },
      },
      {
        name: 'run_powershell',
        title: 'اجرای دستور PowerShell',
        risk: 'high',
        description:
          'Run a PowerShell command and return its output. The user must approve it. Use only when no safer tool fits.',
        parameters: {
          type: 'object',
          properties: {
            command: { type: 'string', description: 'PowerShell command to run.' },
            timeoutMs: { type: 'integer', description: 'Timeout in milliseconds (1000 to 30000).' },
          },
          required: ['command'],
        },
        summarize: (args) =>
          `اجرای دستور PowerShell:\n${String(args.command || '')}\nمحدودیت زمان: ${clampInt(
            args.timeoutMs,
            1000,
            30000,
            10000,
          )} میلی‌ثانیه`,
        run: async (args) => {
          const command = String(args.command || '').trim();
          if (!command) throw new Error('دستور خالی است.');
          const timeout = clampInt(args.timeoutMs, 1000, 30000, 10000);
          return this._runPowerShell(command, timeout);
        },
      },
      {
        name: 'system_power',
        title: 'خاموش یا ری‌استارت کردن سیستم',
        risk: 'high',
        description: 'Shut down or restart the computer. This closes all applications.',
        parameters: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['shutdown', 'restart'], description: 'Power action.' },
          },
          required: ['action'],
        },
        summarize: (args) =>
          args.action === 'restart'
            ? 'ری‌استارت کردن کامپیوتر. همه‌ی برنامه‌ها بسته می‌شوند.'
            : 'خاموش کردن کامپیوتر. همه‌ی برنامه‌ها بسته می‌شوند.',
        run: async (args) => this._systemPower(String(args.action || '')),
      },
    ];
  }

  _path(value) {
    const text = String(value == null ? '' : value).trim();
    if (!text) throw new Error('مسیر خالی است.');
    return path.resolve(text);
  }

  async _runPowerShell(command, timeoutMs) {
    const commandPath = powerShellCommand(this.platform);
    try {
      const { stdout, stderr } = await this.exec(commandPath, powerShellArgs(command, this.platform), {
        timeout: timeoutMs,
      });
      const text = [stdout, stderr].filter(Boolean).join('\n').trim();
      return { text: text || 'دستور بدون خروجی تمام شد.' };
    } catch (error) {
      if (error.killed || error.signal === 'SIGTERM') {
        throw new Error(`زمان اجرا تمام شد (${timeoutMs} میلی‌ثانیه).`);
      }
      if (error.code === 'ENOENT') {
        throw new Error('PowerShell روی این سیستم پیدا نشد.');
      }
      const output = [error.stdout, error.stderr].filter(Boolean).join('\n').trim();
      throw new Error(output || `دستور PowerShell با خطا تمام شد (${error.code || 'unknown'}).`);
    }
  }

  async _systemInfo() {
    const now = new Date(this.now());
    const info = {
      time: new Intl.DateTimeFormat('fa-IR', {
        dateStyle: 'full',
        timeStyle: 'medium',
      }).format(now),
      iso: now.toISOString(),
      platform: this.platform,
      hostname: os.hostname(),
      uptimeMinutes: Math.round(os.uptime() / 60),
      battery: null,
      activeApp: null,
      diskFreeGB: null,
    };

    try {
      const stats = await fs.promises.statfs(this.platform === 'win32' ? 'C:' : '/');
      info.diskFreeGB = Math.round((stats.bfree * stats.bsize) / 1024 ** 3);
    } catch (error) {
      info.diskFreeGB = null;
    }

    if (this.platform === 'win32') {
      const script = [
        "$d = Get-CimInstance Win32_LogicalDisk -Filter \"DeviceID='C:'\" | Select-Object -First 1;",
        '$b = Get-CimInstance Win32_Battery | Select-Object -First 1;',
        '$p = Get-Process | Where-Object { $_.MainWindowTitle } | Select-Object -First 1;',
        '[pscustomobject]@{',
        '  freeGB = if ($d) { [math]::Round($d.FreeSpace / 1GB) } else { $null };',
        '  battery = if ($b) { $b.EstimatedChargeRemaining } else { $null };',
        '  activeApp = if ($p) { $p.MainWindowTitle } else { $null };',
        '} | ConvertTo-Json -Compress',
      ].join('\n');
      try {
        const result = await this._runPowerShell(script, 8000);
        const data = JSON.parse(result.text);
        if (data.freeGB != null) info.diskFreeGB = Number(data.freeGB);
        if (data.battery != null) info.battery = Number(data.battery);
        if (data.activeApp) info.activeApp = String(data.activeApp);
      } catch (error) {
        /* information is best effort */
      }
    } else {
      try {
        const battery = Number(
          (await fs.promises.readFile('/sys/class/power_supply/BAT0/capacity', 'utf8')).trim(),
        );
        if (Number.isFinite(battery)) info.battery = battery;
      } catch (error) {
        /* no battery on this machine */
      }
    }

    const lines = [
      `زمان: ${info.time}`,
      `سیستم: ${info.platform} — ${info.hostname}`,
      `فضای آزاد دیسک: ${info.diskFreeGB == null ? 'نامشخص' : `${info.diskFreeGB} گیگابایت`}`,
      `باتری: ${info.battery == null ? 'نامشخص' : `${info.battery}٪`}`,
      `برنامه‌ی فعال: ${info.activeApp || 'نامشخص'}`,
    ];
    return { text: lines.join('\n'), data: info };
  }

  async _open(target) {
    if (!target) throw new Error('مقصد خالی است.');
    if (/^https?:\/\//i.test(target)) {
      if (!this.shell) throw new Error('باز کردن لینک در دسترس نیست.');
      await this.shell.openExternal(target);
      return { text: `آدرس باز شد: ${target}` };
    }
    // Windows URI schemes such as ms-settings: or spotify: open through the shell.
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) && !/^[A-Za-z]:[\\/]/.test(target)) {
      if (!this.shell) throw new Error('باز کردن برنامه در دسترس نیست.');
      await this.shell.openExternal(target);
      return { text: `باز شد: ${target}` };
    }
    const resolved = path.resolve(target);
    if (fs.existsSync(resolved)) {
      if (!this.shell) throw new Error('باز کردن فایل در دسترس نیست.');
      const error = await this.shell.openPath(resolved);
      if (error) throw new Error(String(error));
      return { text: `باز شد: ${resolved}` };
    }
    if (target.includes('/') || target.includes('\\') || target.includes('..')) {
      throw new Error(`مسیر پیدا نشد: ${resolved}`);
    }
    // Application names go through cmd.exe on Windows, so reject shell syntax.
    if (!/^[\p{L}\p{N} ._-]+$/u.test(target)) {
      throw new Error('نام برنامه کاراکتر غیرمجاز دارد.');
    }
    if (this.platform === 'win32') {
      await this.exec('cmd.exe', ['/c', 'start', '', target], { timeout: 8000 });
    } else if (this.platform === 'darwin') {
      await this.exec('open', ['-a', target], { timeout: 8000 });
    } else {
      await this.exec('xdg-open', [target], { timeout: 8000 });
    }
    return { text: `برنامه باز شد: ${target}` };
  }

  // A screen picture as base64, for the cloud vision model.
  async captureForVision() {
    const shot = await this._capture();
    const bytes = await fs.promises.readFile(shot.path);
    return { path: shot.path, base64: bytes.toString('base64'), width: shot.width, height: shot.height };
  }

  async _capture() {
    if (this.captureOverride) return this.captureOverride();
    if (!this.desktopCapturer) throw new Error('گرفتن اسکرین‌شات در این حالت در دسترس نیست.');
    const sources = await this.desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 1920, height: 1080 },
    });
    const source = sources && sources[0];
    if (!source || !source.thumbnail || source.thumbnail.isEmpty()) {
      throw new Error('تصویری از صفحه گرفته نشد.');
    }
    fs.mkdirSync(this.screenshotDir, { recursive: true });
    const filePath = path.join(this.screenshotDir, `screen-${this.now()}.png`);
    fs.writeFileSync(filePath, source.thumbnail.toPNG());
    const size = source.thumbnail.getSize();
    return { path: filePath, width: size.width, height: size.height };
  }

  async _ocr(imagePath) {
    if (this.ocrOverride) return this.ocrOverride(imagePath);
    if (this.platform !== 'win32') {
      throw new Error('OCR محلی از موتور ویندوز استفاده می‌کند و روی این سیستم در دسترس نیست.');
    }
    if (!fs.existsSync(imagePath)) throw new Error('تصویر پیدا نشد.');
    const commandPath = powerShellCommand(this.platform);
    try {
      const { stdout } = await this.exec(commandPath, powerShellArgs(OCR_SCRIPT, this.platform), {
        timeout: 30000,
        env: { ...process.env, JARVIS_OCR_PATH: imagePath },
      });
      return String(stdout || '').trim();
    } catch (error) {
      throw new Error(
        error?.stderr?.trim() || 'خواندن متن تصویر انجام نشد. زبان OCR ویندوز را نصب کن.',
      );
    }
  }

  async _volume(action) {
    if (!['up', 'down', 'mute'].includes(action)) throw new Error('عملیات صدا معتبر نیست.');
    if (this.platform === 'win32') {
      const key = action === 'up' ? 175 : action === 'down' ? 174 : 173;
      const script = `$w = New-Object -ComObject WScript.Shell; 1..5 | ForEach-Object { $w.SendKeys([char]${key}) }`;
      await this._runPowerShell(script, 8000);
    } else if (this.platform === 'darwin') {
      const script =
        action === 'mute'
          ? 'set volume 0'
          : action === 'up'
            ? 'set volume output volume ((output volume of (get volume settings)) + 10)'
            : 'set volume output volume ((output volume of (get volume settings)) - 10)';
      await this.exec('osascript', ['-e', script], { timeout: 8000 });
    } else {
      const arg = action === 'mute' ? 'toggle' : action === 'up' ? '5%+' : '5%-';
      await this.exec('amixer', ['-q', 'sset', 'Master', arg], { timeout: 8000 });
    }
    return {
      text:
        action === 'mute'
          ? 'صدا قطع یا وصل شد.'
          : action === 'up'
            ? 'صدا زیاد شد.'
            : 'صدا کم شد.',
    };
  }

  async _systemPower(action) {
    if (action !== 'shutdown' && action !== 'restart') {
      throw new Error('عملیات سیستم معتبر نیست.');
    }
    if (this.platform === 'win32') {
      await this.exec('shutdown.exe', [action === 'restart' ? '/r' : '/s', '/t', '0'], {
        timeout: 8000,
      });
    } else if (this.platform === 'darwin') {
      await this.exec('osascript', ['-e', `tell app "System Events" to ${action === 'restart' ? 'restart' : 'shut down'}`], {
        timeout: 8000,
      });
    } else {
      await this.exec(action === 'restart' ? 'reboot' : 'poweroff', [], { timeout: 8000 });
    }
    return { text: action === 'restart' ? 'دستور ری‌استارت فرستاده شد.' : 'دستور خاموشی فرستاده شد.' };
  }
}

module.exports = {
  ToolRegistry,
  powerShellCommand,
  powerShellArgs,
  execFileAsync,
  OCR_SCRIPT,
  MAX_OUTPUT,
  MAX_FILE_BYTES,
};
