// node scripts/test_rules.mjs
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RULES_DIR = path.join(ROOT, 'rules');
const { loadRules, evaluate, formatKRW, addDays, diffDays, LABELS } = await import(pathToFileURL(path.join(ROOT, 'js', 'rules.js')).href);

// ---- 0. 모든 JSON 파싱 + 필수 필드 ----
const files = (await readdir(RULES_DIR)).filter((f) => f.endsWith('.json') && f !== 'en.json' && f !== 'changelog.json'); // en=언어 오버레이(객체), changelog=이력
const stats = { files: {}, confidence: { verified: 0, reported: 0, estimate: 0 } };
for (const f of files) {
  const doc = JSON.parse(await readFile(path.join(RULES_DIR, f), 'utf8'));
  assert.ok(doc.meta && doc.meta.title && doc.meta.asof, `${f}: meta.title/asof`);
  const items = doc.rules || doc.steps || doc.entries || [];
  stats.files[f] = items.length;
  for (const r of items) {
    for (const k of ['basis', 'basis_url', 'confidence']) assert.ok(r[k], `${f}:${r.id || r.title} missing ${k}`);
    if (doc.rules) {
      for (const k of ['id', 'group', 'label', 'summary', 'conditions', 'channel', 'amount_text', 'unit', 'where', 'docs', 'effective_from', 'rate_asof', 'notes']) {
        assert.ok(k in r, `${f}:${r.id} missing ${k}`);
      }
      assert.ok(r.amount_krw === null || typeof r.amount_krw === 'number', `${f}:${r.id} amount_krw`);
      if (r.amount_krw == null) assert.ok(r.amount_text, `${f}:${r.id} needs amount_text when amount_krw null`);
    }
    stats.confidence[r.confidence] = (stats.confidence[r.confidence] || 0) + 1;
  }
}

const rules = await loadRules('rules/', async (name) => JSON.parse(await readFile(path.join(RULES_DIR, `${name}.json`), 'utf8')));

const ids = (arr) => arr.map((r) => r.id);
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

// ---- 1. 임차·침수·수급·특별재난지역 ----
test('임차 침수 수급 특별재난지역 → 350+200만원, 건보 경감 포함', () => {
  const r = evaluate(rules, { housing: 'rent', damage: ['flood'], household: ['basic'], special_zone: true, hazard: 'rain', event_end: '2026-08-15', today: '2026-08-21' });
  assert.ok(ids(r.cash).includes('cash.house_flood'));
  assert.ok(ids(r.relief_fund).includes('relief_fund.house_flood'));
  assert.equal(r.total_cash_krw, 5_500_000);
  assert.ok(ids(r.auto).includes('indirect.nhis_premium'));
  assert.ok(ids(r.auto).includes('indirect.electricity'));
  assert.ok(ids(r.apply).includes('indirect.telecom'));
  assert.ok(ids(r.apply).includes('indirect.emergency_welfare'), '수급자 → 긴급복지 표시');
  assert.ok(ids(r.insurance).includes('insurance.house_basic'));
  assert.ok(!ids(r.cash).includes('cash.house_full'), '임차는 전파 지원금 비대상');
  assert.ok(!ids(r.apply).includes('indirect.local_tax'), '임차는 재산세 감면 비대상');
});

// ---- 2. 상가 침수 ----
test('상가 침수 → 소상공인 300만원, 의연금 없음', () => {
  const r = evaluate(rules, { housing: 'shop', damage: ['flood'], household: [], special_zone: false, hazard: 'rain', event_end: '2026-08-15', today: '2026-08-21' });
  assert.deepEqual(ids(r.cash), ['cash.small_biz_stability']);
  assert.equal(r.relief_fund.length, 0);
  assert.equal(r.total_cash_krw, 3_000_000);
  assert.ok(ids(r.apply).includes('indirect.sme_guarantee'));
  assert.ok(ids(r.insurance).includes('insurance.small_biz'));
});

// ---- 3. 전파 자가 ----
test('전파 자가 → 범위 텍스트, 의연금 1,000만원, 합계에 미확정 표시', () => {
  const r = evaluate(rules, { housing: 'own', damage: ['full'], household: [], special_zone: true, hazard: 'typhoon', event_end: '2026-08-15', today: '2026-08-21' });
  const full = r.cash.find((x) => x.id === 'cash.house_full');
  assert.ok(full && full.amount_krw === null && /2,200만/.test(full.amount_text));
  assert.ok(!ids(r.cash).includes('cash.tenant_subsidy'));
  assert.equal(r.total_cash_krw, 10_000_000);
  assert.ok(r.total_cash_has_unpriced);
  assert.ok(/미확정/.test(r.total_cash_text));
  assert.ok(ids(r.auto).includes('indirect.tv_license'));
});

// ---- 4. 특별재난지역 아님 ----
test('special_zone=false → 특별재난지역 전용 항목 제외', () => {
  const r = evaluate(rules, { housing: 'own', damage: ['flood'], special_zone: false, hazard: 'rain', event_end: '2026-08-15', today: '2026-08-21' });
  const all = [...ids(r.auto), ...ids(r.apply), ...ids(r.info)];
  for (const id of ['indirect.nhis_premium', 'indirect.electricity', 'indirect.telecom', 'indirect.citygas', 'indirect.military_postpone']) {
    assert.ok(!all.includes(id), `${id} should be absent`);
  }
  assert.ok(all.includes('indirect.local_tax'));
  assert.ok(all.includes('indirect.national_tax'));
  assert.ok(all.includes('indirect.nps_exemption'));
  assert.equal(r.total_cash_krw, 5_500_000, '재난지원금 350 + 의연금 200 은 일반지역도 동일');
});

// ---- 5. 마감 계산 ----
test('deadline: 종료일 2026-08-15, 오늘 08-21 → due 08-25, D-4', () => {
  const r = evaluate(rules, { housing: 'own', damage: ['flood'], hazard: 'rain', event_end: '2026-08-15', today: '2026-08-21' });
  assert.equal(r.deadlines.length, 1);
  assert.equal(r.deadlines[0].due, '2026-08-25');
  assert.equal(r.deadlines[0].days_left, 4);
  assert.ok(/D-4/.test(r.todo[0].text));
});

test('deadline: 월말 넘김·마감 경과', () => {
  assert.equal(addDays('2026-08-25', 10), '2026-09-04');
  assert.equal(addDays('2026-12-28', 10), '2027-01-07');
  assert.equal(diffDays('2026-08-21', '2026-08-21'), 0);
  const r = evaluate(rules, { housing: 'own', damage: ['flood'], hazard: 'rain', event_end: '2026-08-01', today: '2026-08-21' });
  assert.equal(r.deadlines[0].days_left, -10);
  assert.ok(/경과/.test(r.todo[0].text));
  const r2 = evaluate(rules, { housing: 'own', damage: ['flood'], hazard: 'rain', today: '2026-08-21' });
  assert.equal(r2.deadlines.length, 0, '종료일 없으면 마감 미산출');
});

// ---- 6. 세입자 반파 ----
test('임차 반파 → 세입자보조 600 + 의연금 500, 전파·반파 자가 항목 없음', () => {
  const r = evaluate(rules, { housing: 'rent', damage: ['half'], hazard: 'rain', special_zone: true, event_end: '2026-08-15', today: '2026-08-21' });
  assert.ok(ids(r.cash).includes('cash.tenant_subsidy'));
  assert.ok(!ids(r.cash).includes('cash.house_half'));
  assert.ok(ids(r.relief_fund).includes('relief_fund.house_half'));
  assert.equal(r.total_cash_krw, 11_000_000);
  assert.ok(ids(r.apply).includes('indirect.temp_housing'));
});

// ---- 7. 부상: exclusive_group 최소값 ----
test('부상 → 의연금 1~7급·8~14급 모두 표시, 합계는 500만원만', () => {
  const r = evaluate(rules, { housing: 'own', damage: ['injury'], hazard: 'rain', today: '2026-08-21' });
  assert.ok(ids(r.relief_fund).includes('relief_fund.injury_severe'));
  assert.ok(ids(r.relief_fund).includes('relief_fund.injury_minor'));
  assert.equal(r.total_cash_krw, 5_000_000);
  assert.ok(ids(r.cash).includes('cash.injury'));
});

// ---- 8. 폭염 ----
test('폭염 + 노인 수급 → 쉼터·에너지바우처, 주택 현금항목 없음', () => {
  const r = evaluate(rules, { housing: 'rent', damage: ['heat'], household: ['senior', 'basic'], hazard: 'heat', today: '2026-08-21' });
  assert.equal(r.cash.length, 0);
  assert.equal(r.relief_fund.length, 0);
  assert.ok(ids(r.heat_cold).includes('heat_cold.heat_shelter'));
  assert.ok(!ids(r.heat_cold).includes('heat_cold.cold_shelter'));
  assert.ok(ids(r.apply).includes('heat_cold.energy_voucher'));
  assert.ok(ids(r.info).includes('heat_cold.heat_illness_care'));
  assert.ok(/쉼터/.test(r.todo[0].text));
  assert.equal(r.deadlines.length, 0);
});

// ---- 9. 지진 ----
test('지진 소파(minor) 자가 → 의연금 소파 200만원, 침수 항목 없음', () => {
  const r = evaluate(rules, { housing: 'own', damage: ['minor'], hazard: 'quake', today: '2026-08-21' });
  assert.ok(ids(r.relief_fund).includes('relief_fund.house_minor_quake'));
  assert.ok(!ids(r.relief_fund).includes('relief_fund.house_flood'), '침수 의연금은 지진 hazard 제외');
  assert.ok(!ids(r.cash).includes('cash.house_flood'), '침수 지원금은 지진 hazard 제외');
  const r2 = evaluate(rules, { housing: 'own', damage: ['half'], hazard: 'quake', today: '2026-08-21' });
  assert.ok(ids(r2.relief_fund).includes('relief_fund.house_half'));
  assert.ok(!ids(r2.relief_fund).includes('relief_fund.house_minor_quake'));
});

// ---- 10. 농가 ----
test('농가 침수 → 농경지 복구(금액 미확정)·경영상피해 의연금 200만원·농업자금·온실보험, 주택 침수금 없음', () => {
  const r = evaluate(rules, { housing: 'farm', damage: ['flood'], hazard: 'rain', today: '2026-08-21' });
  assert.ok(ids(r.cash).includes('cash.farm_recovery'));
  assert.ok(ids(r.relief_fund).includes('relief_fund.business'));
  assert.ok(!ids(r.cash).includes('cash.house_flood'));
  assert.equal(r.total_cash_krw, 2000000);
  assert.ok(r.total_cash_has_unpriced);
  assert.ok(ids(r.apply).includes('indirect.farm_loan_relief'));
  assert.ok(ids(r.insurance).includes('insurance.greenhouse'));
});

// ---- 11. 복수 피해 ----
test('자가 침수+가재도구 → 침수 항목 중복 없음(1회 매칭)', () => {
  const r = evaluate(rules, { housing: 'own', damage: ['flood', 'goods'], hazard: 'rain', today: '2026-08-21' });
  assert.equal(ids(r.cash).filter((x) => x === 'cash.house_flood').length, 1);
  assert.equal(r.total_cash_krw, 5_500_000);
});

// ---- 12. 입력 없음 ----
test('빈 입력 → 현금 0, 오류 없음, todo 3개', () => {
  const r = evaluate(rules, {});
  assert.equal(r.total_cash_krw, 0);
  assert.equal(r.todo.length, 3);
  assert.ok(Array.isArray(r.timeline) && r.timeline.length === 6);
});

// ---- 13. formatKRW ----
test('formatKRW', () => {
  assert.equal(formatKRW(3_500_000), '350만원');
  assert.equal(formatKRW(10_000_000), '1,000만원');
  assert.equal(formatKRW(100_000_000), '1억원');
  assert.equal(formatKRW(12_500), '12,500원');
  assert.equal(formatKRW(0), '0원');
  assert.equal(formatKRW(null), '—');
});

// ---- 14. 타임라인 ----
test('timeline: 피해신고 단계에 due 계산', () => {
  const r = evaluate(rules, { housing: 'own', damage: ['flood'], hazard: 'rain', event_end: '2026-08-15', today: '2026-08-21' });
  const rep = r.timeline.find((s) => s.id === 'proc.report');
  assert.equal(rep.due, '2026-08-25');
  assert.equal(rep.days_left, 4);
  assert.equal(r.timeline[0].id, 'proc.evidence');
});

// ---- 15. 모든 규칙 도달 가능성 ----
test('모든 규칙이 최소 1개 입력 조합에서 매칭됨(dead rule 없음)', () => {
  const hit = new Set();
  const housings = ['own', 'rent', 'shop', 'farm'];
  const damages = ['flood', 'minor', 'half', 'full', 'goods', 'injury', 'death', 'heat', 'cold'];
  const hazards = ['rain', 'typhoon', 'heat', 'cold', 'quake', 'landslide', 'snow', 'wind', 'fire', 'any'];
  for (const housing of housings) for (const d of damages) for (const hz of hazards) for (const sz of [true, false]) for (const stay of [null, ...Object.keys(LABELS.stay)]) {
    const r = evaluate(rules, { housing, damage: [d], household: ['basic', 'near_poor', 'single_parent', 'senior', 'disabled'], special_zone: sz, hazard: hz, stay, today: '2026-08-21' });
    r.matched_ids.forEach((id) => hit.add(id));
  }
  const dead = rules.all.map((r) => r.id).filter((id) => !hit.has(id));
  assert.deepEqual(dead, [], `dead rules: ${dead.join(', ')}`);
});

// ---- 16. 규칙 파일 자체의 일관성 ----
test('conditions 값이 LABELS에 있음(오타면 그 규칙이 조용히 안 뜬다)', () => {
  const bad = [];
  for (const r of rules.all) for (const k of ['housing', 'damage', 'household', 'hazard', 'stay']) {
    for (const v of r.conditions[k] || []) if (!(v in LABELS[k])) bad.push(`${r.id}:${k}=${v}`);
  }
  assert.deepEqual(bad, []);
});

test('금액 숫자와 금액 문구가 일치', () => {
  const bad = rules.all.filter((r) => r.amount_krw != null && !r.amount_text.includes(formatKRW(r.amount_krw))).map((r) => `${r.id}: ${r.amount_krw} / ${r.amount_text}`);
  assert.deepEqual(bad, []);
});

test('근거 주소·날짜 형식', () => {
  const ISO = /^\d{4}-\d{2}-\d{2}/;
  const bad = [];
  for (const r of rules.all) {
    if (!/^https:\/\//.test(r.basis_url)) bad.push(`${r.id} basis_url`);
    for (const k of ['effective_from', 'rate_asof']) if (r[k] && !ISO.test(r[k])) bad.push(`${r.id} ${k}=${r[k]}`);
  }
  assert.deepEqual(bad, []);
});

test('영어판이 모든 규칙·절차를 덮음', async () => {
  const en = JSON.parse(await readFile(path.join(RULES_DIR, 'en.json'), 'utf8'));
  assert.deepEqual(rules.all.map((r) => r.id).filter((id) => !en.rules[id]), []);
  assert.deepEqual(rules.procedures.steps.map((s) => s.id).filter((id) => !en.steps[id]), []);
});

// ---- 17. 입력 전체 조합 ----
test('전체 입력 조합: 깨진 값 없음, 특별재난지역 항목 안 샘, 할 일 참조 유효', () => {
  const known = new Set([...rules.all.map((r) => r.id), ...rules.procedures.steps.map((s) => s.id)]);
  const zoneOnly = rules.all.filter((r) => r.conditions.special_zone === true).map((r) => r.id);
  const housings = [null, 'own', 'rent', 'shop', 'farm'];
  const damages = [[], ['flood'], ['minor'], ['half'], ['full'], ['goods'], ['injury'], ['death'], ['heat'], ['cold'], ['flood', 'injury'], ['full', 'death']];
  const hazards = ['rain', 'typhoon', 'heat', 'cold', 'quake', 'landslide', 'snow', 'wind', 'fire', 'any'];
  for (const lang of ['ko', 'en']) for (const housing of housings) for (const damage of damages) for (const hazard of hazards) for (const special_zone of [true, false]) for (const event_end of [null, '2026-08-15']) for (const stay of [null, 'shelter', 'moved']) {
    const input = { housing, damage, household: ['basic'], special_zone, hazard, stay, event_end, today: '2026-08-21' };
    const at = JSON.stringify(input);
    const r = evaluate(rules, input, lang);
    assert.ok(Number.isFinite(r.total_cash_krw) && r.total_cash_krw >= 0, `합계 ${at}`);
    assert.equal(r.todo.length, 3, `할 일 수 ${at}`);
    assert.ok(!/undefined|null|NaN/.test(r.todo.map((x) => x.text).join(' ') + r.total_cash_text), `문장 깨짐 ${at}`);
    for (const x of r.todo) assert.ok(x.ref === null || known.has(x.ref), `없는 참조 ${x.ref} ${at}`);
    if (!special_zone) assert.ok(!r.matched_ids.some((id) => zoneOnly.includes(id)), `특별재난지역 항목 샘 ${at}`);
  }
});

// ---- 18. 지내는 곳·재난 종류별 안내(guide) ----
test('안내 항목은 금액이 없고 합계에 들어가지 않음', () => {
  const g = rules.all.filter((r) => r.group === 'guide');
  assert.ok(g.length > 0);
  for (const r of g) { assert.equal(r.amount_krw, null, r.id); assert.equal(r.channel, 'info', r.id); assert.ok(r.conditions.stay || r.conditions.hazard || r.conditions.damage, `${r.id}: 조건 없음`); }
  const base = { housing: 'own', damage: ['full'], hazard: 'rain', today: '2026-08-21' };
  assert.equal(evaluate(rules, { ...base, stay: 'shelter' }).total_cash_krw, evaluate(rules, base).total_cash_krw);
});

test('지내는 곳을 고르지 않으면 지내는 곳 안내가 안 뜸, 고르면 그 곳의 안내만', () => {
  const base = { housing: 'own', damage: ['full'], hazard: 'rain', today: '2026-08-21' };
  const stayOnly = (r) => ids(r.guide).filter((id) => id.startsWith('guide.stay.'));
  assert.deepEqual(stayOnly(evaluate(rules, base)), []);
  const sh = stayOnly(evaluate(rules, { ...base, stay: 'shelter' }));
  assert.ok(sh.includes('guide.stay.relief_period') && sh.includes('guide.stay.shelter_kinds') && sh.includes('guide.stay.priority'));
  assert.ok(!sh.includes('guide.stay.bills_moved') && !sh.includes('guide.stay.goods_home'));
  const mv = stayOnly(evaluate(rules, { ...base, damage: ['half'], stay: 'moved' }));   // 이축·개축 안내는 소파·반파·침수에만(별표 1 세부기준 (2))
  assert.ok(mv.includes('guide.stay.bills_moved') && mv.includes('guide.stay.agency') && mv.includes('guide.stay.rebuild_elsewhere'));
  assert.ok(!mv.includes('guide.stay.shelter_kinds'));
  assert.ok(stayOnly(evaluate(rules, { ...base, damage: ['flood'], stay: 'home' })).includes('guide.stay.goods_home'));
});

test('산불·화재(사회재난): 자연재난 금액·신고 안내가 나가지 않고 경계 안내만 뜸', () => {
  for (const lang of ['ko', 'en']) for (const stay of [null, 'shelter', 'moved']) {
    const r = evaluate(rules, { housing: 'own', damage: ['full'], household: ['basic', 'senior'], special_zone: true, hazard: 'fire', stay, event_end: '2026-08-15', today: '2026-08-21' }, lang);
    assert.ok(r.matched_ids.every((id) => id.startsWith('guide.')), r.matched_ids.join());
    assert.ok(ids(r.guide).includes('guide.fire.scope') && !ids(r.guide).includes('guide.gen.advance') && !ids(r.guide).includes('guide.stay.priority'));
    assert.equal(ids(r.guide).includes('guide.stay.relief_period'), stay === 'shelter');   // 재해구호법의 구호는 사회재난에도 적용
    assert.equal(r.total_cash_krw, 0);
    assert.equal(r.deadlines.length, 0);
    assert.ok(!/자연재난 피해신고서|natural-disaster damage report/.test(r.todo.map((x) => x.text).join(' ')));
  }
});

test('대설·강풍: 침수 항목은 빠지고 파손·농가 항목은 뜸', () => {
  for (const hazard of ['snow', 'wind']) {
    const farm = evaluate(rules, { housing: 'farm', damage: ['full'], hazard, today: '2026-08-21' });
    assert.ok(ids(farm.cash).includes('cash.farm_recovery') && ids(farm.relief_fund).includes('relief_fund.business'), hazard);
    assert.ok(ids(farm.guide).includes('guide.hz.farm_riverside'), hazard);
    const home = evaluate(rules, { housing: 'own', damage: ['half', 'flood'], hazard, today: '2026-08-21' });
    assert.ok(ids(home.cash).includes('cash.house_half') && !ids(home.cash).includes('cash.house_flood'), hazard);
    assert.ok(!home.matched_ids.some((id) => id.startsWith('heat_cold.')), hazard);
  }
});

test('지진: 소파 안내와 위험도 평가 안내가 뜨고 침수 안내는 안 뜸', () => {
  const r = evaluate(rules, { housing: 'rent', damage: ['minor'], hazard: 'quake', today: '2026-08-21' });
  assert.ok(ids(r.guide).includes('guide.hz.quake_minor') && ids(r.guide).includes('guide.hz.quake_safety'));
  assert.ok(!ids(r.guide).includes('guide.hz.flood_resident') && !ids(r.guide).includes('guide.gen.grades'));
});

test('소파 지원금은 지진·자가에만, 옮겨 지내는 사람 안내는 지내는 곳과 주거 형태를 따름', () => {
  const q = (o) => evaluate(rules, { today: '2026-08-21', ...o });
  const all = (r) => ids([...r.cash, ...r.guide]);
  assert.ok(all(q({ housing: 'own', damage: ['minor'], hazard: 'quake' })).includes('cash.house_minor'));
  assert.ok(!all(q({ housing: 'rent', damage: ['minor'], hazard: 'quake' })).includes('cash.house_minor'));
  assert.ok(!all(q({ housing: 'own', damage: ['flood'], hazard: 'rain' })).includes('cash.house_minor'));
  const rentMoved = all(q({ housing: 'rent', damage: ['full'], hazard: 'rain', stay: 'moved' }));
  assert.ok(rentMoved.includes('guide.stay.tenant_free') && rentMoved.includes('guide.stay.fund_moved') && !rentMoved.includes('guide.stay.buy_ok'));
  const ownTemp = all(q({ housing: 'own', damage: ['full'], hazard: 'rain', stay: 'temp' }));
  assert.ok(ownTemp.includes('guide.stay.temp_house') && ownTemp.includes('guide.stay.buy_ok') && ownTemp.includes('guide.hz.flood_after'));
  assert.ok(!all(q({ housing: 'own', damage: ['full'], hazard: 'rain' })).includes('guide.stay.temp_house'));
  const snow = all(q({ housing: 'farm', damage: ['full'], hazard: 'snow' }));
  assert.ok(snow.includes('guide.hz.snow_after') && !snow.includes('guide.hz.flood_after') && !snow.includes('guide.hz.wind_after'));
  // 재난 직후 안내는 끝난 날에서 30일이 지나면 빠진다
  assert.ok(all(q({ housing: 'own', damage: ['full'], hazard: 'rain', event_end: '2026-08-15' })).includes('guide.hz.flood_after'));
  assert.ok(!all(q({ housing: 'own', damage: ['full'], hazard: 'rain', event_end: '2026-04-01' })).includes('guide.hz.flood_after'));
});

test('마감: 윤년 2월·연말', () => {
  assert.equal(addDays('2028-02-25', 10), '2028-03-06');
  assert.equal(addDays('2027-02-25', 10), '2027-03-07');
  assert.equal(diffDays('2026-12-31', '2027-01-01'), 1);
});

// ---- run ----
let pass = 0, fail = 0;
for (const t of tests) {
  try { await t.fn(); pass++; console.log(`  ok   ${t.name}`); }
  catch (e) { fail++; console.log(`  FAIL ${t.name}\n       ${e.message}`); }
}
console.log('\nfiles:', stats.files);
console.log('confidence:', stats.confidence, 'rules total:', rules.all.length);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
