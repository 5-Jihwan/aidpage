/* 지내는 곳·재난 종류 질문과 그에 따른 안내 묶음 — 12-24 app_wizard.js가 500줄에 닿아 따로 둔다. */
import { t } from './i18n.js?v=20261224a';
import { $, $$, state } from './app.js?v=20261224a';
import { nameOf } from './app_panel.js?v=20261224a';
import { acc, itemHTML } from './app_wizard.js?v=20261224a';

/* 질문 안의 선택지를 지금 고른 값에 맞춘다. 값을 코드로 넣는 길(카드·공유 링크·초기화)이 여럿이라 읽기 직전에도 부른다. */
export function syncWizardOpts() {
  const f = $('#wizard'); if (!f) return;
  const hz = f.elements.hazard.value, biz = ['shop', 'farm'].includes(f.elements.housing.value);
  for (const v of ['flood', 'half', 'full', 'goods']) {   // 가게·농가에는 집을 묻는 말이 맞지 않는다
    const s = f.querySelector(`input[name=damage][value=${v}] + span`), k = `d.${v}${biz ? '.biz' : ''}`;
    if (s.dataset.i18n !== k) { s.dataset.i18n = k; s.textContent = t(k); }
  }
  const mn = f.querySelector('input[name=damage][value=minor]');   // 소파는 지진에만 있는 등급
  mn.closest('label').hidden = hz !== 'quake'; if (hz !== 'quake') mn.checked = false;
  if (hz) $$('input[name=damage][value=heat],input[name=damage][value=cold]', f).forEach(c => { c.checked = false; });   // 재난 종류를 직접 골랐으면 폭염·한파 카드에서 온 값은 지운다
}

export function initGuide(f) {
  f.addEventListener('change', syncWizardOpts);
  f.addEventListener('reset', () => { $('#stayHint').hidden = $('#pastHint').hidden = true; setTimeout(syncWizardOpts); });
}

/* 공유 링크의 z(재난 종류)·st(지내는 곳)를 질문에 되돌린다 */
export function applyGuideParams(p, f) {
  $$('input[name=hazard],input[name=stay]', f).forEach(r => { r.checked = r.value === p.get(r.name === 'hazard' ? 'z' : 'st'); });
}

export function stayHTML(res, inp) {
  if (!inp.stay) return '';
  const items = (res.guide || []).filter(r => r.id.startsWith('guide.stay.'));
  return acc('stay', t('gd.stay.' + inp.stay), '', `<p class="gd-lead">${t('gd.lead.' + inp.stay)}</p>${items.map(itemHTML).join('')}`, { open: true });
}

export function knowHTML(res) {
  const items = (res.guide || []).filter(r => !r.id.startsWith('guide.stay.'));
  return acc('know', t('gd.know'), t('res.n', { n: items.length }), items.map(itemHTML).join(''));
}

/* 산불·화재: 금액과 10일 기한은 자연재난 기준이라 계산하지 않고, 법령에서 확인한 내용만 보여 준다 */
export function renderFire(res, inp) {
  const el = $('#result'), n = nameOf(); el.hidden = false;
  const place = state.sgg ? [n.sidoName, n.sggName, n.emdName].filter(Boolean).join(' ') : t('res.noloc');
  el.innerHTML = `
    <div class="result-head"><div><div class="eyebrow mono">${place}</div><h2>${t('fire.h')}</h2><div class="fine xlat-note">${t('lang.rulesEn')}</div></div><div class="result-tools"><button type="button" class="btn btn-ghost" id="btnEdit">${t('res.edit')}</button></div></div>
    <div class="first wait"><h3>${t('first.h')}</h3><div class="first-do">${t('fire.do')}</div></div>
    <p class="gd-lead">${t('fire.note')}</p>
    ${stayHTML(res, inp)}
    <div class="result-block">${(res.guide || []).filter(r => !r.id.startsWith('guide.stay.')).map(itemHTML).join('')}</div>
    <details class="disc"><summary>${t('res.disc.s')} <u>${t('res.disc.more')}</u></summary><div class="disclaimer">${t('res.disc')}</div></details>`;
  $('#btnEdit').onclick = () => { el.hidden = true; $('#panelScroll').scrollTop = 0; };
  $('#panelScroll').scrollTo({ top: el.offsetTop - 12, behavior: 'smooth' });
}
