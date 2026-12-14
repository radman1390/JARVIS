'use strict';

// Keyboard logic for the global push-to-talk shortcut. This module has no
// native dependencies so it can be tested in a normal Node process.

const KEY_CODES = Object.freeze({
  space: 57,
  x: 45,
  ctrlLeft: 29,
  ctrlRight: 3613,
  altLeft: 56,
  altRight: 3640,
});

const STOP_CODES = new Set([
  KEY_CODES.space,
  KEY_CODES.ctrlLeft,
  KEY_CODES.ctrlRight,
  KEY_CODES.altLeft,
  KEY_CODES.altRight,
]);

function hasCtrl(event) {
  return Boolean(event.ctrlKey) || event.keycode === KEY_CODES.ctrlLeft || event.keycode === KEY_CODES.ctrlRight;
}

function hasAlt(event) {
  return Boolean(event.altKey) || event.keycode === KEY_CODES.altLeft || event.keycode === KEY_CODES.altRight;
}

function isTalkCombo(event) {
  return Boolean(event) && hasCtrl(event) && hasAlt(event) && event.keycode === KEY_CODES.space;
}

function isCancelCombo(event) {
  return Boolean(event) && hasCtrl(event) && hasAlt(event) && event.keycode === KEY_CODES.x;
}

function createHotkeyController({ onStart, onStop, onCancel }) {
  let active = false;

  return {
    get active() {
      return active;
    },
    handleKeyDown(event) {
      if (!event) return;
      if (isCancelCombo(event)) {
        if (active) {
          active = false;
          onCancel();
        }
        return;
      }
      if (!active && isTalkCombo(event)) {
        active = true;
        onStart();
      }
    },
    handleKeyUp(event) {
      if (!active || !event) return;
      if (STOP_CODES.has(event.keycode)) {
        active = false;
        onStop();
      }
    },
  };
}

module.exports = {
  KEY_CODES,
  isTalkCombo,
  isCancelCombo,
  createHotkeyController,
};
