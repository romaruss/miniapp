const DEFAULT_BACKEND = 'https://miniapp.romaruss.freeddns.org';

export async function onRequest(context) {
  const { request, env, next } = context;
  const url = new URL(request.url);

  if (url.pathname === '/health') {
    return Response.json({ status: 'ok', apps: ['pollini', 'meteo'], hosting: 'cloudflare-pages' });
  }

  const isApi =
    url.pathname.startsWith('/pollini/api/') || url.pathname.startsWith('/meteo/api/');
  if (!isApi) return next();

  const base = String(env.BACKEND_ORIGIN || DEFAULT_BACKEND).replace(/\/+$/, '');
  const target = new URL(url.pathname + url.search, base);
  const headers = new Headers(request.headers);
  for (const h of ['host', 'content-length', 'cf-connecting-ip', 'cf-ray']) headers.delete(h);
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
    return Response.json(
      { detail: `Backend non raggiungibile (${base}): ${message}` },
      { status: 502 }
    );
  }
}
