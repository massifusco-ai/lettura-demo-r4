'use strict';
const scope = self.registration.scope;
const virtualRoot = new URL('v/', scope).href;
const root = new URL(scope);
const pagePolicy = "default-src 'self'; script-src 'self' 'unsafe-inline' blob:; style-src 'self' 'unsafe-inline' data: blob:; img-src 'self' data: blob:; font-src 'self' data: blob:; media-src 'self' data: blob:; frame-src 'self' blob: data: about:; worker-src 'self' blob:; connect-src 'self' blob: data:; object-src 'self' blob: data:; base-uri 'self'; form-action 'none'";

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

function isReaderHost(url) {
  const u = new URL(url);
  return u.origin === root.origin &&
    (u.pathname === root.pathname || u.pathname === root.pathname + 'index.html');
}
self.addEventListener('message', event => {
  if (event.data?.type === 'reader-id' && event.source && isReaderHost(event.source.url)) {
    event.ports[0]?.postMessage(event.source.id);
  }
});

function askReader(client, request) {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      reject(new Error('Lettore non disponibile'));
    }, 45000);
    channel.port1.onmessage = event => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(event.data);
    };
    client.postMessage(request, [channel.port2]);
  });
}

async function virtualResponse(event, owner, encodedPath) {
  if (!['GET','HEAD'].includes(event.request.method)) return new Response(null, {status:405});
  const client = await self.clients.get(owner);
  if (!client || !isReaderHost(client.url)) return new Response(null, {status:410});
  try {
    const result = await askReader(client, {
      type:'read-file', path:decodeURIComponent(encodedPath),
      method:event.request.method, range:event.request.headers.get('Range')
    });
    const headers = new Headers(result.headers);
    headers.set('Cache-Control','no-store');
    headers.set('Referrer-Policy','no-referrer');
    if (result.mime?.startsWith('text/html')) headers.set('Content-Security-Policy', pagePolicy);
    return new Response(result.body, {status:result.status, headers});
  } catch {
    return new Response(null, {status:503});
  }
}

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.href.startsWith(virtualRoot)) {
    const rest = url.pathname.slice(new URL(virtualRoot).pathname.length);
    const separator = rest.indexOf('/');
    if (separator < 1) return event.respondWith(new Response(null,{status:404}));
    event.respondWith(virtualResponse(event, rest.slice(0, separator), rest.slice(separator + 1)));
    return;
  }
  // Only the neutral application files and encrypted blocks can reach the host.
  if (url.origin === root.origin && url.pathname.startsWith(root.pathname)) {
    const path = url.pathname.slice(root.pathname.length);
    if (/^(?:|index\.html|lettore\.js|sw\.js|catalogo\.bin|b[0-9]{4}\.bin)$/.test(path) && !url.search) return;
  }
  if (url.protocol === 'http:' || url.protocol === 'https:') {
    event.respondWith(new Response(null, {status:404}));
  }
});
