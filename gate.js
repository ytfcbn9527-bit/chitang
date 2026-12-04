'use strict';

const base = new URL('./', location.href);
const gate = document.querySelector('#gate');
const reader = document.querySelector('#reader');
const pages = document.querySelector('#pages');
const form = document.querySelector('#unlock');
const input = document.querySelector('#pass');
const status = document.querySelector('#status');
const openButton = document.querySelector('#open');
const reveal = document.querySelector('#reveal');
let session = null;
let workerRegistration = null;

function switchVisibility(show) {
  input.type = show ? 'text' : 'password';
  reveal.textContent = show ? '隐藏' : '显示';
  reveal.setAttribute('aria-pressed', String(show));
}
reveal.addEventListener('click', () => switchVisibility(input.type === 'password'));

function exchange(worker, data) {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      reject(new Error('连接超时，请重新打开网页。'));
    }, 20000);
    channel.port1.onmessage = event => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(event.data);
    };
    worker.postMessage(data, [channel.port2]);
  });
}

async function getWorker() {
  if (!workerRegistration) {
    workerRegistration = await navigator.serviceWorker.register(new URL('sw.js', base), {scope:base.href});
  }
  const registration = await navigator.serviceWorker.ready;
  if (!navigator.serviceWorker.controller) {
    await new Promise((resolve, reject) => {
      const changed = () => {
        clearTimeout(timer);
        navigator.serviceWorker.removeEventListener('controllerchange', changed);
        resolve();
      };
      const timer = setTimeout(() => {
        navigator.serviceWorker.removeEventListener('controllerchange', changed);
        reject(new Error('浏览器未能打开受保护的页面，请刷新重试。'));
      }, 8000);
      navigator.serviceWorker.addEventListener('controllerchange', changed);
      if (navigator.serviceWorker.controller) changed();
    });
  }
  return registration.active;
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', event => {
    if (event.source?.scriptURL !== new URL('sw.js', base).href || event.data?.type !== 'resume') return;
    const key = session?.token === event.data.token ? session.key : null;
    event.ports[0]?.postMessage({key});
  });
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (openButton.disabled) return;
  if (!window.isSecureContext || !window.crypto?.subtle || !('serviceWorker' in navigator)) {
    status.textContent = '请在支持安全连接的浏览器中打开此网址。';
    return;
  }
  openButton.disabled = true;
  status.textContent = '正在解锁…';
  try {
    const worker = await getWorker();
    const response = await fetch(new URL('catalog.bin', base));
    if (!response.ok) throw new Error('作品集暂时无法加载，请稍后重新打开。');
    const buffer = await response.arrayBuffer();
    if (new TextDecoder().decode(buffer.slice(0,8)) !== 'XUPORT01') throw new Error('作品集数据加载异常，请刷新重试。');
    const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(input.value.trim()), 'PBKDF2', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey({name:'PBKDF2',salt:buffer.slice(8,24),iterations:600000,hash:'SHA-256'}, material, {name:'AES-GCM',length:256}, false, ['decrypt']);
    const token = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2,'0')).join('');
    const result = await exchange(worker, {type:'unlock',token,key});
    if (!result.ok) {
      if (result.reason === 'password') {
        input.focus();
        input.select();
        throw new Error('访问口令有误，请检查后再试。');
      }
      throw new Error('作品集暂时无法加载，请刷新重试。');
    }
    session = {key,token};
    input.value = '';
    switchVisibility(false);
    const requested = new URL(location.href).searchParams.get('case') || 'index.html';
    const entry = /^[\w-]+\.html$/.test(requested) ? requested : 'index.html';
    const view = new URL('view/' + token + '/' + entry, base);
    view.hash = location.hash;
    pages.src = view.href;
    gate.hidden = true;
    reader.hidden = false;
    status.textContent = '';
  } catch (error) {
    status.textContent = error instanceof Error && /[\u3400-\u9fff]/.test(error.message)
      ? error.message : '连接作品集失败，请检查网络后重试。';
  } finally {
    openButton.disabled = false;
  }
});

pages.addEventListener('load', () => {
  try {
    const doc = pages.contentDocument;
    if (!doc) return;
    for (const link of doc.querySelectorAll('a[href]')) {
      const url = new URL(link.getAttribute('href'), doc.baseURI);
      if (url.origin !== location.origin && /https?:/.test(url.protocol)) {
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
      }
    }
  } catch { /* External pages are controlled by their own origin. */ }
});

document.querySelector('#lock').addEventListener('click', () => {
  const old = session;
  session = null;
  if (old && workerRegistration?.active) workerRegistration.active.postMessage({type:'lock', token:old.token});
  pages.src = 'about:blank';
  reader.hidden = true;
  gate.hidden = false;
  status.textContent = '已结束查看。';
  input.focus();
});
