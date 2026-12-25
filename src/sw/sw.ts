/// <reference lib="webworker" />

declare const __SW_CACHE_NAME__: string;
declare const __SW_PRECACHE_URLS__: readonly string[];
declare const __SW_WARM_URLS__: readonly string[];

declare const self: ServiceWorkerGlobalScope;

const CACHE_NAME: string = __SW_CACHE_NAME__;
const PRECACHE_URLS: readonly string[] = __SW_PRECACHE_URLS__;
const WARM_URLS: readonly string[] = __SW_WARM_URLS__;
const NETWORK_TIMEOUT_MS = 2500;
const IMAGE_CACHE_MAX_ENTRIES = 80;

function normalizeCacheUrl(rawUrl: string): string {
  const url = new URL(rawUrl);
  url.searchParams.delete("source");
  url.hash = "";
  return url.toString();
}

function isRecipeRoute(pathname: string): boolean {
  return /^(?:\/(?:de|pt-br))?\/recipes\/[^/]+\/?$/i.test(pathname);
}

function isCatalogOrTagRoute(pathname: string): boolean {
  return (
    pathname === "/" ||
    /^\/(?:de|pt-br)\/?$/i.test(pathname) ||
    /^(?:\/(?:de|pt-br))?\/tags\/[^/]+\/?$/i.test(pathname) ||
    /^(?:\/(?:de|pt-br))?\/recipes\/?$/i.test(pathname) ||
    /^(?:\/(?:de|pt-br))?\/search\/?$/i.test(pathname)
  );
}

async function trimCache(cache: Cache, maxEntries: number): Promise<void> {
  const keys = await cache.keys();
  if (keys.length <= maxEntries) {
    return;
  }
  const excess = keys.length - maxEntries;
  for (let i = 0; i < excess; i += 1) {
    const req = keys[i];
    if (req !== undefined) {
      await cache.delete(req);
    }
  }
}

async function fetchWithTimeout(request: Request, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(request, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener("install", (event: ExtendableEvent) => {
  self.skipWaiting();
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      await cache.addAll([...PRECACHE_URLS]);
    })(),
  );
});

self.addEventListener("activate", (event: ExtendableEvent) => {
  event.waitUntil(
    (async () => {
      if (self.registration.navigationPreload !== undefined) {
        try {
          await self.registration.navigationPreload.enable();
        } catch {
          // Ignore environments where navigationPreload is restricted
        }
      }
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME && key !== `${CACHE_NAME}-images`)
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();

      // Non-blocking background warm-up of per-locale and full offline recipe JSON bundles
      void (async () => {
        try {
          const cache = await caches.open(CACHE_NAME);
          await Promise.all(
            WARM_URLS.map(async (u) => {
              const existing = await cache.match(u);
              if (existing === undefined) {
                const res = await fetch(u);
                if (res.ok) {
                  await cache.put(u, res);
                }
              }
            }),
          );
        } catch {
          // Offline or transient network error during background warm-up
        }
      })();
    })(),
  );
});

self.addEventListener("fetch", (event: FetchEvent) => {
  const { request } = event;
  if (request.method !== "GET") {
    return;
  }

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }

  const accept = request.headers.get("accept") ?? "";
  const isHtmlNavigation =
    request.mode === "navigate" ||
    accept.includes("text/html") ||
    url.pathname.endsWith("/") ||
    url.pathname.endsWith(".html");
  const isJsonData = url.pathname.endsWith(".json");
  const isImage = /\.(?:webp|png|jpe?g|svg|ico)$/i.test(url.pathname);

  if (isHtmlNavigation || isJsonData) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        const cacheKey = normalizeCacheUrl(request.url);

        try {
          const preloadPromise = isHtmlNavigation
            ? (
                event as FetchEvent & {
                  readonly preloadResponse?: Promise<Response | undefined>;
                }
              ).preloadResponse
            : undefined;
          const preloaded = preloadPromise !== undefined ? await preloadPromise : undefined;
          const networkResponse =
            preloaded !== undefined
              ? preloaded
              : await fetchWithTimeout(request, NETWORK_TIMEOUT_MS);
          if (networkResponse.ok) {
            await cache.put(cacheKey, networkResponse.clone());
          }
          return networkResponse;
        } catch {
          const cached = await cache.match(cacheKey);
          if (cached !== undefined) {
            return cached;
          }

          if (isHtmlNavigation && isCatalogOrTagRoute(url.pathname)) {
            const pathOnlyMatch = await cache.match(new URL(url.pathname, url.origin).toString());
            if (pathOnlyMatch !== undefined) {
              return pathOnlyMatch;
            }
          }

          if (
            isHtmlNavigation &&
            (isRecipeRoute(url.pathname) || isCatalogOrTagRoute(url.pathname))
          ) {
            const shell = await cache.match(new URL("/offline-shell.html", url.origin).toString());
            if (shell !== undefined) {
              return shell;
            }
          }

          return new Response("Offline — content unavailable", {
            status: 503,
            headers: { "Content-Type": "text/plain; charset=utf-8" },
          });
        }
      })(),
    );
    return;
  }

  if (isImage) {
    event.respondWith(
      (async () => {
        const coreCache = await caches.open(CACHE_NAME);
        const coreHit = await coreCache.match(request);
        if (coreHit !== undefined) {
          return coreHit;
        }

        const imgCache = await caches.open(`${CACHE_NAME}-images`);
        const cached = await imgCache.match(request);
        if (cached !== undefined) {
          return cached;
        }

        try {
          const networkResponse = await fetch(request);
          if (networkResponse.ok) {
            await imgCache.put(request, networkResponse.clone());
            void trimCache(imgCache, IMAGE_CACHE_MAX_ENTRIES);
          }
          return networkResponse;
        } catch {
          return new Response("", { status: 504 });
        }
      })(),
    );
    return;
  }

  // CSS / JS / manifest: network-first with fast fallback to pre-cache
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        const networkResponse = await fetchWithTimeout(request, NETWORK_TIMEOUT_MS);
        if (networkResponse.ok) {
          await cache.put(request, networkResponse.clone());
        }
        return networkResponse;
      } catch {
        const cached = await cache.match(request);
        return cached ?? new Response("", { status: 504 });
      }
    })(),
  );
});

export {};
