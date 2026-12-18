// node worker/test_kakao.mjs — 챗봇이 오래된 특보·재난문자를 지금 일처럼 답하지 않는지 확인(네트워크 없이)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reply } from './src/kakao.js';

const sgg = JSON.parse(readFileSync(new URL('../data/admin/sgg_index.json', import.meta.url), 'utf8'));
const ago = h => new Date(Date.now() - h * 36e5).toISOString();
const ask = async (utter, A) => (await reply(utter, {}, { env: {}, uid: null, alerts: async () => A, sgg: async () => sgg })).template.outputs[0].simpleText.text;
const msg = (h, region = '서울특별시 관악구 ') => ({ id: h, region, time: ago(h), text: '시험 문자', type: '호우' });

// 재난문자: 수집이 살아 있으면 '없어요', 멈췄으면 '알 수 없어요', 있으면 목록
assert.match(await ask('관악구 재난문자', { messages: { updated: ago(1), items: [] } }), /문자가 없어요/);
assert.match(await ask('관악구 재난문자', { messages: { updated: ago(26), items: [] } }), /알 수 없어요/);
assert.match(await ask('관악구 재난문자', { messages: { items: [] } }), /알 수 없어요/);
const t = await ask('관악구 재난문자', { messages: { updated: ago(1), items: [msg(1), msg(30), msg(2, '서울특별시 강서구 ')] } });
assert.match(t, /1건/); assert.doesNotMatch(t, /없어요|알 수 없어요/);
// 대구 서구에 서울 강서구 문자가 섞이지 않는다
assert.match(await ask('대구 서구 재난문자', { messages: { updated: ago(1), items: [msg(1, '서울특별시 강서구 ')] } }), /문자가 없어요/);
// 특보: 받은 지 오래되면 '없음'이라고 하지 않는다
const W = (h, items = []) => ({ updated: ago(0.1), warnings: { status: 'ok', updated: ago(h), items } });
assert.match(await ask('관악구 특보', W(1)), /특보 없음/);
assert.match(await ask('관악구 특보', W(26, [{ type: '대설', level: '주의보', area_codes: ['11620'], since: ago(27) }])), /정보 없음/);
assert.match(await ask('관악구 특보', W(1, [{ type: '호우', level: '경보', area_codes: ['11620'], since: ago(2) }])), /호우경보/);
console.log('kakao ok');
