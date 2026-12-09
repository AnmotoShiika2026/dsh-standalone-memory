// Synthetic Windows headless backend and offline guard. Never dispatch to a real adapter.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import dgram from 'node:dgram';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const name = 'stm-manual-private-headless-model';
export const inject = ['agents', 'sessions', 'llm'];

const root = fs.realpathSync.native(process.env.STM_FIXTURE_ROOT);
const profile = path.join(root, 'home', 'profiles', 'headless');
const project = path.join(root, 'project');
const vault = path.join(profile, 'private-memory-v1');
const phase = process.env.STM_FIXTURE_PHASE;
const fixture = JSON.parse(fs.readFileSync(path.join(root, 'fixture.json'), 'utf8'));
const section = 'standalone-memory:private-consent';
const tool = 'stm_private_status';
const callId = `stm_fixture_private_${phase}`;
const failNetwork = () => { throw new Error('Private acceptance fixture forbids network access'); };

assert.match(path.basename(root), /^stm-private-headless-/);
assert.equal(path.resolve(process.env.DSH_HOME), path.join(root, 'home'));
assert.equal(process.platform, 'win32');
assert.ok(['flow', 'audit'].includes(phase));

// Also preloaded by the launcher, so outbound Node networking is blocked before
// DSH starts. Local named-pipe IPC is not network traffic.
const socketConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const address = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (!address || typeof address.path !== 'string' || address.port !== undefined) failNetwork();
  return socketConnect.apply(this, args);
};
dgram.Socket.prototype.send = failNetwork;
dgram.Socket.prototype.connect = failNetwork;
globalThis.fetch = failNetwork;

function* text(value) {
  yield {type: 'block-start', index: 0, blockType: 'text'};
  yield {type: 'text-delta', index: 0, text: value};
  yield {type: 'block-end', index: 0, block: {type: 'text', text: value}};
  yield {type: 'finish', reason: {kind: 'stop'}};
}

function assertNoPlaintext(value) {
  assert.ok(!JSON.stringify(value).includes(fixture.marker), 'private marker escaped into test surface');
}

function assertNoVault() {
  assert.ok(!fs.existsSync(vault), 'vault must not be created before confirmation');
}

function verifyEncryptedRecord(sessionId) {
  const [filename, ...unexpected] = fs.readdirSync(vault);
  assert.equal(unexpected.length, 0);
  assert.match(filename, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.enc$/u);
  const id = filename.slice(0, -4);
  const raw = fs.readFileSync(path.join(vault, filename), 'utf8');
  const envelope = JSON.parse(raw);
  assert.deepEqual(Object.keys(envelope).sort(), ['ciphertext', 'nonce', 'protectedKey', 'tag', 'version']);
  assert.equal(envelope.version, 1);
  assertNoPlaintext(raw);
  for (const value of [sessionId, profile, project]) assert.ok(!raw.includes(value));
  for (const field of ['ciphertext', 'nonce', 'protectedKey', 'tag']) {
    const bytes = Buffer.from(envelope[field], 'base64');
    assert.ok(bytes.length > 0);
    assert.equal(bytes.toString('base64'), envelope[field]);
  }
  // Unwrap the real vault key with Windows CurrentUser DPAPI. Only the
  // wrapped key is sent to PowerShell; decryption stays in memory here.
  const script = "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; " +
    '$blob=[Convert]::FromBase64String([Console]::In.ReadToEnd()); ' +
    '$key=[Security.Cryptography.ProtectedData]::Unprotect($blob,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); ' +
    'try { [Console]::Out.Write([Convert]::ToBase64String($key)) } finally { [Array]::Clear($key,0,$key.Length) }';
  const exe = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const decoded = spawnSync(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    input: envelope.protectedKey, timeout: 15000, windowsHide: true, encoding: 'utf8',
  });
  assert.equal(decoded.status, 0, `DPAPI Unprotect failed: ${decoded.error ?? decoded.stderr}`);
  const key = Buffer.from(decoded.stdout.trim(), 'base64');
  let payload;
  try {
    assert.equal(key.length, 32);
    assert.ok(!raw.includes(key.toString('base64')), 'unwrapped key must not be on disk');
    const nonce = Buffer.from(envelope.nonce, 'base64');
    const tag = Buffer.from(envelope.tag, 'base64');
    assert.equal(nonce.length, 12);
    assert.equal(tag.length, 16);
    const cipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(Buffer.from('dsh-standalone-memory/private-memory/v1/' + id));
    cipher.setAuthTag(tag);
    payload = Buffer.concat([cipher.update(Buffer.from(envelope.ciphertext, 'base64')), cipher.final()]);
    const value = JSON.parse(payload);
    assert.deepEqual(value, {
      version: 1, id, profile: fs.realpathSync.native(profile), workspaceId: fs.realpathSync.native(project),
      sessionId, savedAt: value.savedAt, text: fixture.source,
    });
    assert.ok(Number.isFinite(Date.parse(value.savedAt)));
  } finally {
    key.fill(0);
    payload?.fill(0);
  }
  return filename;
}

export async function apply(ctx) {
  const { createUserMessage } = await import(pathToFileURL(process.env.STM_FIXTURE_LLM_ENTRY).href);
  let steps = 0;
  if (phase === 'flow') {
    // Replace only the one-shot CLI driver, not the real Agent or its hooks.
    // The CLI normally uses these same APIs once; consent needs two inputs
    // in one live Agent because pending consent is intentionally in-memory.
    const drive = async () => {
      await ctx.get('loader')?.await();
      const { installModelSelection } = await import(pathToFileURL(process.env.STM_FIXTURE_AGENT_ENTRY).href);
      const { agent } = await ctx.agents.create({
        sessionId: `session-${crypto.randomUUID()}`,
        meta: { cwd: project },
        agentOptions: {...ctx.get('agentDefaultModel').currentSelection()},
        setup(agentCtx) { installModelSelection(agentCtx); },
      });
      const session = agent.session;
      const follow = async (value, reply) => {
        const first = session.seq;
        agent.followup(createUserMessage({ source: {kind: 'user'}, content: [{type: 'text', text: value}] }));
        await agent.whenIdle();
        const events = Array.from({length: session.seq - first}, (_, i) => session.eventAt(first + i));
        const [end, ...extra] = events.filter(e => e?.type === 'turn/end');
        assert.equal(extra.length, 0);
        assert.equal(end?.data?.reason?.kind, 'completed', JSON.stringify(end?.data?.reason));
        const rendered = events.filter(e => e?.type === 'assistant/message').flatMap(e => e.data.message?.content ?? e.data.content ?? []);
        assert.ok(rendered.some(b => b.type === 'text' && b.text === reply), 'native assistant reply missing');
        assertNoPlaintext(rendered);
      };
      await agent.whenIdle();
      await follow(fixture.source, fixture.offer);
      assertNoVault();
      await follow(fixture.confirmation, fixture.saved);
      await ctx.sessions.flush(session);
      console.log(JSON.stringify({type: 'flow_complete', sessionId: session.id}));
      ctx.get('appExit')(0);
    };
    setImmediate(() => drive().catch(error => {
      console.error(error);
      ctx.get('appExit')(1);
    }));
  }
  ctx.on('llm/stream', async function* (request) {
    const session = ctx.sessions.get(request.sessionId);
    assert.ok(session && request.sessionId, 'expected only the native fixture session');
    assert.equal(fs.realpathSync.native(session.header.cwd), fs.realpathSync.native(project));
    const messages = request.messages;
    const native = messages.filter(m => m.role === 'user' && m.source?.kind === 'user');
    const current = native.at(-1);
    const runtime = messages.filter(m => m.source?.kind === 'runtime-context');
    assertNoPlaintext(runtime);
    const hints = runtime.flatMap(m => m.source.sections).filter(s => s.name === section);
    steps++;
    if (phase === 'flow' && steps === 1) {
      assert.equal(current?.content[0]?.text, fixture.source);
      assertNoVault();
      assert.equal(hints.length, 1, 'one native runtime consent offer');
      assert.match(hints[0].text, /默认不保存.*确认加密保存.*不保存私密信息/u);
      assert.match(hints[0].text, /加密记录不随普通记忆删除或插件卸载清除/u);
      assert.match(hints[0].text, /不会从宿主聊天记录移除/u);
      yield* text(fixture.offer);
      return;
    }

    // Runtime-context may retain prior static hints; inspect the current one.
    assert.match(hints.at(-1)?.text ?? '', /先调用 stm_private_status \{\} 核实结果/u);
    assert.equal(current?.content[0]?.text, fixture.confirmation);
    const saved = phase === 'flow';
    const callStep = saved ? 2 : 1;
    if (steps === callStep) {
      if (saved) {
        assert.equal(native.length, 2);
        assert.equal(native[0].content[0].text, fixture.source);
      }
      assert.ok(request.tools?.some(t => t.name === tool), 'receipt registered by real host');
      yield {type: 'block-start', index: 0, blockType: 'tool-call'};
      yield {type: 'tool-call-delta', index: 0, id: callId, name: tool, argumentsDelta: '{}'};
      yield {type: 'block-end', index: 0, block: {type: 'tool-call', id: callId, name: tool, arguments: '{}'}};
      yield {type: 'finish', reason: {kind: 'tool-calls'}};
      return;
    }
    assert.equal(steps, callStep + 1);
    const result = messages.find(m => m.role === 'tool' && m.toolCallId === callId);
    const expected = {status: saved ? 'saved' : 'no_pending'};
    assert.ok(result && !result.isError, 'next real model step must receive receipt');
    assertNoPlaintext(result);
    assert.deepEqual(JSON.parse(result.content[0].text), expected);
    const events = Array.from({length: session.seq}, (_, seq) => session.eventAt(seq));
    const nativeEvents = events.filter(e => e?.type === 'user/message' && e.data?.source?.kind === 'user');
    assert.deepEqual(nativeEvents.map(e => e.data.content[0].text), saved ?
      [fixture.source, fixture.confirmation] : [fixture.source, fixture.confirmation, fixture.confirmation]);
    const runtimeEvents = events.filter(e => e?.type === 'user/message' && e.data?.source?.kind === 'runtime-context');
    assertNoPlaintext(runtimeEvents);
    const receipts = events.filter(e => e?.type === 'tool/result');
    assert.equal(receipts.length, saved ? 1 : 2);
    assertNoPlaintext(receipts);
    assert.deepEqual(receipts.map(e => JSON.parse(e.data.message.content[0].text)), saved ? [expected] : [{status: 'saved'}, expected]);
    const filename = verifyEncryptedRecord(session.id);
    fs.writeFileSync(path.join(root, `${phase}-checks.json`), JSON.stringify({
      steps, nativeEvents: nativeEvents.length, runtimeEvents: runtimeEvents.length, receipt: expected,
      vaultFile: filename, dpapiRoundTrip: true,
    }));
    yield* text(saved ? fixture.saved : fixture.noPending);
  }, true);
}
