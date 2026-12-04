// Offline support: keeps a copy of the app on the device so it opens with no connection.
// It never sends report data anywhere; shared PDFs are held in a local cache only until the app opens them.
const VERSION = "jrs-cde8c27fb1-2";
const ASSETS = [
  "./",
  "./FoxitDingbats.pfb",
  "./FoxitFixed.pfb",
  "./FoxitFixedBold.pfb",
  "./FoxitFixedBoldItalic.pfb",
  "./FoxitFixedItalic.pfb",
  "./FoxitSerif.pfb",
  "./FoxitSerifBold.pfb",
  "./FoxitSerifBoldItalic.pfb",
  "./FoxitSerifItalic.pfb",
  "./FoxitSymbol.pfb",
  "./LiberationSans-Bold.ttf",
  "./LiberationSans-BoldItalic.ttf",
  "./LiberationSans-Italic.ttf",
  "./LiberationSans-Regular.ttf",
  "./app.js",
  "./boot.js",
  "./core.js",
  "./icon-192.png",
  "./icon-512.png",
  "./icon-maskable-512.png",
  "./index.html",
  "./manifest.webmanifest",
  "./pdf-lib.min.js",
  "./pdf.min.mjs",
  "./pdf.worker.min.mjs",
  "./settings.js",
  "./styles.css"
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: "reload" })))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== "share-inbox").map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;

  // A PDF shared to the app from another app (Gmail, My Files…)
  if (e.request.method === "POST" && url.pathname.endsWith("/share-target")) {
    e.respondWith((async () => {
      try {
        const form = await e.request.formData();
        const file = form.get("pdf");
        if (file && typeof file !== "string") {
          const inbox = await caches.open("share-inbox");
          await inbox.put("incoming.pdf", new Response(file, {
            headers: { "content-type": "application/pdf", "x-file-name": encodeURIComponent(file.name || "report.pdf") },
          }));
        }
      } catch (err) { /* fall through to the app */ }
      return Response.redirect(new URL("./?shared=1", self.registration.scope).href, 303);
    })());
    return;
  }

  if (e.request.method !== "GET") return;

  // settings.js: always try the latest version first (so edits on GitHub apply without a new upload),
  // and fall back to the saved copy when offline.
  if (url.pathname.endsWith("/settings.js")) {
    e.respondWith((async () => {
      const cache = await caches.open(VERSION);
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 4000);
        const res = await fetch(e.request.url, { cache: "no-cache", signal: ctrl.signal });
        clearTimeout(timer);
        if (res.ok) { await cache.put("./settings.js", res.clone()); return res; }
      } catch (err) { /* offline or slow: use saved copy */ }
      return (await cache.match("./settings.js")) || fetch(e.request);
    })());
    return;
  }

  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const isPage = e.request.mode === "navigate";
    const hit = await cache.match(isPage ? new URL("./index.html", self.registration.scope).href : e.request, { ignoreSearch: true });
    if (hit) return hit;
    try { return await fetch(e.request); }
    catch (err) { return isPage ? cache.match(new URL("./index.html", self.registration.scope).href) : Response.error(); }
  })());
});
