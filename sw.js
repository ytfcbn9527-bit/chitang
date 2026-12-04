'use strict';

const scope = new URL(self.registration.scope);
const viewPrefix = scope.pathname + 'view/';
const sessions = new Map();
const recovering = new Map();
let catalogBytes;
const fullPacks = new Map();
const rangeSupport = new Map();
const probing = new Map();
const maxPackCache = 24 * 1024 * 1024;
let cachedBytes = 0;

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

function isEntrance(client) {
  if (!client || client.type !== 'window') return false;
  if (client.frameType !== 'top-level' && client.frameType !== 'auxiliary') return false;
  const url = new URL(client.url);
  return url.origin === scope.origin &&
    (url.pathname === scope.pathname || url.pathname === scope.pathname + 'index.html');
}

async function readCatalog() {
  if (!catalogBytes) {
    catalogBytes = (async () => {
      const response = await fetch(new URL('catalog.bin', scope));
      if (!response.ok) throw new Error('catalog');
      const bytes = await response.arrayBuffer();
      if (new TextDecoder().decode(bytes.slice(0, 8)) !== 'XUPORT01') throw new Error('catalog');
      return bytes;
    })().catch(error => { catalogBytes = null; throw error; });
  }
  return catalogBytes;
}

async function attach(owner, token, key) {
  const encrypted = await readCatalog();
  const clear = await crypto.subtle.decrypt({name:'AES-GCM',iv:encrypted.slice(24,36)}, key, encrypted.slice(36));
  const data = JSON.parse(new TextDecoder().decode(clear));
  if (data.version !== 1 || !data.files?.['index.html']) throw new Error('catalog');
  const active = {owner:owner.id, key, files:data.files};
  sessions.set(token, active);
  return active;
}

self.addEventListener('message', event => {
  const data = event.data;
  if (!isEntrance(event.source) || !/^[a-f0-9]{32}$/.test(data?.token)) return;
  if (data.type === 'lock') {
    if (sessions.get(data.token)?.owner === event.source.id) sessions.delete(data.token);
    return;
  }
  if (data.type !== 'unlock' || !event.ports[0]) return;
  event.waitUntil((async () => {
    try {
      await attach(event.source, data.token, data.key);
      event.ports[0].postMessage({ok:true});
    } catch (error) {
      event.ports[0].postMessage({ok:false,reason:error.name === 'OperationError' ? 'password' : 'load'});
    }
  })());
});

function askOwner(client, token) {
  return new Promise(resolve => {
    const channel = new MessageChannel();
    const finish = key => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(key);
    };
    const timer = setTimeout(() => finish(null), 2000);
    channel.port1.onmessage = event => finish(event.data?.key);
    client.postMessage({type:'resume',token}, [channel.port2]);
  });
}

async function activeSession(token) {
  const current = sessions.get(token);
  if (current) {
    if (await self.clients.get(current.owner)) return current;
    sessions.delete(token);
  }
  if (!recovering.has(token)) {
    const recover = (async () => {
      const clients = (await self.clients.matchAll({type:'window'})).filter(isEntrance);
      const answers = await Promise.all(clients.map(async client => ({client, key:await askOwner(client, token)})));
      const owner = answers.find(answer => answer.key);
      return owner ? attach(owner.client, token, owner.key) : null;
    })().finally(() => recovering.delete(token));
    recovering.set(token, recover);
  }
  return recovering.get(token);
}

function keepFullPack(name, bytes) {
  if (fullPacks.has(name)) return;
  while (cachedBytes + bytes.byteLength > maxPackCache && fullPacks.size) {
    const oldest = fullPacks.keys().next().value;
    cachedBytes -= fullPacks.get(oldest).byteLength;
    fullPacks.delete(oldest);
  }
  if (bytes.byteLength <= maxPackCache) {
    fullPacks.set(name, bytes);
    cachedBytes += bytes.byteLength;
  }
}

async function fetchBlock(item, askForRange) {
  const end = item.offset + item.length;
  const options = askForRange ? {headers:{Range:'bytes=' + item.offset + '-' + (end - 1)}} : {};
  const response = await fetch(new URL(item.pack, scope), options);
  if (response.status === 206) {
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength !== item.length) throw new Error('block');
    rangeSupport.set(item.pack, true);
    return bytes;
  }
  if (response.status !== 200) throw new Error('block');
  const bytes = await response.arrayBuffer();
  if (end > bytes.byteLength) throw new Error('block');
  rangeSupport.set(item.pack, false);
  keepFullPack(item.pack, bytes);
  return bytes.slice(item.offset, end);
}

async function block(item) {
  if (!/^p\d+\.bin$/.test(item.pack)) throw new Error('pack');
  const known = fullPacks.get(item.pack);
  if (known) return known.slice(item.offset, item.offset + item.length);
  if (rangeSupport.get(item.pack) === true) return fetchBlock(item, true);
  const first = probing.get(item.pack);
  if (first) {
    await first;
    return block(item);
  }
  const probe = fetchBlock(item, rangeSupport.get(item.pack) !== false)
    .finally(() => probing.delete(item.pack));
  probing.set(item.pack, probe);
  return probe;
}

function plain(status, text, mime = 'text/plain; charset=utf-8') {
  return new Response(text, {status,headers:{
    'Content-Type':mime,'Cache-Control':'no-store, private',
    'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
    'Cross-Origin-Resource-Policy':'same-origin'
  }});
}

async function view(request, path) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return plain(405, '允许读取网页。');
  const cut = path.indexOf('/');
  const token = path.slice(0, cut);
  if (cut < 0 || !/^[a-f0-9]{32}$/.test(token)) return plain(404, '页面不存在。');
  const name = decodeURIComponent(path.slice(cut + 1)) || 'index.html';
  const session = await activeSession(token);
  if (!session) {
    if (request.destination === 'document' || request.destination === 'iframe') {
      const entrance = new URL(scope);
      if (/^[\w-]+\.html$/.test(name) && name !== 'index.html') entrance.searchParams.set('case', name);
      return Response.redirect(entrance.href, 302);
    }
    return plain(401, '需要访问口令。');
  }
  const candidate = Object.hasOwn(session.files, name) ? name : name + '.html';
  if (!Object.hasOwn(session.files, candidate)) return plain(404, '页面不存在。');
  const item = session.files[candidate];
  if (request.method === 'HEAD') return plain(200, null, item.mime);
  const iv = Uint8Array.from(atob(item.iv), c => c.charCodeAt(0));
  const data = await crypto.subtle.decrypt({name:'AES-GCM',iv}, session.key, await block(item));
  return plain(200, data, item.mime);
}

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin !== scope.origin || !url.pathname.startsWith(viewPrefix)) return;
  const path = url.pathname.slice(viewPrefix.length);
  event.respondWith(view(event.request, path).catch(() => plain(503, '作品资源暂时无法读取，请刷新后重试。')));
});
