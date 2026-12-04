/* Reading the EEG: a copy of the page is kept on this device, so that it opens without a signal.
   With a connection the page comes from the network, so a new version is never held back by an old copy.
   A connection that does not answer in four seconds is treated as none, if a copy is held.
   Only the page and its icon are handled, in this folder, by GET. Nothing is sent anywhere. */
const CACHE = "reading-the-eeg-1";
const HOME = new URL("./", self.location.href);      // the folder this file is served from
const PAGE = HOME.href;
const ICON = new URL("eeg-icon-180.png", HOME).href;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((store) => store.add(new Request(PAGE, { cache: "reload" })).then(() => store.add(ICON).catch(() => {})))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((n) => n.indexOf("reading-the-eeg-") === 0 && n !== CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

function kept(key) { return caches.open(CACHE).then((store) => store.match(key)); }

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== HOME.origin) return;
  const isPage = url.pathname === HOME.pathname || url.pathname === HOME.pathname + "index.html";
  const key = isPage ? PAGE : url.origin + url.pathname === ICON ? ICON : "";
  if (!key) return;
  const net = fetch(req).then((res) => {
    if (res && res.ok && res.type === "basic") { const copy = res.clone(); caches.open(CACHE).then((store) => store.put(key, copy)); }
    return res;
  });
  net.catch(() => {});
  const slow = new Promise((resolve) => setTimeout(resolve, 4000)).then(() => kept(key));
  event.respondWith(
    Promise.race([net.catch(() => undefined), slow])
      .then((res) => res || net.catch(() => kept(key)))
      // a server that answers with an error of its own is no better than no answer, if a copy is held
      .then((res) => (res && res.status >= 500 ? kept(key).then((copy) => copy || res) : res))
      .then((res) => res || Response.error())
  );
});
