// The crew day page with no signal (2026-12-20). Registered by the crew day page only (lib/service-worker-scope.ts
// registerCrewServiceWorker), twice: scope /crew/day/ (texted crew links) and scope /my-day (a signed-in crew lead). Never
// scope / and never /canvass (the canvass app has its own worker, public/canvass-sw.js).
//
// Pages: network first; a good answer is saved (it IS the day as the server last showed it: the page carries its data);
// with no signal the saved copy opens, and the page says "Offline — showing the day as of …". Static files (/_next/static,
// hashed): saved on first use. API calls are never touched: the page's outbox (lib/time-clock-queue.ts) handles them.
// Cache names start with "crew-" and this worker only ever deletes its own. Keep the names in step with
// lib/service-worker-scope.ts (CREW_PAGE_CACHE / CREW_STATIC_CACHE / CREW_MY_CACHE_PREFIX / CREW_META_CACHE / CREW_OWNER_KEY).
//
// My day (/my-day, a signed-in lead) is saved PER PERSON: the page moves its copy into "crew-my-<person>" and writes who is
// signed in to "crew-meta"; with no signal this worker opens only the signed-in person's copy (never another lead's day on a
// shared truck phone). Sign-out deletes every crew- cache (lib/crew-sign-out.ts). Texted links stay per link.
//
// Kill switch: on activate and at most every 6 h on a page open, GET /api/crew/day-sw; { off: true } (env CREW_SW_OFF=1)
// unregisters this worker and deletes every crew- cache.
const PAGE_CACHE = 'crew-pages-v1';
const STATIC_CACHE = 'crew-static-v1';
const MY_PREFIX = 'crew-my-';
const META_CACHE = 'crew-meta';
const OWNER_KEY = '/__crew-owner';
const KILL_URL = '/api/crew/day-sw';
const KILL_EVERY_MS = 6 * 3600 * 1000;
let lastKillCheck = 0;
const STATIC_MAX_ENTRIES = 300;
const PAGE_MAX_ENTRIES = 10;

function isCacheable(response) {
  return response && response.status === 200 && !response.redirected && response.type === 'basic';
}

async function trim(cacheName, max) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - max; i++) await cache.delete(keys[i]);
}

function isMyDay(pathname) {
  return pathname === '/my-day' || pathname.startsWith('/my-day/');
}

async function killCheck() {
  lastKillCheck = Date.now();
  try {
    const res = await fetch(KILL_URL, { cache: 'no-store' });
    if (!res.ok) return;
    const out = await res.json();
    if (!out || out.off !== true) return;
    const names = await caches.keys();
    await Promise.all(names.filter((n) => n.startsWith('crew-')).map((n) => caches.delete(n)));
    await self.registration.unregister();
  } catch (e) {
    // no signal: try again later
  }
}

/** The signed-in person's saved My day, or undefined (nobody known = nothing opens). */
async function myDayCopy(key) {
  const owner = await caches.match(OWNER_KEY, { cacheName: META_CACHE });
  if (!owner) return undefined;
  const id = (await owner.text()).trim();
  if (!id) return undefined;
  return caches.match(key, { cacheName: MY_PREFIX + id });
}

function inScope(pathname) {
  return pathname.startsWith('/crew/day/') || pathname === '/my-day' || pathname.startsWith('/my-day/');
}

self.addEventListener('install', () => {
  // NO_PRECACHE — nothing to fetch up front: the page saves itself and its files once this worker runs. Take over at once (the worker
  // only reads; there is no half-typed form it could interrupt — taps live in the page's outbox in local storage).
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((n) => n.startsWith('crew-') && n !== PAGE_CACHE && n !== STATIC_CACHE && n !== META_CACHE && !n.startsWith(MY_PREFIX)).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
      .then(() => killCheck())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  if (url.pathname.startsWith('/_next/static/')) {
    event.respondWith(
      caches.open(STATIC_CACHE).then((cache) =>
        cache.match(request).then(
          (hit) =>
            hit ||
            fetch(request).then((response) => {
              if (isCacheable(response)) {
                const copy = response.clone();
                event.waitUntil(cache.put(request, copy).then(() => trim(STATIC_CACHE, STATIC_MAX_ENTRIES)));
              }
              return response;
            })
        )
      )
    );
    return;
  }

  if (request.mode !== 'navigate' || !inScope(url.pathname)) return;
  // The page itself: network first; the saved copy only when the network fails.
  const key = url.origin + url.pathname + url.search;
  const myDay = isMyDay(url.pathname);
  if (Date.now() - lastKillCheck > KILL_EVERY_MS) event.waitUntil(killCheck());
  event.respondWith(
    fetch(request)
      .then((response) => {
        const save = caches.open(PAGE_CACHE).then((cache) => {
          // Signed out / sent elsewhere: forget the saved day instead of keeping it on the phone.
          // (My day: the page moves this copy into the signed-in person's own cache; this slot is never opened offline.)
          if (response.redirected || response.type === 'opaqueredirect' || response.status === 401 || response.status === 403 || response.status === 404) return cache.delete(key);
          if (isCacheable(response)) return cache.put(key, response.clone()).then(() => trim(PAGE_CACHE, PAGE_MAX_ENTRIES));
          return undefined;
        });
        event.waitUntil(save.catch(() => undefined));
        return response;
      })
      .catch(() =>
        (myDay ? myDayCopy(key) : caches.match(key, { cacheName: PAGE_CACHE })).then(
          (hit) =>
            hit ||
            new Response(
              '<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>No signal</title></head>' +
                '<body style="margin:0;background:#f7f6f2;color:#2c2c2a;font:18px/1.4 system-ui,sans-serif">' +
                '<main style="max-width:28rem;margin:2.5rem auto;padding:1.5rem;background:#fff;border:2px solid #2c2c2a;border-radius:12px">' +
                '<h1 style="font-size:1.4rem;margin:0 0 .5rem">No signal</h1>' +
                '<p style="margin:0">This day isn’t saved on the phone yet. Open it once with signal, then it works without.</p>' +
                '</main></body></html>',
              { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
            )
        )
      )
  );
});
