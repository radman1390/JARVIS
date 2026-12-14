'use strict';

// Copies the Vazirmatn Persian font files used by the renderer.

const fs = require('node:fs');
const path = require('node:path');

const sourceDir = path.join(__dirname, '..', 'node_modules', '@fontsource', 'vazirmatn', 'files');
const targetDir = path.join(__dirname, '..', 'renderer', 'fonts');

fs.mkdirSync(targetDir, { recursive: true });

const weights = [300, 400, 500, 600, 700];
for (const weight of weights) {
  const source = path.join(sourceDir, `vazirmatn-arabic-${weight}-normal.woff2`);
  const target = path.join(targetDir, `Vazirmatn-${weight}.woff2`);
  fs.copyFileSync(source, target);
}

console.log(`fonts: copied ${weights.length} files to renderer/fonts`);
