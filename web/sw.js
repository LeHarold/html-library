const cacheName = 'pagekeep-v28';
const shell = ['./', './index.html', './style.css?v=22', './app.js?v=28', './reader-tools.js?v=24', './cloud.js?v=19', './html-zip.js', './folder-import.js?v=13', './markdown.js', './vendor/showdown-2.1.0.js', './vendor/purify-3.4.11.mjs', './config.js', './manifest.webmanifest', './icon.svg', './icon-192.png', './icon-512.png'];
self.addEventListener('install', event => event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(shell))));
self.addEventListener('activate', event => event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('pagekeep-') && key !== cacheName).map(key => caches.delete(key))))));
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== location.origin) return;
  const root = self.registration.scope;
  if (event.request.mode === 'navigate' && (url.origin + url.pathname === root || url.origin + url.pathname === root + 'index.html')) {
    event.respondWith(fetch(event.request).catch(() => caches.match(root)));
  } else if (shell.some(path => new URL(path, root).href === url.href)) {
    event.respondWith(fetch(event.request).catch(() => caches.match(event.request)));
  }
});
