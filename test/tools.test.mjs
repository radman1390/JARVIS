import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ToolRegistry, powerShellCommand } from '../electron/tools.js';

function tmpDir(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `jarvis-tools-${name}-`));
}

test('tool registry: low-risk real tools run without confirmation', async () => {
  const dir = tmpDir('low');
  const calls = [];
  const registry = new ToolRegistry({
    userDataDir: dir,
    platform: 'linux',
    requestConfirmation: async (request) => {
      calls.push(request);
      return true;
    },
  });

  const names = registry.definitions().map((item) => item.function.name);
  for (const name of [
    'get_system_info',
    'read_file',
    'write_file',
    'make_directory',
    'open_item',
    'screenshot',
    'ocr_screenshot',
    'clipboard_read',
    'clipboard_write',
    'set_volume',
    'set_timer',
    'run_powershell',
    'system_power',
  ]) {
    assert.ok(names.includes(name), `${name} must be defined`);
  }

  const info = await registry.execute('get_system_info', {});
  assert.equal(info.ok, true);
  assert.match(info.text, /زمان/);
  assert.match(info.text, /فضای آزاد/);

  const folder = path.join(dir, 'real-folder');
  const made = await registry.execute('make_directory', { path: folder });
  assert.equal(made.ok, true);
  assert.equal(fs.existsSync(folder), true);

  const file = path.join(folder, 'hello.txt');
  fs.writeFileSync(file, 'سلام رادمن', 'utf8');
  const read = await registry.execute('read_file', { path: file });
  assert.equal(read.ok, true);
  assert.equal(read.text, 'سلام رادمن');

  // Low-risk calls must not ask for confirmation.
  assert.equal(calls.length, 0);
  assert.ok(registry.readLog().length >= 3);
});

test('confirmation: a sensitive write is blocked without approval and runs with approval', async () => {
  const dir = tmpDir('confirm');
  let approved = false;
  const requests = [];
  const registry = new ToolRegistry({
    userDataDir: dir,
    platform: 'linux',
    requestConfirmation: async (request) => {
      requests.push(request);
      return approved;
    },
  });

  const file = path.join(dir, 'sensitive.txt');
  const denied = await registry.execute('write_file', { path: file, content: 'secret' });
  assert.equal(denied.ok, false);
  assert.equal(denied.rejected, true);
  assert.equal(fs.existsSync(file), false, 'a denied write must not touch the disk');
  assert.equal(requests.length, 1);
  assert.match(requests[0].summary, /نوشتن فایل/);
  assert.match(requests[0].summary, /عوض می‌شود/);

  approved = true;
  const allowed = await registry.execute('write_file', { path: file, content: 'تأیید شد' });
  assert.equal(allowed.ok, true);
  assert.equal(fs.readFileSync(file, 'utf8'), 'تأیید شد');

  const log = registry.readLog();
  const writeEntries = log.filter((entry) => entry.tool === 'write_file');
  assert.equal(writeEntries.length, 2);
  assert.equal(writeEntries.some((entry) => entry.approved === false), true);
  assert.equal(writeEntries.some((entry) => entry.approved === true), true);
  assert.ok(writeEntries.every((entry) => entry.time && entry.result));
});

test('modes: home limits tools and meeting requires confirmation for every tool', async () => {
  const dir = tmpDir('modes');
  const confirmed = [];
  let allow = false;
  const registry = new ToolRegistry({
    userDataDir: dir,
    platform: 'linux',
    mode: 'home',
    requestConfirmation: async (request) => {
      confirmed.push(request);
      return allow;
    },
  });

  const homeNames = registry.definitions().map((item) => item.function.name);
  assert.ok(homeNames.includes('get_system_info'));
  assert.equal(homeNames.includes('write_file'), false);
  assert.equal(homeNames.includes('run_powershell'), false);
  const blocked = await registry.execute('write_file', { path: path.join(dir, 'x.txt'), content: 'x' });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.rejected, true);
  assert.equal(confirmed.length, 0, 'a blocked home tool must not ask for approval');
  assert.equal(fs.existsSync(path.join(dir, 'x.txt')), false);

  registry.setMode('meeting');
  assert.equal(registry.definitions().length >= 14, true);
  const denied = await registry.execute('get_system_info', {});
  assert.equal(denied.ok, false);
  assert.equal(denied.rejected, true);
  assert.equal(confirmed.length, 1, 'meeting must ask even for a low-risk tool');
  assert.match(confirmed[0].summary, /زمان|باتری/);

  allow = true;
  const allowed = await registry.execute('get_system_info', {});
  assert.equal(allowed.ok, true);
  assert.match(allowed.text, /زمان/);
  assert.equal(confirmed.length, 2);

  registry.setMode('work');
  const workNames = registry.definitions().map((item) => item.function.name);
  assert.ok(workNames.includes('write_file'));
});

test('open, clipboard, screenshot and OCR seams work without a desktop', async () => {
  const dir = tmpDir('seams');
  const opened = [];
  const copied = [];
  const captured = path.join(dir, 'shot.png');
  fs.writeFileSync(captured, 'fake-png');
  const registry = new ToolRegistry({
    userDataDir: dir,
    platform: 'linux',
    shell: {
      openExternal: async (url) => opened.push({ url }),
      openPath: async (file) => {
        opened.push({ file });
        return '';
      },
    },
    clipboard: {
      readText: () => 'متن کلیپ‌بورد',
      writeText: (text) => copied.push(text),
    },
    capture: async () => ({ path: captured, width: 1280, height: 720 }),
    ocr: async (file) => `متن خوانده‌شده از ${path.basename(file)}`,
  });

  const url = await registry.execute('open_item', { target: 'https://example.com' });
  assert.equal(url.ok, true);
  assert.equal(opened[0].url, 'https://example.com');

  const read = await registry.execute('clipboard_read', {});
  assert.equal(read.text, 'متن کلیپ‌بورد');
  await registry.execute('clipboard_write', { text: 'متن جدید' });
  assert.deepEqual(copied, ['متن جدید']);

  const shot = await registry.execute('screenshot', {});
  assert.equal(shot.ok, true);
  assert.equal(shot.data.path, captured);

  const ocr = await registry.execute('ocr_screenshot', { path: captured });
  assert.equal(ocr.ok, true);
  assert.match(ocr.text, /shot\.png/);
});

test('volume and timer seams use the platform command and the timer callback', async () => {
  const dir = tmpDir('volume');
  const commands = [];
  const timers = [];
  const registry = new ToolRegistry({
    userDataDir: dir,
    platform: 'win32',
    exec: async (command, args) => {
      commands.push({ command, args });
      return { stdout: 'ok', stderr: '' };
    },
    onTimer: (timer) => timers.push(timer),
  });

  const volume = await registry.execute('set_volume', { action: 'up' });
  assert.equal(volume.ok, true);
  assert.ok(commands.some((item) => item.args.join(' ').includes('WScript.Shell')));

  const timer = await registry.execute('set_timer', { seconds: 1, message: 'آب بخور' });
  assert.equal(timer.ok, true);
  assert.match(timer.text, /1/);
  await new Promise((resolve) => setTimeout(resolve, 1150));
  assert.equal(timers.length, 1);
  assert.equal(timers[0].message, 'آب بخور');

  const log = registry.readLog();
  assert.equal(log.some((entry) => entry.tool === 'set_volume'), true);
  assert.equal(log.some((entry) => entry.tool === 'set_timer'), true);
  registry.dispose();
});

const realPowerShell = powerShellCommand('linux', process.env);
const hasPowerShell = fs.existsSync(realPowerShell);

test(
  'a real safe PowerShell command runs only after confirmation',
  { skip: !hasPowerShell && 'PowerShell is not installed in this test environment' },
  async () => {
    const dir = tmpDir('ps');
    let approved = false;
    const registry = new ToolRegistry({
      userDataDir: dir,
      platform: 'linux',
      requestConfirmation: async () => approved,
    });
    const command = 'Write-Output "JARVIS-PS-OK"';

    const denied = await registry.execute('run_powershell', { command });
    assert.equal(denied.ok, false);
    assert.equal(denied.rejected, true);

    approved = true;
    const allowed = await registry.execute('run_powershell', { command, timeoutMs: 10000 });
    assert.equal(allowed.ok, true);
    assert.match(allowed.text, /JARVIS-PS-OK/);

    const timed = await registry.execute('run_powershell', {
      command: 'Start-Sleep -Seconds 5',
      timeoutMs: 1000,
    });
    assert.equal(timed.ok, false);
    assert.match(timed.text, /زمان اجرا/);
  },
);
