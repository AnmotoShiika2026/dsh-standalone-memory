// Synthetic plugin host only: contiguous native user / visible assistant turns.
const content = text => [{ type: 'text', text }];
export const profile = 'probe';
export function host(apply, cwd, options = {}) {
  const sessions = new Map(), tools = new Map(), hooks = new Map(), sections = [];
  let warnings = 0;
  const services = {
    settings: { configure() {} }, profileContext: { name: profile, dir: cwd },
    sessionPersistence: {
      identity: Symbol(),
      stat(id) { const s = sessions.get(id); return { header: s.header, revision: String(s.seq), formatStatus: 'current' }; },
      open(id, access) {
        const s = sessions.get(id);
        if (access !== 'read') throw Error();
        return { id, access, header: s.header, inheritedEventCount: 0, close() {},
          read(start, count) { return { events: s.events.slice(start, start + count) }; } };
      },
    },
  };
  const ctx = {
    sessions, get: key => services[key], logger: { warn() { warnings++; } },
    effect(setup) { this.cleanup = setup(); },
    on(key, fn) { if (!hooks.has(key)) hooks.set(key, []); hooks.get(key).push(fn); },
    tools: { register(t) { tools.set(t.name, t); } },
    systemPrompt: { context(section) { sections.push(section); } },
  };
  apply(ctx, { conversationArchive: true, historyLookup: true, autoCapture: true, autoRecall: true, ...options });
  const emit = async (key, ...args) => { for (const fn of hooks.get(key)) await fn(...args); };
  const turns = new Map();
  function begin(id) {
    const events = sessions.get(id)?.events ?? [], agent = { id }, turn = (turns.get(id) ?? 0) + 1, step = 1;
    turns.set(id, turn);
    const s = sessions.get(id) ?? { id, header: { id, cwd }, events, inheritedEventCount: 0, surface: { nodes: [] },
      get seq() { return events.length; }, eventAt: i => events[i], isOwnSeq: i => !!events[i] };
    sessions.set(id, s);
    async function append(type, data, visible = false) {
      const e = { seq: s.seq, time: Date.now(), type, data };
      if (visible) { e.surfaceOp = 'append'; s.surface.nodes.push(e.seq); }
      events.push(e);
      await emit('session/event', s, e);
      return e.seq;
    }
    async function closeTurn() {
      await append('step/end', { turn, step });
      await append('turn/end', { turn, reason: { kind: 'completed' } });
    }
    async function finish(text) {
      const assistant = await append('assistant/message', { turn, step,
        message: { id: id + '-a' + turn, role: 'assistant', source: { kind: 'model' }, content: content(text) },
        stream: [{ type: 'chunk', chunk: { type: 'finish', reason: { kind: 'stop' } } }] }, true);
      await closeTurn();
      return assistant;
    }
    return { s, agent, turn, step, append, closeTurn, finish };
  }
  // A pre-existing model message has no user claim, admission or prompt.
  async function seedAssistant(id, text) {
    if (sessions.has(id) || turns.has(id) || typeof id !== 'string' || !id.trim() || typeof text !== 'string')
      throw Error('invalid initial assistant');
    const { s, turn, step, append, finish } = begin(id);
    await append('turn/start', { turn });
    await append('step/start', { turn, step });
    await finish(text);
    return s;
  }
  async function admit(id, text) {
    const { s, agent, turn, step, append, closeTurn, finish } = begin(id);
    const message = { id: id + '-u' + turn, role: 'user', source: { kind: 'user' }, content: content(text) };
    await append('turn/start', { turn });
    await emit('agent/inbox/claimed', { agent, turn, message });
    const p = { agent, turn, step, messages: [message] };
    const enter = hooks.get('agent/pre-step').reduceRight((next, fn) => () => fn(p, next),
      () => ({ kind: 'enter', messages: [message] }));
    const decision = await enter();
    if (decision.kind !== 'enter' || decision.messages[0] !== message) throw Error();
    const user = await append('user/message', message, true);
    await append('step/start', { turn, step });
    const prompts = [];
    for (const section of sections) {
      const value = await section.text({ scope: agent });
      if (value) prompts.push(value);
    }
    return { s, agent, user, prompts, closeTurn, finish };
  }
  return { ctx, admit, seedAssistant, tools, sections, services, emit, get warnings() { return warnings; } };
}
