import {
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  buildLogoutCookie,
  buildSessionCookie,
  createSessionToken,
  parseCookies,
  safeStringEqual,
  sanitizeNext,
  verifyPassword,
  verifySessionToken,
} from './_lib/auth.js';
import { handleWeatherRequest } from './_lib/weather.js';

const DEFAULT_BACKEND = 'https://miniapp.romaruss.freeddns.org';
const LOGIN_PATHS = new Set(['/login', '/login/', '/login.html']);

function json(data, init = {}) {
  const headers = new Headers(init.headers || {});
  if (!headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json; charset=utf-8');
  }
  headers.set('Cache-Control', 'no-store');
  return new Response(JSON.stringify(data), {
    status: init.status || 200,
    headers,
  });
}

function redirect(location, status = 302, extraHeaders = {}) {
  const headers = new Headers(extraHeaders);
  headers.set('Location', location);
  headers.set('Cache-Control', 'no-store');
  return new Response(null, { status, headers });
}

function isApiPath(pathname) {
  return pathname.startsWith('/pollini/api/') || pathname.startsWith('/meteo/api/');
}

function getSessionSecret(env) {
  return String(env.SESSION_SECRET || '');
}

async function hasValidSession(request, env) {
  const secret = getSessionSecret(env);
  if (!secret) return false;
  const cookies = parseCookies(request.headers.get('Cookie') || '');
  const token = cookies[SESSION_COOKIE];
  if (!token) return false;
  return !!(await verifySessionToken(token, secret));
}

function getWidgetApiKey(env) {
  return String(env.WIDGET_API_KEY || '').trim();
}

function hasValidMachineKey(request, env) {
  const expected = getWidgetApiKey(env);
  if (!expected) return false;
  const headerKey = (request.headers.get('X-API-Key') || '').trim();
  const authorization = request.headers.get('Authorization') || '';
  const bearer = authorization.toLowerCase().startsWith('bearer ')
    ? authorization.slice(7).trim()
    : '';
  return (
    (headerKey.length > 0 && safeStringEqual(headerKey, expected)) ||
    (bearer.length > 0 && safeStringEqual(bearer, expected))
  );
}

async function handleLogin(request, env, url) {
  const storedHash = String(env.SITE_PASSWORD_HASH || '');
  const sessionSecret = getSessionSecret(env);
  if (!storedHash || !sessionSecret) {
    return json({ detail: 'Accesso non configurato sul server' }, { status: 503 });
  }

  let body = null;
  const contentType = (request.headers.get('Content-Type') || '').toLowerCase();
  try {
    if (contentType.includes('application/json')) {
      body = await request.json();
    } else {
      const form = await request.formData();
      body = {
        password: form.get('password'),
        next: form.get('next'),
      };
    }
  } catch {
    return json({ detail: 'Richiesta non valida' }, { status: 400 });
  }

  const password = body && typeof body.password === 'string' ? body.password : '';
  if (!password) {
    return json({ detail: 'Inserisci la password' }, { status: 400 });
  }

  const valid = await verifyPassword(password, storedHash);
  if (!valid) {
    await new Promise((resolve) => setTimeout(resolve, 350));
    return json({ detail: 'Password non corretta' }, { status: 401 });
  }

  const token = await createSessionToken(sessionSecret);
  const headers = new Headers({ 'Cache-Control': 'no-store' });
  headers.append(
    'Set-Cookie',
    buildSessionCookie(token, {
      secure: url.protocol === 'https:',
      maxAge: SESSION_TTL_SECONDS,
    })
  );
  return json(
    { ok: true, next: sanitizeNext(body && body.next) },
    { status: 200, headers }
  );
}

function handleLogout(url, { jsonResponse = false } = {}) {
  const clearCookie = buildLogoutCookie({ secure: url.protocol === 'https:' });
  const headers = new Headers({ 'Set-Cookie': clearCookie, 'Cache-Control': 'no-store' });
  if (jsonResponse) {
    headers.set('Content-Type', 'application/json; charset=utf-8');
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
  }
  headers.set('Location', '/login');
  return new Response(null, { status: 302, headers });
}

async function proxyToBackend(context, { stripApiKey }) {
  const { request, env } = context;
  const url = new URL(request.url);
  const base = String(env.BACKEND_ORIGIN || DEFAULT_BACKEND).replace(/\/+$/, '');
  const target = new URL(url.pathname + url.search, base);
  const headers = new Headers(request.headers);
  for (const h of ['host', 'content-length', 'cf-connecting-ip', 'cf-ray']) {
    headers.delete(h);
  }
  if (stripApiKey) {
    headers.delete('x-api-key');
    if ((headers.get('Authorization') || '').toLowerCase().startsWith('bearer ')) {
      headers.delete('Authorization');
    }
  }
  headers.set('x-forwarded-host', url.host);
  headers.set('x-forwarded-proto', url.protocol.replace(':', ''));

  const init = { method: request.method, headers, redirect: 'manual' };
  if (!['GET', 'HEAD'].includes(request.method)) init.body = request.body;

  try {
    const upstream = await fetch(target.toString(), init);
    const outHeaders = new Headers(upstream.headers);
    for (const h of [
      'content-encoding',
      'content-length',
      'transfer-encoding',
      'connection',
      'keep-alive',
    ]) {
      outHeaders.delete(h);
    }
    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: outHeaders,
    });
  } catch (err) {
    const message = err && err.message ? err.message : 'errore di rete';
    return json(
      { detail: `Backend non raggiungibile (${base}): ${message}` },
      { status: 502 }
    );
  }
}

export async function onRequest(context) {
  const { request, env, next } = context;
  const url = new URL(request.url);
  const { pathname, search, protocol } = url;
  const method = request.method;

  if (pathname === '/health') {
    return Response.json({
      status: 'ok',
      apps: ['pollini', 'meteo'],
      hosting: 'cloudflare-pages',
    });
  }

  if (pathname === '/logout') {
    return handleLogout(url);
  }

  if (pathname === '/api/auth/login') {
    if (method !== 'POST') {
      return json({ detail: 'Metodo non consentito' }, { status: 405, headers: { Allow: 'POST' } });
    }
    return handleLogin(request, env, url);
  }

  if (pathname === '/api/auth/logout') {
    if (method !== 'POST') {
      return json({ detail: 'Metodo non consentito' }, { status: 405, headers: { Allow: 'POST' } });
    }
    return handleLogout(url, { jsonResponse: true });
  }

  if (pathname === '/api/auth/token') {
    if (method !== 'GET') {
      return json({ detail: 'Metodo non consentito' }, { status: 405, headers: { Allow: 'GET' } });
    }
    if (!(await hasValidSession(request, env))) {
      return json({ detail: 'Autenticazione richiesta' }, { status: 401 });
    }
    const token = getWidgetApiKey(env);
    if (!token) {
      return json({ detail: 'Token widget non configurato' }, { status: 404 });
    }
    return json({ token });
  }

  const publicPwaAsset = pathname === '/meteo/static/manifest.json'
    || pathname === '/meteo/sw.js'
    || pathname.startsWith('/meteo/static/icons/');
  if ((method === 'GET' || method === 'HEAD') && publicPwaAsset) {
    return next();
  }

  const sessionValid = await hasValidSession(request, env);

  if (LOGIN_PATHS.has(pathname)) {
    if (sessionValid) {
      return redirect(sanitizeNext(url.searchParams.get('next')), 302);
    }
    return next();
  }

  if (isApiPath(pathname)) {
    const machineValid = hasValidMachineKey(request, env);
    if (!sessionValid && !machineValid) {
      return json({ detail: 'Autenticazione richiesta' }, { status: 401 });
    }
    if (pathname === '/meteo/api/weather' && method === 'GET') {
      return handleWeatherRequest(context);
    }
    return proxyToBackend(context, { stripApiKey: !machineValid });
  }

  if (!sessionValid) {
    if (method === 'GET' || method === 'HEAD') {
      const nextPath = sanitizeNext(pathname + search);
      return redirect(`/login?next=${encodeURIComponent(nextPath)}`, 302);
    }
    return json({ detail: 'Autenticazione richiesta' }, { status: 401 });
  }

  return next();
}
