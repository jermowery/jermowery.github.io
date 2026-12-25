/// <reference lib="webworker" />

declare const __SW_CACHE_NAME__: string;
declare const __SW_PRECACHE_URLS__: readonly string[];
declare const __SW_WARM_URLS__: readonly string[];

declare const self: ServiceWorkerGlobalScope;

const CACHE_NAME: string = __SW_CACHE_NAME__;
const IMAGE_CACHE_NAME = "mowery-recipes-images-v1";
const PRECACHE_URLS: readonly string[] = __SW_PRECACHE_URLS__;
const WARM_URLS: readonly string[] = __SW_WARM_URLS__;
const NETWORK_TIMEOUT_MS = 2500;
const INSTALL_TIMEOUT_MS = 10_000;
const IMAGE_CACHE_MAX_ENTRIES = 80;

function normalizeCacheUrl(rawUrl: string, stripAllSearch: boolean): string {
  const url = new URL(rawUrl, self.location.origin);
  if (stripAllSearch) {
    url.search = "";
  } else {
    url.searchParams.delete("source");
  }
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

function isHashedAsset(pathname: string): boolean {
  return /^\/(?:css|js)\/[^/]+\.[0-9a-f]{8,}\.(?:css|js)$/i.test(pathname);
}

function isCacheableResponse(response: Response): boolean {
  return response.ok && !response.redirected;
}

async function safeCachePut(
  cache: Cache,
  key: RequestInfo | URL,
  response: Response,
): Promise<void> {
  if (!isCacheableResponse(response)) {
    return;
  }
  try {
    await cache.put(key, response);
  } catch {
    // Ignore quota or transient Cache Storage failures so online requests never break
  }
}

async function trimCache(cache: Cache, maxEntries: number): Promise<void> {
  try {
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
  } catch {
    // Ignore cache trimming errors
  }
}

async function fetchWithTimeout(
  request: Request | string,
  timeoutMs: number,
  init?: RequestInit,
): Promise<Response> {
  return await fetch(request, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
  });
}

async function awaitWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  const signal = AbortSignal.timeout(timeoutMs);
  return await new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(signal.reason ?? new DOMException("Timed out", "TimeoutError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

self.addEventListener("install", (event: ExtendableEvent) => {
  self.skipWaiting();
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const uniquePrecacheUrls = [
        ...new Set(PRECACHE_URLS.map((u) => new URL(u, self.location.origin).toString())),
      ];
      await Promise.all(
        uniquePrecacheUrls.map(async (u) => {
          const req = new Request(u, { cache: "reload" });
          const res = await fetchWithTimeout(req, INSTALL_TIMEOUT_MS);
          if (!isCacheableResponse(res)) {
            throw new Error(`Failed to precache ${u}: HTTP ${res.status}`);
          }
          await cache.put(u, res);
        }),
      );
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
          .filter((key) => key !== CACHE_NAME && key !== IMAGE_CACHE_NAME)
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();

      // Deduplicate warm-up URLs against precache and warm inside event.waitUntil
      try {
        const cache = await caches.open(CACHE_NAME);
        const precacheSet = new Set(
          PRECACHE_URLS.map((u) => new URL(u, self.location.origin).toString()),
        );
        const uniqueWarmUrls = [
          ...new Set(WARM_URLS.map((u) => new URL(u, self.location.origin).toString())),
        ].filter((u) => !precacheSet.has(u));

        await Promise.allSettled(
          uniqueWarmUrls.map(async (u) => {
            const existing = await cache.match(u);
            if (existing === undefined) {
              const res = await fetchWithTimeout(u, INSTALL_TIMEOUT_MS);
              if (isCacheableResponse(res)) {
                await safeCachePut(cache, u, res);
              }
            }
          }),
        );
      } catch {
        // Offline or transient network error during background warm-up
      }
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
        const cacheKey = normalizeCacheUrl(request.url, isHtmlNavigation);

        try {
          const preloadPromise = isHtmlNavigation
            ? (
                event as FetchEvent & {
                  readonly preloadResponse?: Promise<Response | undefined>;
                }
              ).preloadResponse
            : undefined;
          let preloaded: Response | undefined;
          if (preloadPromise !== undefined) {
            try {
              preloaded = await awaitWithTimeout(preloadPromise, NETWORK_TIMEOUT_MS);
            } catch {
              preloaded = undefined;
            }
          }
          const networkResponse =
            preloaded !== undefined
              ? preloaded
              : await fetchWithTimeout(request, NETWORK_TIMEOUT_MS);
          if (networkResponse.status >= 500) {
            throw new Error(`Upstream error HTTP ${networkResponse.status}`);
          }
          if (isCacheableResponse(networkResponse)) {
            await safeCachePut(cache, cacheKey, networkResponse.clone());
          }
          return networkResponse;
        } catch {
          const cached = await cache.match(cacheKey);
          if (cached !== undefined) {
            return cached;
          }

          if (isHtmlNavigation) {
            const pathOnlyKey = new URL(url.pathname, url.origin).toString();
            const pathOnlyMatch = await cache.match(pathOnlyKey);
            if (pathOnlyMatch !== undefined) {
              return pathOnlyMatch;
            }

            if (isRecipeRoute(url.pathname) || isCatalogOrTagRoute(url.pathname)) {
              const shell = await cache.match(
                new URL("/offline-shell.html", url.origin).toString(),
              );
              if (shell !== undefined) {
                return shell;
              }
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

        const imgCache = await caches.open(IMAGE_CACHE_NAME);
        const cached = await imgCache.match(request);
        if (cached !== undefined) {
          return cached;
        }

        try {
          const networkResponse = await fetchWithTimeout(request, INSTALL_TIMEOUT_MS);
          if (isCacheableResponse(networkResponse)) {
            await safeCachePut(imgCache, request, networkResponse.clone());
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

  if (isHashedAsset(url.pathname)) {
    // Content-hashed CSS/JS assets are immutable: serve cache-first
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        const cached = await cache.match(request);
        if (cached !== undefined) {
          return cached;
        }
        try {
          const networkResponse = await fetchWithTimeout(request, NETWORK_TIMEOUT_MS);
          if (isCacheableResponse(networkResponse)) {
            await safeCachePut(cache, request, networkResponse.clone());
          }
          return networkResponse;
        } catch {
          return new Response("", { status: 504 });
        }
      })(),
    );
    return;
  }

  // Unhashed CSS / JS / manifest: network-first with fast fallback to pre-cache
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        const networkResponse = await fetchWithTimeout(request, NETWORK_TIMEOUT_MS);
        if (networkResponse.status >= 500) {
          throw new Error(`Upstream error HTTP ${networkResponse.status}`);
        }
        if (isCacheableResponse(networkResponse)) {
          await safeCachePut(cache, request, networkResponse.clone());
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
