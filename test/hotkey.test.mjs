import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  createHotkeyController,
  isTalkCombo,
  isCancelCombo,
  KEY_CODES,
} = require('../electron/hotkey-logic.js');

function setup() {
  const calls = [];
  const controller = createHotkeyController({
    onStart: () => calls.push('start'),
    onStop: () => calls.push('stop'),
    onCancel: () => calls.push('cancel'),
  });
  return { controller, calls };
}

const talkDown = { keycode: KEY_CODES.space, ctrlKey: true, altKey: true };
const talkUp = { keycode: KEY_CODES.space, ctrlKey: true, altKey: true };
const cancelDown = { keycode: KEY_CODES.x, ctrlKey: true, altKey: true };

test('push-to-talk starts on hold and stops on release', () => {
  const { controller, calls } = setup();

  controller.handleKeyDown(talkDown);
  assert.equal(controller.active, true);
  controller.handleKeyDown(talkDown); // key repeat
  assert.deepEqual(calls, ['start']);

  controller.handleKeyUp(talkUp);
  assert.equal(controller.active, false);
  assert.deepEqual(calls, ['start', 'stop']);

  controller.handleKeyUp(talkUp);
  assert.deepEqual(calls, ['start', 'stop']);
});

test('cancel shortcut discards an active recording', () => {
  const { controller, calls } = setup();
  controller.handleKeyDown(talkDown);
  controller.handleKeyDown(cancelDown);

  assert.equal(controller.active, false);
  assert.deepEqual(calls, ['start', 'cancel']);

  controller.handleKeyUp(talkUp);
  assert.deepEqual(calls, ['start', 'cancel']);
});

test('cancel does nothing when idle', () => {
  const { controller, calls } = setup();
  controller.handleKeyDown(cancelDown);
  assert.deepEqual(calls, []);
});

test('talk combo needs ctrl and alt', () => {
  assert.equal(isTalkCombo({ keycode: KEY_CODES.space, ctrlKey: true, altKey: true }), true);
  assert.equal(isTalkCombo({ keycode: KEY_CODES.space, ctrlKey: true, altKey: false }), false);
  assert.equal(isTalkCombo({ keycode: KEY_CODES.space, ctrlKey: false, altKey: true }), false);
  assert.equal(isCancelCombo({ keycode: KEY_CODES.x, ctrlKey: true, altKey: true }), true);
  assert.equal(isCancelCombo({ keycode: KEY_CODES.x, ctrlKey: true, altKey: false }), false);
});

test('releasing ctrl ends the recording', () => {
  const { controller, calls } = setup();
  controller.handleKeyDown(talkDown);
  controller.handleKeyUp({ keycode: KEY_CODES.ctrlLeft, altKey: true });

  assert.equal(controller.active, false);
  assert.deepEqual(calls, ['start', 'stop']);
});
