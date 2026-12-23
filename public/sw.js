// アプリの画面(HTML/CSS/JS)を控えておき、サーバーに繋がらないときだけそれを出す。
//
// 常に「まずサーバーから取る、だめなら控え」の順(network-first)。以前は控えを優先して
// いたため、CACHE_NAMEを上げ忘れると変更が永久に反映されなかったり、新しいHTMLと古いJSが
// 混ざって動かなくなったりした。サーバーは同じPC(か同じLAN)なので、毎回取りに行っても遅くない。
// 画面のファイルを変更しただけならこのファイルを触る必要はない。
// ファイルを追加・削除したときだけSHELL_FILESを直す。
const CACHE_NAME = "deck-viewer-shell-v226";
const SHELL_FILES = [
  "index.html",
  "deck-view.html",
  "builder.html",
  "pool-detail.html",
  "css/style.css",
  "js/api.js",
  "js/dialog.js",
  "js/card-data.js",
  "js/card-filter.js",
  "js/card-render.js",
  "js/crop.js",
  "js/sortable.js",
  "js/home.js",
  "js/deck-view.js",
  "js/builder.js",
  "js/pool-detail.js",
  "js/register-sw.js",
  "manifest.webmanifest",
  "icons/icon-192.png",
  "icons/icon-512.png",
];
const SHELL_URLS = new Set(SHELL_FILES.map((file) => new URL(file, self.registration.scope).href));

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_FILES)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  // "/" は index.html、"builder.html?id=..." は builder.html の控えとして扱う。
  const url = new URL(event.request.url);
  url.search = "";
  url.hash = "";
  if (url.pathname.endsWith("/")) url.pathname += "index.html";
  if (event.request.method !== "GET" || !SHELL_URLS.has(url.href)) return; // カード情報・画像などは素通し
  event.respondWith(networkFirst(event, url.href));
});

async function networkFirst(event, shellUrl) {
  try {
    const res = await fetch(event.request);
    if (res.ok) {
      const copy = res.clone();
      event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(shellUrl, copy)));
    }
    return res;
  } catch (err) {
    const cached = await caches.match(shellUrl);
    if (cached) return cached;
    throw err;
  }
}
