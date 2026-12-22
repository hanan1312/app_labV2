const CACHE_NAME = 'helix-lab-v3';
const ASSETS_TO_CACHE = [
    '/index_lab.html',
    '/static/results_entry.html',
    '/results_entry.html',
    '/css/style.css',
    '/js/version.js',
    '/js/config.js',
    '/js/script_lab.js',
    '/static/js/ar_ui_translator.js',
    '/static/js/results_entry.js',
    '/js/results_entry.js',
    '/react/lab-islands.js',
    '/translations.json',
    '/static/translations.json',
    '/skins.json',
    '/static/skins.json',
    '/login',
];

self.addEventListener('install', (event) => {
    self.skipWaiting();
    event.waitUntil(
        caches.open(CACHE_NAME).then((cache) =>
            Promise.allSettled(ASSETS_TO_CACHE.map((url) => cache.add(url)))
        )
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then((keys) =>
            Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
        ).then(() => self.clients.claim())
    );
});

// Network-first for UI shell & static assets; never intercept /api/* (handled by IndexedDB api-cache)
self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET') return;

    const url = new URL(req.url);
    if (url.origin !== self.location.origin) return;
    if (url.pathname.startsWith('/api/')) return;

    event.respondWith(
        fetch(req)
            .then((networkResp) => {
                if (networkResp && networkResp.ok && networkResp.type === 'basic') {
                    const copy = networkResp.clone();
                    caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
                }
                return networkResp;
            })
            .catch(async () => {
                const cached = await caches.match(req);
                if (cached) return cached;
                if (req.mode === 'navigate') {
                    if (url.pathname.startsWith('/results-entry/')) {
                        const rePage = (await caches.match('/static/results_entry.html')) || (await caches.match('/results_entry.html'));
                        if (rePage) return rePage;
                    }
                    const shell = await caches.match('/index_lab.html');
                    if (shell) return shell;
                }
                return new Response('', { status: 503, statusText: 'Offline' });
            })
    );
});
