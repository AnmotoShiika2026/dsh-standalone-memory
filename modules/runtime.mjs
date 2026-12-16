// Trusted, statically imported modules. Validate the complete graph before host effects.
// Dependencies name a service and its required interface version, not an implementation.
export function compileModules(definitions) {
  const modules = new Map();
  for (const {id, version = 1, requires = {}, start, optional = false, accepts} of definitions) {
    if (!/^[a-z][a-zA-Z0-9]*$/.test(id) || typeof id !== 'string' || modules.has(id) ||
        (accepts !== undefined && typeof accepts !== 'function') ||
        !Number.isSafeInteger(version) || version < 1 || typeof start !== 'function' || typeof optional !== 'boolean') {
      throw new Error('Invalid or duplicate memory module: ' + id);
    }
    modules.set(id, {id, version, needs: Object.entries(requires), start, optional, accepts});
  }
  const active = new Set(), sorted = new Set(), plan = [];
  function visit(mod) {
    if (sorted.has(mod)) return;
    if (active.has(mod)) throw new Error('Cyclic memory dependency: ' + mod.id);
    active.add(mod);
    for (const [id, version] of mod.needs) {
      const dependency = modules.get(id);
      if (!dependency || dependency.version !== version || (!mod.optional && dependency.optional)) {
        throw new Error('Incompatible memory dependency: ' + mod.id + ' -> ' + id);
      }
      visit(dependency);
    }
    active.delete(mod);
    sorted.add(mod);
    plan.push(mod);
  }
  for (const mod of modules.values()) visit(mod);

  // Per-apply state only. Registrations belong to their owning host context.
  return function activate(report = () => {}) {
    const services = new Map();
    const disposers = [];
    function notify(id, reason) {
      try { report(id, reason); } catch { /* Diagnostics must not block cleanup. */ }
    }
    function unwind(mark) {
      while (disposers.length > mark) {
        const {id, release} = disposers.pop();
        try { release(); } catch { notify(id, 'cleanupFailed'); }
      }
    }
    for (const {id, needs, start, optional, accepts} of plan) {
      if (needs.some(([key]) => !services.has(key))) {
        notify(id, 'unavailable');
        continue;
      }
      const deps = Object.create(null);
      for (const [key] of needs) deps[key] = services.get(key);
      const mark = disposers.length;
      let starting = true;
      function onDispose(release) {
        if (!starting || typeof release !== 'function') throw TypeError('Invalid module cleanup: ' + id);
        disposers.push({id, release});
      }
      try {
        const service = start(Object.freeze(deps), onDispose);
        if (typeof service?.then === 'function') {
          Promise.resolve(service).catch(() => notify(id, 'asyncFailure'));
          throw TypeError('Module startup must be synchronous: ' + id);
        }
        if (accepts && accepts(service) !== true) {
          throw TypeError('Invalid memory service: ' + id);
        }
        services.set(id, service);
      } catch (error) {
        starting = false;
        unwind(optional ? mark : 0);
        if (!optional) throw error;
        notify(id, 'failed');
      } finally {
        starting = false;
      }
    }
    return () => unwind(0);
  };
}
