import test from 'node:test';
import assert from 'node:assert/strict';
import {project} from '../modules/recall/preference-projection.cjs';
import {frame} from '../modules/recall/scoped-preference.cjs';

const row = (text, seq, time = seq, sid = 's') => Object.freeze({text, sid, seq, time});
const a = row('我的早餐一直喜欢青粥。', 1);
const b = row('我的早餐现在改为喜欢豆浆。', 3);
const denied = row('我的早餐已经不喜欢青粥了。', 2);
const competing = row('我的早餐通常喜欢豆浆。', 2);
const read = (...rows) => project('早餐', Object.freeze(rows), 10);
function positive(result, expected, state = 'affirmed') {
  assert.deepEqual(result, {state, value: frame(expected.text).value, row: expected});
  assert.equal(result.row, expected);
}

test('H8: a full scoped correction supplies its own original evidence', () => {
  positive(read(a), a);
  positive(read(b, a), b, 'replaced');
  for (const text of ['我的早餐以前喜欢青粥，现在更喜欢豆浆。', '早餐我之前喜欢青粥，现在喜欢豆浆。']) {
    const next = row(text, 2);
    positive(read(a, next), next, 'replaced');
  }
});

for (const text of [denied.text, '我不再喜欢青粥了，早餐换成豆浆了。', '我的早餐已经戒掉青粥了。',
  '早餐我现在不再偏爱青粥。', '我的早餐不再是青粥了。', '我早餐不喜欢青粥了。', '我的早餐，青粥已经吃腻了。']) {
  test('denial vetoes old value without promoting another: ' + text, () => {
    assert.deepEqual(read(row(text, 2), a), {state: 'denied'});
  });
}

test('non-food topic, precise value and later explicit change', () => {
  const prior = row('我的观星手套一直偏好绒布。', 1);
  const later = row('我的观星手套已经不喜欢绒布了。', 2);
  assert.deepEqual(project('观星手套', [later, prior], 3), {state: 'denied'});
  positive(read(a, row('我的早餐不喜欢青粥饼了。', 2)), a);
  positive(read(a, denied, b), b, 'replaced');
  positive(read(a, b, row(denied.text, 4)), b, 'replaced');
});

for (const text of ['朋友说：“我的早餐不喜欢青粥了。”', '我的同事早餐已经不喜欢青粥了。',
  '我的早餐以前不喜欢青粥。', '如果我的早餐不喜欢青粥了怎么办？', '我的早餐今天不喜欢青粥。',
  '我的早餐不喜欢青粥了，开玩笑的。', '我周末早餐不喜欢青粥。', '我的晚餐已经不喜欢青粥了。',
  '我的早餐不喜欢青粥吗？', '我的早餐不是不喜欢青粥。', '我的早餐现在喜欢什么？']) {
  test('do not overwrite the standing owner preference: ' + text, () => positive(read(a, row(text, 2)), a));
}

test('unknown is not an implied preference', () => {
  for (const text of ['早餐换成豆浆了。', '我可能喜欢豆浆。', '同事的早餐一直喜欢青粥。',
    '我的早餐现在改为喜欢豆浆，才怪。', '我的早餐一直喜欢青粥仅限周日。']) {
    assert.deepEqual(read(row(text, 1)), {state: 'unknown'});
  }
  assert.deepEqual(read(a, row('我的早餐喜好现在还没想好。', 2)), {state: 'unknown'});
});

test('two incompatible standing assertions conflict until explicitly resolved', () => {
  assert.deepEqual(read(competing, a), {state: 'conflict'});
  positive(read(competing, b, a), b, 'replaced');
  positive(read(a, a), a);
});

test('same instant: sequence orders one session, never different sessions', () => {
  const same = row(denied.text, 2, 1);
  assert.deepEqual(read(same, a), {state: 'denied'});
  for (const other of [row(b.text, 9, 1, 'other'), row(denied.text, 0, 1, 'other')]) {
    assert.deepEqual(read(a, other), {state: 'conflict'});
    assert.deepEqual(read(other, a), {state: 'conflict'});
  }
  positive(read(a, row(b.text, 2, 11)), a);
  const now = row(b.text, 2, 10);
  positive(read(now, a), now, 'replaced');
});

test('invalid provenance or contradictory event identity never selects an old value', () => {
  for (const broken of [null, {...denied, sid: ''}, {...denied, time: NaN}, {...denied, seq: -1}, {...denied, text: null}]) {
    assert.deepEqual(read(a, broken), {state: 'unknown'});
  }
  assert.deepEqual(read(a, row(denied.text, 1)), {state: 'conflict'});
  assert.deepEqual(project('早餐', [a], NaN), {state: 'unknown'});
});

test('reordered clauses and stopping a prior choice still veto the value', () => {
  for (const text of ['我的早餐现在已经把青粥戒掉了。', '我已经戒掉早餐的青粥了。',
    '早餐那份青粥我已经不喜欢了。', '我的早餐不再喜欢吃青粥了。', '早餐我已经不喝青粥了。']) {
    assert.deepEqual(read(a, row(text, 2)), {state: 'denied'}, text);
  }
});

test('do not confuse a related topic or another subject with a correction', () => {
  for (const text of ['我的早餐搭配现在改成喜欢豆浆。', '我的早餐同事改成豆浆了。',
    '我的早餐之前喜欢青粥，现在不喜欢青粥了。只是举例。', '我的早餐下个月改成豆浆。']) {
    positive(read(a, row(text, 2)), a);
  }
});

test('future evidence and a denial in a different session never rely on local sequence order', () => {
  assert.deepEqual(read(row(denied.text, 0, 9, 'new'), a), {state: 'denied'});
  positive(read(row(denied.text, 0, 11, 'new'), a), a);
});

for (const [topic, value, texts] of [
  ['观星手套', '绒布', ['我现在不再喜欢绒布做的观星手套了。', '我的观星手套现在真的不喜欢绒布了。',
    '我的观星手套我不再喜欢绒布了。', '我的观星手套现在不喜欢绒布了，周末也不例外。']],
  ['晨间饮品', '红茶', ['我的晨间饮品以前喜欢红茶，现在已经不喜欢红茶了。',
    '我的晨间饮品原来首选红茶，但我如今真的不再偏好红茶。']],
  ['桌布', '亚麻', ['我已经不喜欢亚麻制成的桌布了。', '我的桌布，我现在确实不再偏爱亚麻。']],
]) {
  const prior = row('我的' + topic + '一直喜欢' + value + '。', 1);
  for (const text of texts) test('scoped denial: ' + text, () => {
    assert.deepEqual(project(topic, [row(text, 2), prior], 10), {state: 'denied'});
  });
}

test('owner rejection without a resolved object cannot keep the old preference', () => {
  for (const text of ['我的早餐我已经不喜欢了。', '我的早餐如今并不喜欢原来那种了。',
    '我的早餐以前偏爱青粥，现在已经不喜欢了。']) {
    assert.deepEqual(read(a, row(text, 2)), {state: 'unknown'}, text);
  }
});

for (const text of ['我的早餐以前喜欢青粥，现在同事不喜欢青粥了。', '我的早餐以前喜欢青粥，现在周末不喜欢青粥。',
  '我的早餐我以前不喜欢青粥。', '我的早餐如果吃得太晚，我就不喜欢青粥了。',
  '我的早餐现在不喜欢青粥了，仅限周末。', '我的早餐以前喜欢青粥，现在不喜欢的是豆浆。',
  '我的早餐我现在真的不喜欢豆浆。', '我的早餐以前喜欢青粥，现在不喜欢青粥了是她的原话。',
  '我的早餐以前喜欢青粥，现在不喜欢青粥了，才怪！']) {
  test('retain standing evidence: ' + text, () => positive(read(a, row(text, 2)), a));
}

test('withdrawal is recomputation, not a second persistent copy', () => {
  assert.deepEqual(read(a, denied), {state: 'denied'});
  positive(read(a), a);
  assert.deepEqual(read(), {state: 'unknown'});
});

for(const [topic,value] of [['桌布','亚麻'],['书签材质','黄铜']]){
  const prior=row(`我的${topic}一直喜欢${value}。`,1);
  for(const [subject,tail,expected] of [
    ['我','不再中意','denied'],['小满','不再中意','affirmed'],
    ['我','仅限周末不再中意','affirmed'],['我','不是不中意','affirmed'],
    ['我','不再偏爱','denied'],
  ])test(`E2a ${topic} ${subject} ${tail}`,()=>{
    const next=row(`我的${topic}，${subject}现在${tail}${value}了。`,2);
    const actual=project(topic,[next,prior],10);
    if(expected==='denied')assert.deepEqual(actual,{state:'denied'});
    else {positive(actual,prior);assert.deepEqual(project(topic,[next],10),{state:'unknown'});}
  });
  for(const [suffix,expected] of [
    ['', 'denied'],['，周末也不例外','denied'],
    ['，指的是小满，不是我','affirmed'],['，但这只针对户外用餐','affirmed'],
  ])test(`E2a suffix ${topic} ${suffix||'plain'}`,()=>{
    const next=row(`我的${topic}，现在不再中意${value}了${suffix}。`,2);
    const actual=project(topic,[prior,next],10);
    if(expected==='denied')assert.deepEqual(actual,{state:'denied'});
    else {positive(actual,prior);assert.deepEqual(project(topic,[next],10),{state:'unknown'});}
  });
}
