// Versioned cache keeps each installed app shell together, including while offline.
const CACHE_NAME='shmoney-v10-v3.1.2-icon2';
const FILES=['./index.html','./style.css?v=3.1.2','./script.js?v=3.1.2','./manifest.json','./icon-192.png','./icon-512.png'];
const URLS=new Set(FILES.map(path=>new URL(path,self.location.href).href));
const INDEX=new URL('./index.html',self.location.href).href;
const SCOPE=new URL('./',self.location.href);
self.addEventListener('install',event=>{
    event.waitUntil((async()=>{
        const cache=await caches.open(CACHE_NAME);
        await cache.addAll(FILES.map(path=>new Request(path,{cache:'reload'})));
        await self.skipWaiting();
    })());
});
self.addEventListener('activate',event=>{
    event.waitUntil((async()=>{
        for(const key of await caches.keys())if(key.startsWith('shmoney-')&&key!==CACHE_NAME)await caches.delete(key);
        await self.clients.claim();
    })());
});
self.addEventListener('fetch',event=>{
    const req=event.request,url=new URL(req.url);
    if(req.method!=='GET'||url.origin!==SCOPE.origin||!url.pathname.startsWith(SCOPE.pathname))return;
    const nav=req.mode==='navigate'&&(url.pathname===SCOPE.pathname||url.pathname===new URL(INDEX).pathname);
    if(!nav&&!URLS.has(url.href))return;
    event.respondWith((async()=>{
        const cache=await caches.open(CACHE_NAME);
        const key=nav?INDEX:req;
        const cached=await cache.match(key);
        if(cached)return cached;
        try{const response=await fetch(req,{cache:'no-cache'});if(response.ok){try{await cache.put(key,response.clone());}catch(_){}}return response;}catch(_){return new Response('Offline — reconnect once to install SHMONEY.',{status:503});}
    })());
});
