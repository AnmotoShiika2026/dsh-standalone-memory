// Synthetic headless-only controlled backend. Never dispatch to a real adapter.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

export const name = 'stm-manual-everyday-headless-model';
export const inject = ['sessions', 'llm'];
const source = '我的雾灯盒放在杉木柜第二层。';
const question = '我的雾灯盒放在哪儿？';
const answer = '你之前说，雾灯盒放在杉木柜第二层。';
const auditPrompt = '这是隔离验收的日志检查轮。';
const tool = 'stm_recall_context';
const section = 'standalone-memory:context-hint';
const callId = 'stm_fixture_context_call_1';

function* text(text) {
  yield {type: 'block-start', index: 0, blockType: 'text'};
  yield {type: 'text-delta', index: 0, text};
  yield {type: 'block-end', index: 0, block: {type: 'text', text}};
  yield {type: 'finish', reason: {kind: 'stop'}};
}

export function apply(ctx) {
  const root = fs.realpathSync.native(process.env.STM_FIXTURE_ROOT);
  const phase = process.env.STM_FIXTURE_PHASE;
  assert.match(path.basename(root), /^stm-everyday-headless-/);
  assert.equal(path.resolve(process.env.DSH_HOME), path.join(root, 'home'));
  assert.ok(['seed', 'recall', 'audit'].includes(phase));
  let steps = 0;
  ctx.on('llm/stream', async function* (request) {
    assert.ok(request.sessionId, 'only the one native session may call the model');
    const session = ctx.sessions.get(request.sessionId);
    assert.equal(fs.realpathSync.native(session.header.cwd), path.join(root, 'project'));
    const messages = request.messages;
    const genuine = messages.filter(m => m.role === 'user' && m.source?.kind === 'user');
    assert.equal(genuine.at(-1)?.content[0]?.text, {seed: source, recall: question, audit: auditPrompt}[phase]);
    if (phase === 'audit') {
      // This invocation reopened the durable session after the recall runner exited.
      // Read the real native events, not only the subsequently projected request.
      const runtimeEvents = [], toolResults = [];
      for (let seq = 0; seq < session.seq; seq++) {
        const e = session.eventAt(seq);
        if (e?.type === 'user/message' && e.data?.source?.kind === 'runtime-context') runtimeEvents.push(e);
        if (e?.type === 'tool/result' && e.data?.message?.toolCallId === callId) toolResults.push(e);
      }
      assert.doesNotMatch(JSON.stringify(runtimeEvents), /雾灯盒|杉木柜第二层/);
      assert.equal(runtimeEvents.flatMap(e => e.data.source.sections).filter(s => s.name === section).length, 1);
      assert.equal(toolResults.length, 1);
      const data = JSON.parse(toolResults[0].data.message.content[0].text);
      assert.equal(data.candidates[0].excerpt, source);
      fs.writeFileSync(path.join(root, 'durable-checks.json'), JSON.stringify({runtimeEvents: runtimeEvents.length, loggedToolResults: toolResults.length}));
      yield* text('已完成隔离检查。');
      return;
    }
    const runtime = messages.filter(m => m.source?.kind === 'runtime-context');
    assert.doesNotMatch(JSON.stringify(runtime), /雾灯盒|杉木柜第二层/);
    const sections = runtime.flatMap(m => m.source.sections);
    const hints = sections.filter(s => s.name === section);
    steps++;
    if (phase === 'seed') {
      assert.equal(steps, 1);
      assert.equal(hints.length, 0);
      yield* text('知道了。');
      return;
    }
    assert.equal(hints.length, 1, 'one automatic runtime hint must survive in the native request');
    assert.match(hints[0].text, /先在工具通道调用 stm_recall_context \{\}/);
    assert.match(hints[0].text, /不要在回答中复述调用/);
    if (steps === 1) {
      const declaration = request.tools?.find(t => t.name === tool);
      assert.ok(declaration, 'recall tool is advertised by the real host');
      assert.ok(!messages.some(m => m.role === 'tool' && m.toolCallId === callId));
      yield {type: 'block-start', index: 0, blockType: 'tool-call'};
      yield {type: 'tool-call-delta', index: 0, id: callId, name: tool, argumentsDelta: '{}'};
      yield {type: 'block-end', index: 0, block: {type: 'tool-call', id: callId, name: tool, arguments: '{}'}};
      yield {type: 'finish', reason: {kind: 'tool-calls'}};
      return;
    }
    assert.equal(steps, 2);
    const result = messages.find(m => m.role === 'tool' && m.toolCallId === callId);
    assert.ok(result && !result.isError, 'next native request receives the real tool result');
    const data = JSON.parse(result.content[0].text);
    assert.equal(data.status, 'ok', JSON.stringify(data));
    assert.equal(data.candidates.length, 1);
    const row = data.candidates[0];
    assert.equal(row.excerpt, source);
    assert.equal(row.role, 'user');
    assert.equal(row.source.sessionId, session.id);
    const event = session.eventAt(row.source.seq);
    assert.equal(event?.type, 'user/message');
    assert.equal(event.data.content[0].text, source);
    const resultEvents = session.surface.nodes.map(seq => session.eventAt(seq)).filter(e => e?.type === 'tool/result');
    assert.equal(resultEvents.filter(e => e.data.message.toolCallId === callId).length, 1);
    fs.writeFileSync(path.join(root, 'checks.json'), JSON.stringify({steps, runtimeSections: runtime.length, staticHints: hints.length, verifiedSourceSeq: row.source.seq, loggedToolResults: 1}));
    yield* text(answer);
  }, true);
}
