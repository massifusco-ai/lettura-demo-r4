'use strict';
(() => {
  const edition = 'd710c8cdbc342ce4296277ae';
  const base = new URL('./', location.href);
  const frame = document.getElementById('pagina');
  const status = document.getElementById('stato');
  const progress = document.querySelector('progress');
  const blockName = n => 'b' + String(n).padStart(4,'0') + '.bin';
  const encoder = new TextEncoder();
  let key, directory, storage, owner;
  const volatile = new Map();
  const recent = new Map();

  function isReaderLink(trigger, href, filename) {
    if (!trigger?.isConnected || trigger.tagName !== 'A' ||
        trigger.href !== href || trigger.download !== filename) return false;
    let child = trigger.ownerDocument.defaultView;
    while (child && child !== window) {
      if (child.location.origin !== location.origin) return false;
      if (child === frame.contentWindow) return true;
      child = child.parent;
    }
    return false;
  }

  window.preparaDownloadR4 = function(href, filename, trigger) {
    try {
      const url = new URL(href);
      if (url.protocol !== 'blob:' || url.origin !== location.origin || !isReaderLink(trigger, href, filename)) return false;
      if (typeof filename !== 'string' || !filename.toLowerCase().endsWith('.pdf') ||
          /[\\/\u0000-\u001f\u007f]/.test(filename)) return false;
      const download = document.createElement('a');
      download.href = url.href;
      download.download = filename;
      download.tabIndex = -1;
      document.body.append(download);
      // Safari needs the top-level document to initiate this action within
      // the original user gesture. Keep the blob alive in its owning viewer.
      try { download.click(); }
      finally { setTimeout(() => download.remove(), 1500); }
      return true;
    } catch {
      return false;
    }
  };
  async function getEncrypted(name, size) {
    if (volatile.has(name)) return volatile.get(name);
    const url = new URL(name, base);
    if (storage) {
      const hit = await storage.match(url);
      if (hit && (!size || Number(hit.headers.get('X-Length')) === size)) return hit;
    }
    const res = await fetch(url, {credentials:'omit', referrerPolicy:'no-referrer',cache:'no-store'});
    if (!res.ok) throw Error('Il documento non è disponibile (' + res.status + ').');
    const bytes = await res.arrayBuffer();
    if (size && bytes.byteLength !== size) throw Error('Blocco incompleto. Riapri il link.');
    if (storage) {
      try {
        await storage.put(url, new Response(bytes,{headers:{'X-Length':String(bytes.byteLength)}}));
        return new Response(bytes);
      } catch { /* Private browsing can limit persistent storage. */ }
    }
    volatile.set(name,bytes);
    return bytes;
  }

  async function unlock(name, source) {
    const bytes = new Uint8Array(source instanceof Response ? await source.arrayBuffer() : source);
    const additionalData = encoder.encode('lettore-v1|' + edition + '|' + name);
    return new Uint8Array(await crypto.subtle.decrypt({
      name:'AES-GCM',iv:bytes.subarray(0,12),additionalData
    },key,bytes.subarray(12)));
  }

  function plainBlock(number) {
    if (recent.has(number)) {
      const hit = recent.get(number);
      recent.delete(number);
      recent.set(number,hit);
      return hit;
    }
    const name = blockName(number);
    const read = (async () => {
      const bytes = volatile.get(name) || (storage && await storage.match(new URL(name,base)));
      if (!bytes) throw Error('Copia locale incompleta. Riapri il link.');
      return unlock(name,bytes);
    })();
    recent.set(number,read);
    if (recent.size > 4) recent.delete(recent.keys().next().value);
    return read;
  }

  async function slice(offset,size) {
    const out = new Uint8Array(size);
    for (let dest = 0; dest < size;) {
      const number = Math.floor(offset / directory.blockSize);
      const start = offset % directory.blockSize;
      const bytes = await plainBlock(number);
      const length = Math.min(bytes.length-start, size-dest);
      if (length <= 0) throw Error('Posizione del documento non valida.');
      out.set(bytes.subarray(start,start+length),dest);
      dest += length;
      offset += length;
    }
    return out;
  }

  function fileRange(range,size) {
    if (!range) return {start:0,count:size,status:200};
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match || (!match[1] && !match[2]) || !size) return null;
    const start = match[1] ? Number(match[1]) : Math.max(0,size-Number(match[2]));
    const end = match[1] && match[2] ? Math.min(size-1,Number(match[2])) : size-1;
    return start<=end && start<size ? {start,count:end-start+1,status:206} : null;
  }

  async function readFile(request) {
    let name = request.path;
    if (!name || name.endsWith('/')) name += 'index.html';
    if (Object.hasOwn(directory.redirects,name)) name = directory.redirects[name];
    if (!Object.hasOwn(directory.files,name)) return {status:404};
    const [mime,offset,stored,size,compressed] = directory.files[name];
    const range = fileRange(request.range,size);
    if (!range) return {status:416,headers:{'Content-Range':'bytes */'+size}};
    const headers = {
      'Content-Type':mime + (mime.startsWith('text/') ? '; charset=utf-8' : ''),
      'Accept-Ranges':'bytes', 'Content-Length':String(range.count)
    };
    if (range.status===206) headers['Content-Range']='bytes '+range.start+'-'+(range.start+range.count-1)+'/'+size;
    let body;
    if (request.method !== 'HEAD') {
      if (compressed) {
        const packed = await slice(offset,stored);
        const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'));
        const bytes = await new Response(stream).arrayBuffer();
        if (bytes.byteLength !== size) throw Error('Lunghezza non valida.');
        body = range.status===206 ? bytes.slice(range.start,range.start+range.count) : bytes;
      } else {
        body = (await slice(offset+range.start,range.count)).buffer;
      }
    }
    return {status:range.status,headers,body,mime};
  }

  async function start() {
    const fragment = location.hash.slice(1);
    if (!/^[a-zA-Z0-9_-]{43}$/.test(fragment)) throw Error('Apri il link di lettura completo.');
    if (!window.isSecureContext || !navigator.serviceWorker) throw Error('Il lettore richiede HTTPS o un indirizzo locale sul Mac.');
    const raw = Uint8Array.from(atob(fragment.replaceAll('-','+').replaceAll('_','/')+'='),c=>c.charCodeAt(0));
    key = await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['decrypt']);
    raw.fill(0);
    const registration = await navigator.serviceWorker.register(new URL('sw.js',base));
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await new Promise(resolve => {
      function changed() {
        if (navigator.serviceWorker.controller) {
          navigator.serviceWorker.removeEventListener('controllerchange',changed);
          resolve();
        }
      }
      navigator.serviceWorker.addEventListener('controllerchange',changed);
      changed();
    });
    const worker = navigator.serviceWorker.controller;
    if (new URL(worker.scriptURL).href !== new URL('sw.js',base).href || registration.scope!==base.href) throw Error('Ambito del lettore inatteso.');
    owner = await new Promise((resolve,reject) => {
      const channel = new MessageChannel();
      const timer = setTimeout(()=>{channel.port1.close();reject(Error('Lettore locale non disponibile.'));},15000);
      channel.port1.onmessage = e => {clearTimeout(timer);channel.port1.close();resolve(e.data);};
      worker.postMessage({type:'reader-id'},[channel.port2]);
    });
    if (!owner || !/^[a-zA-Z0-9_-]+$/.test(owner)) throw Error('Sessione del lettore non riconosciuta.');
    try { storage=await caches.open('lettore:'+base.pathname+':'+edition); } catch { storage=null; }
    const catalogName='catalogo.bin';
    const catalog=await unlock(catalogName,await getEncrypted(catalogName));
    directory=JSON.parse(new TextDecoder().decode(catalog));
    progress.hidden=false;
    progress.max=directory.blocks.reduce((sum,size)=>sum+size,0);
    let next=0, received=0;
    async function preload() {
      while (next<directory.blocks.length) {
        const number=next++;
        const size=directory.blocks[number];
        await getEncrypted(blockName(number),size);
        received+=size;
        progress.value=received;
        status.textContent='Preparazione della lettura · '+Math.floor(100*received/progress.max)+'%';
      }
    }
    await Promise.all(Array.from({length:3},preload));
    navigator.serviceWorker.addEventListener('message', e => {
      if (e.source?.scriptURL!==new URL('sw.js',base).href || e.data?.type!=='read-file' || !e.ports[0]) return;
      const port=e.ports[0];
      readFile(e.data).then(response=>{
        port.postMessage(response,response.body ? [response.body] : []);
      }).catch(()=>port.postMessage({status:503})).finally(()=>port.close());
    });
    document.getElementById('attesa').hidden=true;
    frame.hidden=false;
    frame.src=new URL('v/'+owner+'/'+directory.home,base).href;
  }
  start().catch(e=>{
    progress.hidden=true;
    status.textContent=e.name==='OperationError' ? 'Impossibile decifrare il documento con questo link.' : e.message;
  });
})();
