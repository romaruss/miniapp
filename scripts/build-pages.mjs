import { copyFileSync, cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

function copyFile(srcRel, dstRel) {
  const dst = path.join(dist, dstRel);
  mkdirSync(path.dirname(dst), { recursive: true });
  copyFileSync(path.join(root, srcRel), dst);
}

function copyDir(srcRel, dstRel) {
  const dst = path.join(dist, dstRel);
  mkdirSync(dst, { recursive: true });
  cpSync(path.join(root, srcRel), dst, { recursive: true });
}

// Landing
copyFile('app/static/index.html', 'index.html');

// Login
copyFile('app/static/login.html', 'login.html');
copyFile('app/static/login.html', 'login/index.html');

// Pollini
copyFile('app/apps/pollini/static/index.html', 'pollini/index.html');
copyFile('app/apps/pollini/static/quick.html', 'pollini/quick.html');
copyDir('app/apps/pollini/static', 'pollini/static');

// MassiMeteo
copyFile('app/apps/meteo/static/index.html', 'meteo/index.html');
copyFile('app/apps/meteo/static/widget.html', 'meteo/widget.html');
copyFile('app/apps/meteo/static/sw.js', 'meteo/sw.js');
copyDir('app/apps/meteo/static', 'meteo/static');

// Cloudflare Pages headers
writeFileSync(
  path.join(dist, '_headers'),
  [
    '/meteo/sw.js',
    '  Cache-Control: no-cache',
    '  Service-Worker-Allowed: /meteo/',
    '/meteo/static/manifest.json',
    '  Cache-Control: no-cache',
    '/login',
    '  Cache-Control: no-store',
    '/login.html',
    '  Cache-Control: no-store',
    '',
  ].join('\n')
);

console.log('Cloudflare Pages build completato in', dist);
