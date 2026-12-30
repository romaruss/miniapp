import crypto from 'node:crypto';

const iterations = 100000;
const password = process.env.SITE_PASSWORD || crypto.randomBytes(15).toString('base64url');
const salt = crypto.randomBytes(16);
const derived = crypto.pbkdf2Sync(password, salt, iterations, 32, 'sha256').toString('base64url');
const hash = `pbkdf2$sha256$${iterations}$${salt.toString('base64url')}$${derived}`;
const sessionSecret = crypto.randomBytes(32).toString('base64url');
const widgetApiKey = crypto.randomBytes(32).toString('base64url');

console.log(`SITE_PASSWORD=${password}`);
console.log(`SITE_PASSWORD_HASH=${hash}`);
console.log(`SESSION_SECRET=${sessionSecret}`);
console.log(`WIDGET_API_KEY=${widgetApiKey}`);
