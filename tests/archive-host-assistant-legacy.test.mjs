import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {registerArchive} from '../modules/archive/archive-host.mjs';

const cwd = fs.realpathSync.native(process.cwd());
const reply = 'Synthetic visible reply. 第二段。';
function capture(mutate = () => {}) {
  const callbacks = new Map();
  const events = [];
  const writes = [];
  const id = 'synthetic-assistant-final';
  const s = {
    id, header: {id, cwd}, inheritedEventCount: 0,
    get seq() { return events.length; },
    isOwnSeq: seq => events[seq] !== undefined,
    eventAt: seq => events[seq],
  };
  const ctx = {
    get: key => key === 'profileContext' ? {name: 'synthetic-profile'} : undefined,
    sessions: new Map([[id, s]]),
    on: (name, fn) => callbacks.set(name, fn),
    logger: {warn() {}},
    tools: {register() {}},
  };
  const db = {
    archiveStatus: () => ({enabled: true, since: 0, epoch: 7}),
    archiveTurn: row => { writes.push(row); return 1; },
    archiveVeto() {},
  };
  registerArchive(ctx, (_s, _write, fn) => fn(db), {lookup: false});
  function append(type, data, extra = {}) {
    const event = {seq: events.length, time: 100 + events.length, type, data, ...extra};
    events.push(event);
    callbacks.get('session/event')(s, event);
  }
  const turned = {turn: 1, step: 0};
  const user = {role: 'user', id: 'synthetic-u', source: {kind: 'user'}, content: [{type: 'text', text: '今天的测试问题。'}]};
  const finish = {type: 'finish', reason: {kind: 'stop'}};
  const data = {
    ...turned,
    message: {
      role: 'assistant', id: 'synthetic-a', source: {kind: 'model', provider: 'synthetic-provider', model: 'synthetic-model'},
      content: [{type: 'reasoning', text: 'Not a quotation.'}, {type: 'text', text: reply}],
    },
    stream: [
      {type: 'reasoning-chunks', time0: 0, index: 0, dt: [0], texts: ['Not a quotation.']},
      {type: 'text-chunks', time0: 1, index: 1, dt: [0, 1], texts: ['Synthetic visible reply. ', '第二段。']},
      {time: 3, type: 'chunk', chunk: finish},
    ],
  };
  const envelope = {surfaceOp: 'append'};
  const stepEnd = {...turned};
  const turnEnd = {turn: turned.turn, reason: {kind: 'completed'}};
  mutate({data, finish, envelope, stepEnd, turnEnd, user});
  callbacks.get('agent/inbox/claimed')({agent: {id}, message: user, turn: turned.turn});
  append('turn/start', {turn: turned.turn});
  append('user/message', user, {surfaceOp: 'append'});
  append('assistant/message', data, envelope);
  append('step/end', stepEnd);
  append('turn/end', turnEnd);
  return writes.filter(row => 'assistant' in row).map(row => row.assistant);
}

test('native DSH structured stop admits exact visible text, not reasoning', () => {
  assert.deepEqual(capture(), [{seq: 2, ts: 102, text: reply}]);
});

test('native DSH stop string remains supported', () => {
  assert.deepEqual(capture(({finish}) => { finish.reason = 'stop'; }), [{seq: 2, ts: 102, text: reply}]);
});

test('structured stop does not admit lookalikes, unsafe content, or unbound events', async t => {
  const rejected = {
    'string under different key': ({finish}) => { finish.reason = {reason: 'stop'}; },
    'another finish kind': ({finish}) => { finish.reason = {kind: 'max-tokens'}; },
    'unknown reason fields': ({finish}) => { finish.reason = {kind: 'stop', extra: true}; },
    'inherited kind': ({finish}) => { finish.reason = Object.create({kind: 'stop'}); },
    'accessor kind': ({finish}) => { finish.reason = Object.defineProperty({}, 'kind', {enumerable: true, get: () => 'stop'}); },
    'non-terminal finish': ({data}) => { data.stream.push({time: 4, type: 'chunk', chunk: {type: 'text-delta', index: 1, text: 'late'}}); },
    'interrupted message': ({data}) => { data.interrupted = true; },
    'non-model source': ({data}) => { data.message.source.kind = 'user'; },
    'tool call': ({data}) => { data.message.content.push({type: 'tool-call', id: 'synthetic-tool', name: 'synthetic', arguments: {}}); },
    'assistant privacy directive': ({data}) => { data.message.content[1].text = '不要把这条记录归档'; },
    'user privacy directive': ({user}) => { user.content[0].text = '不要把这条记录归档'; },
    'copy rather than original append': ({envelope}) => { envelope.sourceEventSeqs = [1]; },
    'wrong step': ({stepEnd}) => { stepEnd.step = 2; },
    'wrong turn': ({turnEnd}) => { turnEnd.turn = 2; },
    'incomplete turn': ({turnEnd}) => { turnEnd.reason.kind = 'aborted'; },
  };
  for (const [name, mutate] of Object.entries(rejected)) {
    await t.test(name, () => assert.deepEqual(capture(mutate), []));
  }
});
