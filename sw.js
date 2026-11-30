// Offline support: keeps a copy of the app on the device so it opens with no connection.
// It never sends report data anywhere; shared PDFs are held in a local cache only until the app opens them.
const VERSION = "jrs-dc26714987";
const ASSETS = [
  "./",
  "./app.js",
  "./core.js",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
  "./index.html",
  "./lib/pdf-lib.min.js",
  "./lib/pdf.min.mjs",
  "./lib/pdf.worker.min.mjs",
  "./lib/standard_fonts/FoxitDingbats.pfb",
  "./lib/standard_fonts/FoxitFixed.pfb",
  "./lib/standard_fonts/FoxitFixedBold.pfb",
  "./lib/standard_fonts/FoxitFixedBoldItalic.pfb",
  "./lib/standard_fonts/FoxitFixedItalic.pfb",
  "./lib/standard_fonts/FoxitSerif.pfb",
  "./lib/standard_fonts/FoxitSerifBold.pfb",
  "./lib/standard_fonts/FoxitSerifBoldItalic.pfb",
  "./lib/standard_fonts/FoxitSerifItalic.pfb",
  "./lib/standard_fonts/FoxitSymbol.pfb",
  "./lib/standard_fonts/LiberationSans-Bold.ttf",
  "./lib/standard_fonts/LiberationSans-BoldItalic.ttf",
  "./lib/standard_fonts/LiberationSans-Italic.ttf",
  "./lib/standard_fonts/LiberationSans-Regular.ttf",
  "./manifest.webmanifest",
  "./styles.css"
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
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
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const isPage = e.request.mode === "navigate";
    const hit = await cache.match(isPage ? new URL("./index.html", self.registration.scope).href : e.request, { ignoreSearch: true });
    if (hit) return hit;
    try { return await fetch(e.request); }
    catch (err) { return isPage ? cache.match(new URL("./index.html", self.registration.scope).href) : Response.error(); }
  })());
});
