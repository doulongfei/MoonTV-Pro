/* eslint-disable @typescript-eslint/no-var-requires */
const fs = require('node:fs');
const path = require('node:path');

// Keep the ESM player's worker and the installed hls.js release in sync.
const hlsRoot = path.dirname(require.resolve('hls.js/package.json'));
const { version } = require(path.join(hlsRoot, 'package.json'));
const destination = path.join(__dirname, '..', 'public', 'player');
fs.mkdirSync(destination, { recursive: true });
for (const file of fs.readdirSync(destination)) {
  if (/^hls-[\d.]+\.worker\.js$/.test(file))
    fs.unlinkSync(path.join(destination, file));
}
fs.copyFileSync(
  path.join(hlsRoot, 'dist', 'hls.worker.js'),
  path.join(destination, `hls-${version}.worker.js`)
);
process.stdout.write(`Prepared hls.js ${version} worker\n`);
