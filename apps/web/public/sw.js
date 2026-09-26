// TerraFlow Gallery — photo cache service worker
// Caches every /api/photo/* response (covers, modal images, thumbnails) in the
// browser so repeat visits render instantly from disk instead of the network.
// Photo URLs are version-busted by the client (?v=<photoStamp>), so a cached
// entry is NEVER stale: when photos change, the stamp changes and a fresh URL
// is fetched. Policy = cache-first + background revalidate (stale-while-revalidate).

const CACHE = 'tf-photos-v1';
const MAX_ENTRIES = 2500;

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith('/api/photo/')) return;
  e.respondWith(fromCache(e.request));
});

async function fromCache(request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  if (hit) {
    // Serve instantly, refresh the copy in the background.
    fetch(request).then(r => {
      if (r && r.ok) cache.put(request, r);
      prune(cache);
    }).catch(() => {});
    return hit;
  }
  const res = await fetch(request);
  if (res && res.ok) cache.put(request, res.clone());
  prune(cache);
  return res;
}

// Keep the cache bounded: evict the oldest entries (caches.keys() returns in
// insertion order on engines that support it).
async function prune(cache) {
  try {
    const keys = await cache.keys();
    if (keys.length <= MAX_ENTRIES) return;
    const surplus = keys.length - MAX_ENTRIES;
    await Promise.all(keys.slice(0, surplus).map(k => cache.delete(k)));
  } catch (_) {}
}