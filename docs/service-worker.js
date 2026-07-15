const CACHE_NAME = "mk-wc-game-v75-grade3-june-2026-v2";
const APP_SHELL = [
  "./",
  "./index.html",
  "./index.html?mode=teacher",
  "./index.html?mode=student",
  "./manifest.webmanifest",
  "./mk-icon.svg",
  "./synonym-antonym-data.js",
  "./synonym-antonym-data-2025.js",
  "./synonym-antonym-data-june-2026.js",
  "./synonym-antonym-data-june-2026-grade3-v2.js",
  "./synonym-antonym-data-june-2026-grade2.js",
  "./synonym-antonym-data-june-2026-grade2-v2.js",
  "./synonym-antonym-data-september-2025-grade2.js",
  "./synonym-antonym-data-june-2025-grade2.js",
  "./synonym-antonym-data-september-2025-grade1.js",
  "./synonym-antonym-data-june-2025-grade1.js",
  "./synonym-antonym-data-june-2026-grade1.js",
  "./dictionary-glosses.js"
];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(APP_SHELL)).catch(() => undefined)
  );
  self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
  );
  self.clients.claim();
});

self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  event.respondWith(
    fetch(event.request).then(response => {
      const copy = response.clone();
      caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy)).catch(() => undefined);
      return response;
    }).catch(() => caches.match(event.request).then(cached => cached || caches.match("./index.html")))
  );
});

self.addEventListener("push", event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (_e) {}
  const title = data.title || "MK-WC 과제 알림";
  const options = {
    body: data.body || "아직 완료하지 않은 과제가 있습니다.",
    icon: "./mk-icon.svg",
    badge: "./mk-icon.svg",
    data: { url: data.url || "./index.html?mode=student" }
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const url = event.notification.data?.url || "./index.html?mode=student";
  event.waitUntil(
    clients.matchAll({ type:"window", includeUncontrolled:true }).then(clientList => {
      for (const client of clientList) {
        if ("focus" in client) {
          client.navigate(url);
          return client.focus();
        }
      }
      return clients.openWindow(url);
    })
  );
});
