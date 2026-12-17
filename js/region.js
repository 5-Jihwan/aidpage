/* AidPage — "이 지역은" 서랍 (오른쪽, 데스크톱 전용 1단계). docs/08·10·14 설계.
   역할 분리: 왼쪽 패널 = 지금(특보·대피소·할 일), 이 서랍 = 이 지역은(구조·이력·시설 총량·지원 미리보기).
   한 항목 한 집: 특보는 태그 1개만, 가까운 대피소는 총량 행만. 순위 숫자 없음, 사분위 띠까지만.
   타입(도감) 표시는 2026-10-20 Atlas 분리로 뺐다. 타입은 '지원 미리보기' 키워드 고르기(blockSupport)에만 안 보이게 쓴다.
   lazy import — 평소 0바이트. app.js가 open(ctx) 호출 시 ctx로 상태·도우미를 넘긴다(전역 import 없음). */
let ctx = null, root = null, mobile = false, topic = 'all', _types = null, _demo = null, _rz = null, _sidoDis = null, _welfare = null, _welfareEn = null, _ordin = null;
const J = u => fetch(u, { cache: 'no-cache' }).then(r => r.ok ? r.json() : null).catch(() => null);
const load = async () => {
  [_types, _demo, _rz, _sidoDis, _ordin] = await Promise.all([_types || J('data/ref/sgg_types.json'), _demo || J('data/ref/sgg_demo.json'), _rz || J('data/ref/riskzone_by_sgg.json'), _sidoDis || J('data/ref/sido_disaster.json'), _ordin || J('data/ref/sgg_ordin.json')]);
};
const pct = v => (v * 100).toFixed(1) + '%';
const fmtN = n => Number(n || 0).toLocaleString(ctx.getLang());
const esc = s => ctx.escapeHTML(s);

export function typeOf(sgg) { return _types && _types.sgg ? _types.sgg[String(sgg)] : null; }
export async function ensureDemo() { if (!_demo) _demo = await J('data/ref/sgg_demo.json'); return _demo; }
export function demoOf(sgg) { return _demo && _demo.sgg ? _demo.sgg[String(sgg)] : null; }

function tier(v, q) { if (!q || v == null) return ''; return v >= q.p75 ? 'hi' : v >= q.p50 ? 'mid' : 'lo'; }
function band(v, q, lv) { const tr = tier(v, q); return tr ? `<span class="rg-band ${tr}">${ctx.t(`demo.tier.${tr}.${lv}`)}</span>` : ''; }

/* ---------- 블록들 ---------- */
/* 패널 '지역 정보'(kv)에서 옮겨온 행 — 한 항목 한 집(docs/08 §3): 구조 정보는 서랍이 집 */
function kvRows(s) {
  const t = ctx.t, P = t('kv.places'), row = (k, v, extra) => `<div class="rg-row kv"><span>${k}</span><b>${v}</b><small>${extra || ''}</small></div>`;
  const idx = ctx.state.idx; let out = '';
  if (s.level === 'sido') out += row(t('kv.sggCount'), (idx.sggBySido.get(String(s.sido)) || []).length + P, t('kv.emdCount') + ' ' + ((idx.emdCountBySido && idx.emdCountBySido.get(String(s.sido))) || 0) + P);
  if (s.level === 'sgg') out += row(t('kv.emdCount'), (idx.emdBySgg.get(String(s.sgg)) || []).length + P, `${t('kv.code')} ${esc(String(s.sgg))}`);
  if (s.level === 'emd') { const e = idx.byEmd.get(s.emd); if (e) out += row(t('kv.code'), esc(String(e.code)), `${t('kv.grid')} ${e.nx}, ${e.ny}`); }
  return out;
}
function blockPeople(s) {
  const t = ctx.t, lv = s.level, q = _demo && _demo.q;
  let r = null, nat = _demo && _demo.nation;
  if (lv === 'sgg') r = _demo && _demo.sgg && _demo.sgg[String(s.sgg)];
  if (lv === 'sido' && _demo) { // 시군구 합산
    const idx = ctx.state.idx.sggBySido.get(String(s.sido)) || []; let pop = 0, hh = 0, e = 0, a = 0, si = 0;
    for (const g of idx) { const x = _demo.sgg[g.code]; if (!x) continue; pop += x.pop; hh += x.hh; e += x.e65 * x.pop; a += x.ealone * x.hh; si += x.single * x.hh; }
    if (pop) r = { pop, hh, e65: e / pop, ealone: a / (hh || 1), single: si / (hh || 1) };
  }
  if (lv === 'emd') { const cells = ctx.gridCells(s.sgg), e = ctx.state.idx.byEmd.get(s.emd); const c = e && cells.map(f => f.properties).find(p => p.emd_name === e.name); if (c) r = { pop: c.pop, hh: c.hh, e65: c.elderly65_r, ealone: c.elderly_alone_r, single: c.single_hh_r }; }
  if (!r) return '';
  const row = (k, v, extra) => `<div class="rg-row"><span>${t('demo.' + k)}</span><b>${v}</b><small>${extra || ''}</small></div>`;
  const cmp = k => lv === 'sgg' ? band(r[k], q && q[k], 'sgg') : (nat && nat[k] != null ? `<span class="rg-band nat">${t('demo.nat', { v: pct(nat[k]) })}</span>` : '');
  return `<section class="rg-blk" data-topic="people"><h4>${t('rg.people')} <small>${t('rg.people.s', { d: (_demo && _demo.basis) || '' })}</small></h4>
    ${row('pop', fmtN(r.pop), t('demo.hh', { n: fmtN(r.hh) }))}${row('e65', pct(r.e65), cmp('e65'))}${row('ealone', pct(r.ealone), cmp('ealone'))}${row('single', pct(r.single), cmp('single'))}
    ${kvRows(s)}
    <p class="rg-note">${t('rg.people.n')}</p></section>`;
}

function blockHistory(s) {
  const t = ctx.t, lv = s.level;
  const cells = s.sgg ? ctx.gridCells(s.sgg) : [];
  let ps = cells.map(f => f.properties);
  if (lv === 'emd') { const e = ctx.state.idx.byEmd.get(s.emd); ps = e ? ps.filter(p => p.emd_name === e.name) : []; }
  const n = ps.length, fl = ps.filter(p => (p.flood_hist_n || 0) > 0).length, ls = ps.filter(p => (p.landslide_hist_n || 0) > 0).length;
  const slope = n ? ps.reduce((a, p) => a + (p.slope_mean || 0), 0) / n : null;
  const yrs = [...new Set(ps.flatMap(p => p.flood_years || []))].sort();
  const rz = _rz && _rz.by_sgg && s.sgg ? _rz.by_sgg[String(s.sgg)] : null;
  const row = (k, v, c, cls) => `<div class="rg-row"><span>${t('rg.h.' + k)}</span><b>${v}</b><small class="${cls || ''}">${c || ''}</small></div>`;
  let rows = '';
  if (n) {
    rows += row('flood', `${fl} / ${n}`, fl ? (yrs.length ? yrs.slice(-4).join('·') : '') : t('rg.h.none'), fl ? '' : 'mute');
    rows += row('ls', `${ls} / ${n}`, ls ? '' : t('rg.h.none'), ls ? '' : 'mute');
    rows += row('slope', slope.toFixed(1) + '°', slope >= 17 ? t('rg.h.steep') : slope <= 8 ? t('rg.h.flat') : '');
  }
  if (rz && lv !== 'emd') rows += row('rz', fmtN(rz.n), t('rg.h.rz.s', { f: rz.flood, g: rz.grade1 }));
  // 시도 맥락(통계연보, 시도 단위) — 시도 레벨은 본문, 시군구는 '소속 시도' 한 줄
  const sd = _sidoDis && _sidoDis.sido && _sidoDis.sido[String(s.sido)];
  let sidoLine = '';
  if (sd) {
    const yr = sd.years ? `${sd.years[0]}~${sd.years[1]}` : '';
    const parts = [sd.damage_per_capita_krw != null ? t('rg.h.pc', { v: fmtN(sd.damage_per_capita_krw) }) : '', t('rg.h.self', { v: pct(sd.self_burden_ratio) })].filter(Boolean).join(' · ');
    sidoLine = `<div class="rg-row sido"><span>${lv === 'sido' ? t('rg.h.sido.self') : t('rg.h.sido', { n: esc(ctx.nameOf().sidoName || '') })}</span><b></b><small>${parts} <em>(${yr})</em></small></div>`;
  }
  if (!rows && !sidoLine) return '';
  return `<section class="rg-blk" data-topic="history"><h4>${t('rg.hist')} <small>${t('rg.hist.s')}</small></h4>${rows}${sidoLine}<p class="rg-note warn">${t('rg.hist.n')}</p></section>`;
}

/* 제도·조례(v1.3): 국가법령정보 자치법규 집계(sgg_ordin.json). 건수·보유 여부만 — 순위 없음. 시·도 조례 제외, 통합시는 시 조례 공유 */
function blockInstitutions(s) {
  const t = ctx.t; if (!s.sgg || s.level === 'emd' || !_ordin || !_ordin.sgg) return '';
  const o = _ordin.sgg[String(s.sgg)]; if (!o) return '';
  const d = v => v ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` : '';
  const flag = (k, label) => `<div class="rg-row"><span>${label}</span><b>${o.ord[k] ? '○' : '—'}</b><small class="${o.ord[k] ? '' : 'mute'}">${o.ord[k] ? t('rg.i.yes', { d: d(o.ord[k]) }) : t('rg.i.no')}</small></div>`;
  return `<section class="rg-blk" data-topic="history"><h4>${t('rg.inst')} <small>${t('rg.inst.s')}</small></h4>
    <div class="rg-row"><span>${t('rg.i.n')}</span><b>${fmtN(o.n)}</b><small>${t('rg.i.n.s', { c: fmtN(o.n_ordin) })}${o.shared ? ' · ' + t('rg.i.shared') : ''}</small></div>
    ${flag('insurance', t('rg.i.insurance'))}${flag('relief', t('rg.i.relief'))}${flag('heat', t('rg.i.heat'))}${flag('cold', t('rg.i.cold'))}${flag('safety_basic', t('rg.i.basic'))}
    <p class="rg-note">${t('rg.inst.n')}</p></section>`;
}

async function blockFacilities(s) {
  const t = ctx.t; if (!s.sido) return '';
  const kinds = ['civil_defense', 'heat', 'cold', 'quake', 'steep'];
  // 종류별로 따로 센다(collect 피처에 종류 정보가 없음)
  const byKind = {};
  for (const k of kinds) { const fc = await ctx.collect([k], s.sido); byKind[k] = (s.sgg ? fc.filter(f => String(f.properties.sgg) === String(s.sgg)) : fc).length; }
  const pop = (_demo && _demo.sgg && s.sgg && _demo.sgg[String(s.sgg)] && _demo.sgg[String(s.sgg)].pop) || null;
  const row = (k, label) => byKind[k] == null ? '' : `<div class="rg-row"><span>${label}</span><b>${fmtN(byKind[k])}</b><small>${pop && k === 'civil_defense' ? t('rg.f.per', { v: (byKind[k] / pop * 1e4).toFixed(1) }) : ''}<button type="button" class="rg-map" data-kind="${k}">${t('rg.f.map')}</button></small></div>`;
  const er = (ctx.state.live.er && ctx.state.live.er.by_sgg && s.sgg && ctx.state.live.er.by_sgg[String(s.sgg)]) || null;
  return `<section class="rg-blk" data-topic="facility"><h4>${t('rg.fac')} <small>${t('rg.fac.s')}</small></h4>
    ${row('civil_defense', t('rg.f.cd'))}${row('heat', t('rg.f.heat'))}${row('cold', t('rg.f.cold'))}${row('quake', t('rg.f.quake'))}${row('steep', t('rg.f.steep'))}
    ${er && er.length != null ? `<div class="rg-row"><span>${t('rg.f.er')}</span><b>${fmtN(er.length)}</b><small>${t('rg.f.er.s')}</small></div>` : ''}
    <p class="rg-note">${t('rg.fac.n')}</p></section>`;
}

/* 지원 미리보기: 타입 → 키워드 → 복지 3건 (집은 '지원 찾기' 탭) */
const TY_KW = { '물': ['풍수해', '침수', '재난'], '산': ['산사태', '재난', '재해'], '바다': ['어선', '어업', '풍수해'], '마름': ['가뭄', '농업', '급수'], '교통': ['교통', '보행', '안전'], '화재': ['화재', '소방', '주택'], '이방': ['외국인', '다문화', '이주'], '돌봄': ['장애', '돌봄', '활동지원'], '살림': ['기초생활', '저소득', '긴급복지'], '평온': ['재난', '풍수해'], '노년': ['노인', '독거', '어르신'], '홀로': ['1인', '긴급복지', '돌봄'], '들': ['농업', '농어'], '도심': ['긴급복지'] };
async function blockSupport(s, ty) {
  const t = ctx.t; if (!ty) return '';
  if (!_welfare) _welfare = await J('data/ref/welfare.json');
  if (ctx.getLang() !== 'ko' && !_welfareEn) _welfareEn = await J('data/ref/welfare_en.json');
  if (!_welfare || !_welfare.items) return '';
  const kws = [...new Set([...(TY_KW[ty.primary] || []), ...(TY_KW[ty.social] || []), ...((ty.traits || [ty.secondary]).flatMap(k => TY_KW[k] || []))])];
  const scored = [];
  for (const it of _welfare.items) { const name = it['서비스명'] || '', sum = it['서비스요약'] || ''; let sc = 0; for (const k of kws) { if (name.includes(k)) sc += 3; else if (sum.includes(k)) sc += 1; } if (sc) scored.push([sc, it]); }
  const top = scored.sort((a, b) => b[0] - a[0]).slice(0, 3).map(x => x[1]);
  if (!top.length) return '';
  const nm = it => { const x = _welfareEn && _welfareEn.items && _welfareEn.items[it['서비스아이디']]; return x && x[0] ? x[0] : it['서비스명']; };
  const ag = it => (_welfareEn && _welfareEn.agency && _welfareEn.agency[it['소관부처명']]) || it['소관부처명'] || '';
  return `<section class="rg-blk" data-topic="support"><h4>${t('rg.sup')} <small>${t('rg.sup.s')}</small></h4>
    ${top.map(it => `<a class="rg-link" href="${esc(it['서비스URL'] || '#')}" target="_blank" rel="noopener" data-stat="welfare_click">${esc(nm(it))}<small>${esc(ag(it))}</small></a>`).join('')}
    <button type="button" class="btn btn-primary btn-sm rg-find">${t('rg.sup.go')}</button></section>`;
}

/* ---------- 렌더 ---------- */
export async function render() {
  if (!root || !ctx) return;
  try { await renderInner(); }
  catch (e) { // 폰에서 오류가 조용히 화면을 비우던 전례 — 실패는 보이게, 계측은 기기군별로
    console.warn('region render', e);
    root.innerHTML = `<p class="rg-note warn">${ctx.t('rg.err')}</p>`;
    try { ctx.stat(mobile ? 'js_error_m' : 'js_error_d'); } catch (e2) { /* no-op */ }
  }
}
async function renderInner() {
  const s = ctx.state, t = ctx.t;
  if (s.level === 'nation') { close(); return; }
  await load();
  const n = ctx.nameOf();
  const name = s.level === 'emd' ? n.emdName : s.level === 'sgg' ? n.sggName : n.sidoName;
  const ty = s.level === 'sgg' ? typeOf(s.sgg) : null;
  const ws = ctx.warningsFor(s.sgg, s.sido);
  const warnTag = ws.length ? `<span class="tag danger">${esc(ctx.warnName(ws[0].type, ws[0].level))}${ws.length > 1 ? ` +${ws.length - 1}` : ''}</span>` : s.level === 'sido' ? '' : ctx.warnFresh() ? `<span class="tag teal">${t('rg.nowarn')}</span>` : `<span class="tag">${t('risk.unknown')}</span>`;   // 시·도 단위는 시군구 특보를 세지 않으므로 '없음'이라고 하지 않는다
  const [people, hist0, fac, sup] = await Promise.all([blockPeople(s), blockHistory(s), blockFacilities(s), blockSupport(s, ty)]);
  const hist = hist0 + blockInstitutions(s);
  root.innerHTML = `${mobile ? '' : `<div class="rg-head"><div><div class="eyebrow">${t('rg.eyebrow')}</div><h3>${esc(name)}</h3></div><button type="button" class="rg-x" aria-label="${t('rg.close')}">✕</button></div>`}
    <div class="rg-tags">${warnTag}</div>
    <div class="rg-filters">${['all', 'people', 'history', 'facility', 'support'].map(k => `<button type="button" class="chip ${topic === k ? 'is-on' : ''}" data-topic="${k}">${t('rg.topic.' + k)}</button>`).join('')}</div>
    <div class="rg-body">${people}${hist}${fac}${sup}</div>
    <p class="rg-src">${t('rg.src')}</p>`;
  applyTopic();
  const x = root.querySelector('.rg-x'); if (x) x.addEventListener('click', () => close(true));
  root.querySelectorAll('.rg-filters .chip').forEach(b => b.addEventListener('click', () => { topic = b.dataset.topic; root.querySelectorAll('.rg-filters .chip').forEach(x => x.classList.toggle('is-on', x === b)); applyTopic(); }));
  root.querySelectorAll('.rg-map').forEach(b => b.addEventListener('click', () => { ctx.toggleKind(b.dataset.kind); ctx.stat('region_maplink'); }));
  const f = root.querySelector('.rg-find'); if (f) f.addEventListener('click', () => { ctx.stat('region_to_find'); ctx.goFind(); });
}
function applyTopic() { root.querySelectorAll('.rg-blk').forEach(b => { b.hidden = topic !== 'all' && b.dataset.topic !== topic; }); }
export function init(c) { ctx = c; if (!init._esc) { init._esc = true; addEventListener('keydown', e => { if (e.key === 'Escape' && isOpen()) close(true); }); } }
export function isOpen() { return !!(root && !root.hidden); }
/* opts.mobile=true → 시트 안 #regionMobile(두 번째 탭)에 그린다. 데스크톱은 오른쪽 #regionDrawer. */
export async function open(c, opts) {
  ctx = c; mobile = !!(opts && opts.mobile);
  const other = document.getElementById(mobile ? 'regionDrawer' : 'regionMobile'); if (other) other.hidden = true;
  root = document.getElementById(mobile ? 'regionMobile' : 'regionDrawer'); if (!root) return;
  topic = 'all'; root.hidden = false;
  const stage = document.querySelector('.stage'), now = document.getElementById('nowRegion');
  if (stage) stage.classList.toggle('has-drawer', !mobile);
  if (now) now.classList.toggle('rt-region', mobile);
  ctx.state._drawerOpen = true; ctx.onOpen && ctx.onOpen();
  ctx.stat(mobile ? 'region_open_m' : 'region_open');
  await render();
}
export function close(user) {
  if (!root) return;
  root.hidden = true;
  const stage = document.querySelector('.stage'), now = document.getElementById('nowRegion');
  if (stage) stage.classList.remove('has-drawer');
  if (now) now.classList.remove('rt-region');
  if (ctx) { ctx.state._drawerOpen = false; ctx.onClose && ctx.onClose(user); }
}
export function refresh() { if (isOpen()) render(); }
