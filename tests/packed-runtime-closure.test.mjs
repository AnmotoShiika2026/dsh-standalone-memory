import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, execSync, spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const components = [
  'modules/everyday/everyday-clarification.mjs', 'modules/everyday/everyday-clarification-store.cjs',
  'modules/everyday/everyday-advisory.mjs', 'modules/everyday/everyday-commitment.cjs',
];

// Executed from the unpacked package, in a fresh Node process for every variant.
// No application, host profile, browser or external provider is started.
async function probe() {
  const {default: assert} = await import('node:assert/strict');
  const {readFileSync, statSync} = await import('node:fs');
  const {default: path} = await import('node:path');
  const {pathToFileURL} = await import('node:url');
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  assert.equal(pkg.name, 'dsh-standalone-memory');
  assert.ok(pkg.files.includes('diagnose.mjs'));
  assert.equal(pkg.exports['.'], pkg.main);
  assert.equal(import.meta.resolve(pkg.name), pathToFileURL(path.resolve(pkg.main)).href);
  const plugin = await import(pkg.name);
  assert.equal(plugin.name, pkg.name);
  assert.equal(typeof plugin.apply, 'function');

  let client;
  globalThis.window = {__ModuleLoader__: {load(spec) { client = spec; }}};
  await import(pkg.name + '/client');
  assert.equal(client.id, pkg.name);
  assert.equal(typeof client.factory, 'function');
  delete globalThis.window;

  // Importing the entry alone cannot detect a require inside a deferred callback.
  // Check literal relative require()/import() edges even if omitted from files.
  const modules = pkg.files.filter(name => /\.[cm]?js$/u.test(name));
  for (const name of modules) {
    const source = readFileSync(name, 'utf8');
    const lazy = /\b(?:require|import)\s*\(\s*['"](\.\.?\/[^'"]+)['"]/gu;
    for (const [, ref] of source.matchAll(lazy)) {
      const target = path.resolve(path.dirname(name), ref);
      assert.ok(target.startsWith(process.cwd() + path.sep), ref);
      assert.ok(statSync(target).isFile(), ref);
    }
    if (name === 'client.js') continue; // Already registered above.
    if (name === 'diagnose.mjs') continue; // Run once below in its own process.
    if (name === 'modules/storage/inventory-local.mjs') {
      // This CLI executes at import time and rejects missing snapshot arguments.
      const {spawnSync} = await import('node:child_process');
      const cli = spawnSync(process.execPath, [name], {encoding: 'utf8', timeout: 10000});
      assert.ifError(cli.error);
      assert.equal(cli.status, 1, cli.stderr);
      assert.deepEqual(JSON.parse(cli.stdout), {status: 'invalid-request'});
      continue;
    }
    await import(pathToFileURL(path.resolve(name)).href);
  }
  for (const asset of ['semantic-assets/vocab.json', 'semantic-assets/vectors.bin', pkg.icon]) {
    assert.ok(statSync(asset).size > 0, asset);
  }
  console.log('loaded ' + modules.length + ' declared modules');
}

test('A01: offline npm pack contains loadable runtime closure', async t => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'memory-runtime-'));
  t.after(() => rmSync(tmp, {recursive: true, force: true}));
  // Fixed command for the Windows npm shim. Isolate the cache and pack destination.
  execSync('npm pack --offline --ignore-scripts --json', {cwd: root, env: {
    ...process.env, npm_config_pack_destination: tmp, npm_config_cache: path.join(tmp, 'cache'),
    npm_config_update_notifier: 'false', npm_config_userconfig: path.join(tmp, 'empty.npmrc'),
  }});
  const archives = readdirSync(tmp).filter(name => name.endsWith('.tgz'));
  assert.equal(archives.length, 1);
  execFileSync('tar', ['-xzf', archives[0]], {cwd: tmp});
  const cwd = path.join(tmp, 'package');
  assert.equal(readdirSync(cwd).includes('tools'), false, 'offline maintenance must not ship');
  const run = () => {
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', 'await (' + probe + ')()'], {
      cwd, encoding: 'utf8', timeout: 30000,
      env: {HOME: tmp, USERPROFILE: tmp, DSH_HOME: path.join(tmp, 'synthetic'), SystemRoot: process.env.SystemRoot},
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    return result;
  };
  const intact = run();
  assert.equal(intact.status, 0, intact.stderr + intact.stdout);
  assert.match(intact.stdout, /loaded [1-9]\d* declared modules/u);
  t.diagnostic(intact.stdout.trim());
  for (const name of components) {
    await t.test('reject missing ' + name, () => {
      const target = path.join(cwd, name), held = path.join(tmp, path.basename(name));
      renameSync(target, held);
      try {
        const broken = run();
        assert.equal(broken.status, 1, broken.stderr);
        assert.match(broken.stderr, /MODULE_NOT_FOUND|ENOENT/u);
        const message = broken.stderr.replaceAll('\\', '/');
        const local = `Cannot find module './${path.basename(name)}'`;
        assert.ok(message.includes(name) || (message.includes(local) &&
          message.includes(path.join(cwd, path.dirname(name)).replaceAll('\\', '/') + '/')), broken.stderr);
      } finally {
        renameSync(held, target);
      }
    });
  }
  await t.test('offline diagnostics use the package declaration, never a host instance', () => {
    const diagnose = () => spawnSync(process.execPath, ['--no-warnings', 'diagnose.mjs', '--json'], {
      cwd, encoding: 'utf8', timeout: 10000, env: {HOME: tmp, USERPROFILE: tmp, SystemRoot: process.env.SystemRoot},
    });
    const manifest = path.join(cwd, 'package.json');
    const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
    const cli = diagnose();
    assert.ifError(cli.error);
    assert.equal(cli.status, 0, cli.stderr);
    const report = JSON.parse(cli.stdout);
    assert.equal(report.scope, 'offline');
    assert.equal(report.mode, null);
    assert.equal(report.plugin, pkg.version);
    assert.equal(report.sqliteApi, true);

    // Only mutate the disposable unpacked fixture after the closure checks.
    pkg.engines.dsh = 'synthetic-drift';
    writeFileSync(manifest, JSON.stringify(pkg));
    const broken = diagnose();
    assert.ifError(broken.error);
    assert.equal(broken.status, 1);
    assert.equal(broken.stdout, '');
    assert.equal(broken.stderr.trim(), '离线诊断失败：请核对包的完整性和版本声明。');
  });
});
