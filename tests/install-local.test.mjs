import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const installer = fileURLToPath(new URL('../install-local.ps1', import.meta.url));
for (const [label, flag, badHash, failure] of [
  ['cache-first', '--prefer-offline', false, false],
  ['strict offline', '--offline', false, false],
  ['bad checksum', '--prefer-offline', true, false],
  ['offline metadata failure', '--offline', false, true],
]) {
  test(`local installer: ${label}`, { skip: process.platform !== 'win32' }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'stm-installer-'));
    try {
      const archive = join(dir, 'local release.tgz');
      const log = join(dir, 'calls.txt');
      const bytes = Buffer.from('synthetic installer fixture');
      writeFileSync(archive, bytes);
      writeFileSync(log, '');
      writeFileSync(join(dir, 'dsh.cmd'), [
        '@echo off',
        '>>"%STM_INSTALL_CALLS%" echo %*',
        'if "%STM_INSTALL_FAIL%"=="yes" if "%4"=="add" (',
        '  echo ERR_PNPM_NO_OFFLINE_META',
        '  exit /b 1',
        ')',
        'exit /b 0',
        '',
      ].join('\r\n'));
      const digest = badHash ? '0'.repeat(64) : createHash('sha256').update(bytes).digest('hex');
      const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', installer,
        '-ProfileName', 'installer-synthetic', '-PackagePath', archive, '-Sha256', digest];
      if (flag === '--offline') args.push('-Offline');
      const p = spawnSync('powershell.exe', args, { cwd: dir, encoding: 'utf8', env: {
        ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}`, STM_INSTALL_CALLS: log,
        STM_INSTALL_FAIL: failure ? 'yes' : 'no',
      } });
      assert.ifError(p.error);
      assert.equal(p.status, badHash || failure ? 1 : 0, p.stderr);
      const calls = readFileSync(log, 'utf8').trim().split(/\r?\n/).filter(Boolean);
      if (badHash) {
        assert.match(p.stderr, /Release checksum mismatch/);
        assert.deepEqual(calls, []);
      } else {
        assert.equal(calls[0], `plugin --profile installer-synthetic add ${flag} --ignore-scripts "${archive}"`);
        if (failure) {
          assert.match(p.stdout, /ERR_PNPM_NO_OFFLINE_META/);
          assert.equal(calls.length, 1);
        } else {
          assert.deepEqual(calls.slice(1), ['plugin --profile installer-synthetic list dsh-standalone-memory --depth 0']);
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
