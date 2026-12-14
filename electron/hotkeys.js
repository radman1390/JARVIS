'use strict';

const { createHotkeyController } = require('./hotkey-logic');

// Starts the OS-wide key listener. It is optional: if the native hook cannot
// start, JARVIS keeps working with the microphone button.
function startHotkeys({ onStart, onStop, onCancel }) {
  let hook = null;
  let keydown = null;
  let keyup = null;

  try {
    // Loaded lazily so a missing native module cannot stop the app.
    const { uIOhook } = require('uiohook-napi');
    const controller = createHotkeyController({ onStart, onStop, onCancel });

    keydown = (event) => controller.handleKeyDown(event);
    keyup = (event) => controller.handleKeyUp(event);

    uIOhook.on('keydown', keydown);
    uIOhook.on('keyup', keyup);
    uIOhook.start();
    hook = uIOhook;
  } catch (error) {
    if (hook) {
      try {
        hook.off('keydown', keydown);
        hook.off('keyup', keyup);
        hook.stop();
      } catch (stopError) {
        /* ignore */
      }
    }
    return {
      available: false,
      error: error instanceof Error ? error.message : String(error),
      stop() {},
    };
  }

  return {
    available: true,
    error: '',
    stop() {
      try {
        hook.off('keydown', keydown);
        hook.off('keyup', keyup);
        hook.stop();
      } catch (error) {
        /* ignore */
      }
    },
  };
}

module.exports = { startHotkeys };
