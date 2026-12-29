const CACHE_NAME = "shmoney-v2";

const FILES = [
    "./",
    "./index.html",
    "./style.css",
    "./script.js",
    "./manifest.json",
    "./icon-192.png",
    "./icon-512.png"
];

self.addEventListener("install", function (event) {
    event.waitUntil(
        caches.open(CACHE_NAME).then(function (cache) {
            return cache.addAll(FILES);
        })
    );

    self.skipWaiting();
});

self.addEventListener("activate", function (event) {
    event.waitUntil(
        caches.keys().then(function (keys) {
            return Promise.all(
                keys.filter(key =>
                    key.startsWith("shmoney-") &&
                    key !== CACHE_NAME
                ).map(key => caches.delete(key))
            );
        })
    );

    self.clients.claim();
});

self.addEventListener("fetch", function (event) {

    if (event.request.method !== "GET" ||
        new URL(event.request.url).origin !== self.location.origin) {
        return;
    }

    event.respondWith(
        fetch(event.request).then(async function (response) {

            if (response.ok) {
                const cache = await caches.open(CACHE_NAME);
                await cache.put(event.request, response.clone());
            }

            return response;

        }).catch(async function () {
            return await caches.match(event.request) ||
                (
                    event.request.mode === "navigate"
                    ? await caches.match("./index.html")
                    : null
                ) ||
                new Response("Offline", { status: 503 });
        })
    );
});