/* AidPage service worker — offline shell + data the user has already seen.
   Strategy
   - app shell (html/css/js/manifest): network-first (fresh deploys), cached copy when offline
   - reference data (admin boundaries, rules, ref): cache-first, refreshed in background
   - live data (data/live/*): network-first, fall back to cache
   - facility/grid files (data/shelters, data/grid): cache-first once fetched (only what the user opened)
   - fonts/: own cache 'safepic-fonts' that survives version bumps
   - map tiles / CDN: never cached here (browser HTTP cache handles them)
   캐시를 셸/데이터로 나눈 이유: 예전엔 참조·시설·격자까지 VERSION 캐시에 있어서,
   셸 버전을 올릴 때마다(하루 10여 회) 138MB 격자를 포함한 전부가 삭제·재다운로드됐다.
   버전을 타는 건 셸뿐이고, 데이터는 DATA_CACHE에서 배포와 무관하게 살아남는다. */
const VERSION = 'safepic-20261224a';   // 앱 셸 전용 — 배포마다 바뀐다
const DATA_CACHE = 'safepic-data-8';   // 참조·시설·격자 — 셸 버전을 올려도 살아남는다. 시설을 다시 만들면 번호를 올려야 기존 방문자에게 감(cacheFirst는 한 번 받으면 갱신 안 함) — 2: 10-11 개편 구 빈칸 · 3: 10-14 광주·전남 응급실·미세먼지쉼터·광주 경찰서 빈칸 · 4: 10-14 Atlas v1.7(타입 v1.4.2·대피 접근 정의 통일) · 5: 10-14 전남 코드표 정정(시설)·대피 접근 hz_all · 6: 10-31 임시주거시설 잘못된 좌표 13건 제외·소방서 빈 시도 OSM 보충 · 7: 11-01 전 층 위치 정리 반영 대피 접근 재계산 · 8: 11-02 소방서 OSM 이름 정리
const FONT_CACHE = 'safepic-fonts';
const KEEP = [VERSION, DATA_CACHE, FONT_CACHE];
const SHELL = [   // → VERSION 캐시 (배포마다 교체)
  './', './index.html', './css/style.css', './css/style_more.css', './css/style_fx.css', './js/app.js', './js/app_map.js', './js/app_layers.js', './js/app_panel.js', './js/app_wx.js', './js/app_ui.js', './js/app_wizard.js', './js/app_guide.js', './js/i18n.js', './js/rules.js', './js/shelters.js', './js/grid.js', './js/api.js', './js/access.js', './js/region.js',
  './manifest.webmanifest',
];
const SHELL_DATA = [  // → DATA_CACHE (배포와 무관하게 유지). cacheFirst가 읽는 캐시와 같아야 프리캐시가 쓸모 있다.
  './data/admin/kr_sido.geojson', './data/admin/kr_sgg.geojson', './data/admin/emd_index.json', './data/admin/sgg_index.json', './data/admin/meta.json', './data/admin/landmarks.geojson',
  './data/ref/psych_centers.json', './data/ref/tips.json', './data/shelters/index.json',
  './rules/cash.json', './rules/changelog.json', './rules/heat_cold.json', './rules/insurance.json', './rules/procedures.json', './rules/relief_fund.json', './rules/indirect.json', './rules/guide.json', './rules/en.json',
];
const precache = (name, urls) => caches.open(name).then(c => Promise.allSettled(urls.map(u => c.add(u).catch(() => null))));
self.addEventListener('install', e => {
  // SHELL_DATA(수 MB 지리 데이터)는 install을 막지 않는다 — 첫 방문에서 페이지 자체 요청과
  // 프리캐시가 같은 파일을 동시 이중 다운로드하며 첫 화면을 느리게 하던 원인(09-02).
  e.waitUntil(precache(VERSION, SHELL).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => !KEEP.includes(k)).map(k => caches.delete(k)))).then(() => self.clients.claim())
    // 데이터 프리캐시(오프라인 대비)는 첫 화면이 자리잡은 뒤 — 이미 cacheFirst가 채운 URL은 add가 덮어써도 무해
    .then(() => new Promise(r => setTimeout(r, 8000))).then(() => precache(DATA_CACHE, SHELL_DATA)));
});
self.addEventListener('fetch', e => {
  const req = e.request; if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return; // tiles, fonts, CDN: leave to the browser
  const p = url.pathname;
  if (p.includes('/data/live/')) { e.respondWith(networkFirst(req)); return; }
  if (p.includes('/fonts/')) { e.respondWith(fontCache(req)); return; }
  if (p.includes('/data/shelters/') || p.includes('/data/grid/') || p.includes('/data/admin/kr_emd')) { e.respondWith(cacheFirst(req, true)); return; }
  if (p.includes('/rules/')) { e.respondWith(networkFirst(req, DATA_CACHE)); return; }   // 금액·기한이 한 번 늦게 바뀌면 안 된다
  if (p.includes('/data/')) { e.respondWith(cacheFirst(req, false)); return; }
  e.respondWith(networkFirst(req)); // html/css/js: always fresh when online, cached when not
});
async function fontCache(req) {
  const c = await caches.open(FONT_CACHE);
  const hit = await c.match(req); if (hit) return hit;
  try { const r = await fetch(req); if (r.ok) c.put(req, r.clone()); return r; } catch { return Response.error(); }
}
async function cacheFirst(req, bigData) {
  const c = await caches.open(DATA_CACHE);
  const hit = await c.match(req, { ignoreSearch: true });
  if (hit) { if (!bigData) refresh(req, c); return hit; }
  try { const r = await fetch(req); if (r.ok) c.put(req, r.clone()); return r; } catch { return hit || Response.error(); }
}
async function networkFirst(req, name = VERSION) {
  const c = await caches.open(name);
  // bypass the HTTP cache for the app shell so a fixed deploy reaches users immediately
  const fresh = new Request(req.url, { cache: 'no-cache', credentials: 'same-origin' });
  const net = fetch(fresh).then(r => { if (r.ok) c.put(req, r.clone()); return r; });
  net.catch(() => {});
  try {
    const r = await Promise.race([net, new Promise(ok => setTimeout(ok, 4000, null))]);
    // 4초를 넘기면 같은 주소(?v= 포함)의 저장본만 쓴다 — 버전이 다른 모듈이 섞이면 앱이 깨진다
    return r || (await c.match(req)) || await net;
  } catch { return (await c.match(req, { ignoreSearch: true })) || Response.error(); }
}
function refresh(req, c) { fetch(req).then(r => { if (r.ok) c.put(req, r.clone()); }).catch(() => {}); }

/* ── 웹 푸시 — 서버는 페이로드 없이 "신호"만 보낸다(개인정보 미발송).
   수신 시 alerts.json을 새로 읽어, 구독한 지역에 해당하는 특보·재난문자로
   "지금 무엇을 하면 되는가" 알림을 구성한다. 지역은 구독 시 페이지가 IndexedDB에 저장. ── */
function pushDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('aidpage-push', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function pushRegion() {
  try {
    const db = await pushDB();
    return await new Promise((res) => {
      const g = db.transaction('kv').objectStore('kv').get('region');
      g.onsuccess = () => res(g.result || null); g.onerror = () => res(null);
    });
  } catch { return null; }
}
self.addEventListener('push', (e) => {
  e.waitUntil((async () => {
    const reg = await pushRegion();  // { sgg, sido, sggName, sidoName }
    let title = 'AidPage', body = '새 재난 정보가 있습니다. 열어서 확인하세요.', tag = 'aidpage-alert';
    try {
      const r = await fetch('data/live/alerts.json', { cache: 'no-cache' });
      const d = await r.json();
      const ws = (d.warnings && d.warnings.items) || [], has = (w, f) => (w.area_codes || []).some(c => f(String(c)));
      const own = reg ? ws.filter(w => has(w, c => c === reg.sgg)) : ws;
      const hit = own.length || !reg ? own : ws.filter(w => has(w, c => c.slice(0, 2) === reg.sido));
      const where = !reg ? '' : own.length ? reg.sggName : reg.sidoName;   // 시·도 안 다른 곳의 특보에 내 시군구 이름을 붙이지 않는다
      const msgs = ((d.messages && d.messages.items) || []).filter(m => {
        return !reg || (m.region || '').split(',').some(x => x.trim() === '전국' || (reg.sidoName && x.trim().startsWith(reg.sidoName)));
      });
      if (hit.length) {
        title = `${where ? where + ' — ' : ''}${hit[0].type} ${hit[0].level} 발효`;
        body = '대피소 위치와 지금 할 일을 확인하세요.';
        tag = 'aidpage-warn';
      } else if (msgs.length) {
        title = `${reg && reg.sidoName ? reg.sidoName + ' ' : ''}긴급재난문자`;
        body = (msgs[0].text || '').slice(0, 120);
        tag = 'aidpage-msg';
      }
    } catch { /* 오프라인 등 — 기본 문구로 알림 */ }
    await self.registration.showNotification(title, {
      body, tag, renotify: false, icon: 'og.png', badge: 'og.png',
      data: { url: self.registration.scope },
    });
  })());
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const url = (e.notification.data && e.notification.data.url) || self.registration.scope;
    const wins = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) if (w.url.startsWith(self.registration.scope)) return w.focus();
    return clients.openWindow(url);
  })());
});
