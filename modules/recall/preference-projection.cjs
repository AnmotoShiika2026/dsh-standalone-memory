'use strict';

// Only the existing whole-message grammar can introduce a value. A negative
// or uncertain statement can veto a value but never supply an alternative.
const {frame} = require('./scoped-preference.cjs');
const conditional = /只在|仅限|限定|限于|除非|如果|假如|要是|才会|偶尔|临时|暂时|这次|今天|这周|明天|下周|下个?月|明年|周末|工作日|出差时|有时|有时候|的时候|一旦|将来|打算|计划|准备/u;
const reported = /[“”「」『』"？?]|转述|台词|说过|说的是|开玩笑|逗你|才怪|举例|示例|譬如|并非不|不是不|[吗呢吧]$/u;
const past = /^(?:过去|以前|之前|曾经|昨天|去年|上周|原来|原先)/u;
const modifiers = /^(?:现在|已经|早就|从此|如今|早已|目前|真的|确实|实在|的确|完全|再也|并|我(?!的))+/u;
const negativeVerb = /^(?:不(?:再|太)?(?:喜欢|偏爱|偏好|中意|爱吃|爱喝|爱用|爱|吃|喝|用|选)|不再是|不再首选|讨厌|戒掉|戒了|放弃)(?:了)?(.*)$/u;

function rejection(object, row) {
  const value = object?.replace(/了$/u, '');
  if (!value || !/^[\p{Script=Han}]{1,12}$/u.test(value) ||
      /^(?:以前|原来|之前|过去|这|那|它|老样子)|(?:那种|这种|以前的|原来的)$/u.test(value)) return {state: 'unknown', row};
  return {state: 'denied', value, row};
}
const reversed = /^([\p{Script=Han}]{1,12}?)(?:我)?(?:已经|现在|早就)?(?:吃腻|喝腻|用腻|戒掉|不喜欢|不再喜欢|不爱|不吃|不喝|不用)了?$/u;
const uncertain = /^(?:喜好|偏好|首选)?(?:现在|已经)?(?:还没想好|没想好|没决定|不确定|不清楚|没有偏好|没有固定|没有首选|还没定|换成|改为|改成)/u;

function evidence(topic, row) {
  const raw = row.text;
  if (!raw.includes(topic)) return null;
  const fact = frame(raw);
  if (fact && fact.topic !== topic) return null;
  if (fact) {
    if (conditional.test(fact.value) || reported.test(fact.value) || /昨天|去年|曾经|上周|也许|可能/u.test(fact.value)) return null;
    return {state: fact.change ? 'replaced' : 'affirmed', value: fact.value, row};
  }
  const text = raw.trim().replace(/[。！!]$/u, '');
  if (text.length > 160 || reported.test(text) || /原话|引用|引述|复述|转告|说反了/u.test(text)) return null;
  const clauses = text.split(/[，,；;]/u).map(part => part.trim());
  // A later qualification may restrict the whole statement or correct its speaker.
  if (clauses.slice(1).some(part => /^(?:但(?:是)?|不过|可是)?(?:这(?:个|里)?|那)?(?:只|仅)(?:针对|适用于|限于)/u.test(part) ||
      /^(?:指的是|说的是|主语是|这里的我指)/u.test(part) && clauses.some(c => /^(?:并非|不是)我(?:本人|自己)?$/u.test(c)))) return null;
  // An inclusive qualifier extends a default; an exception or restriction
  // narrows it. A conditional assertion is not a new standing preference.
  if (clauses.some(part => conditional.test(part.replace(topic, '')) &&
      !/^[\p{Script=Han}]{1,12}(?:也|都)不例外$/u.test(part))) return null;
  const [head, second] = clauses;
  const prefix = ['我的' + topic, '我' + topic, topic + '我', topic + '那份'].find(p => head.startsWith(p));
  let body;
  if (prefix) body = head.slice(prefix.length);
  else if (head === topic && second?.startsWith('我')) body = '';
  else if (head.startsWith('我')) {
    // Reversed noun phrase: both the denied property and the topic must
    // belong to this predicate, not to an unrelated clause or speaker.
    const predicate = head.slice(1).replace(modifiers, '');
    const object = predicate.match(negativeVerb)?.[1]?.replace(/了$/u, '');
    if (object?.startsWith(topic + '的')) return rejection(object.slice(topic.length + 1), row);
    if (object?.endsWith(topic)) {
      const modifier = object.slice(0, -topic.length);
      const material = modifier.match(/^([\p{Script=Han}]{1,12}?)(?:做|制成|制作|做成|织成)?的$/u);
      if (material || !modifier) return rejection(material?.[1], row);
    }
    if (clauses.length !== 2 || !second.startsWith(topic) || !/^(?:换成|改成|改为)/u.test(second.slice(topic.length))) return null;
    body = predicate;
  } else return null;

  body = body.replace(/^我/u, '');
  // A past clause can establish the topic for an explicit present contrast,
  // but does not itself change the current value or transfer another subject.
  if (!body || past.test(body)) {
    if (!second) return null;
    const next = second.replace(/^(?:但是|但|不过|可是|而)/u, '');
    if (body && !/^(?:我)?(?:现在|如今|目前|已经|早已|从此)/u.test(next)) return null;
    body = next.replace(/^我/u, '');
  }
  if (past.test(body) || /^(?:他|她|你|朋友|同事|家人|别人|妈妈|爸爸)/u.test(body)) return null;
  if (uncertain.test(body)) return {state: 'unknown', row};
  const predicate = body.replace(modifiers, '').replace(/^把/u, '');
  const direct = negativeVerb.exec(predicate);
  if (direct) return rejection(direct[1].replace(/^的是/u, '').replace(/^[吃喝用](?=.)/u, ''), row);
  const inverse = reversed.exec(predicate);
  if (inverse) return rejection(inverse[1], row);
  return null;
}

function apply(current, event) {
  if (event.state === 'unknown') return {state: 'unknown'};
  if (event.state === 'replaced') return event;
  if (current.state === 'conflict') return current;
  if (event.state === 'denied') {
    if (current.value && current.value !== event.value) return current;
    return {state: 'denied'};
  }
  if (current.value && current.value !== event.value) return {state: 'conflict'};
  return event;
}

// Input is a complete, already permitted set of native owner events. No
// database, wall clock, mutation of input, or retention between queries.
function project(topic, rows, now) {
  if (typeof topic !== 'string' || !/^[\p{Script=Han}]{2,16}$/u.test(topic) ||
      !Array.isArray(rows) || !Number.isSafeInteger(now) || now < 0) return {state: 'unknown'};
  const seen = new Map(), events = [];
  for (const row of rows) {
    if (!row || typeof row.text !== 'string' || typeof row.sid !== 'string' || !row.sid.trim() ||
        !Number.isSafeInteger(row.seq) || row.seq < 0 || !Number.isSafeInteger(row.time) || row.time < 0) return {state: 'unknown'};
    if (row.time > now) continue;
    const key = JSON.stringify([row.sid, row.seq]);
    const prior = seen.get(key);
    if (prior) {
      if (prior.text !== row.text || prior.time !== row.time) return {state: 'conflict'};
      continue;
    }
    seen.set(key, row);
    const event = evidence(topic, row);
    if (event) events.push(event);
  }
  events.sort((a, b) => a.row.time - b.row.time || a.row.seq - b.row.seq);
  let current = {state: 'unknown'};
  for (let i = 0; i < events.length;) {
    const {time, sid} = events[i].row;
    let end = i + 1;
    while (end < events.length && events[end].row.time === time) end++;
    // Sequence numbers order one native stream only. Never break ties
    // between different sessions by input order, session name or row ID.
    if (events.slice(i, end).some(e => e.row.sid !== sid)) current = {state: 'conflict'};
    else for (let j = i; j < end; j++) current = apply(current, events[j]);
    i = end;
  }
  return current;
}

exports.project = project;
