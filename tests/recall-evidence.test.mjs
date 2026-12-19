import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import assets from '../modules/vectors/semantic-static.cjs';

test('published synthetic ranking table and asset totals match the component benchmark', () => {
  const doc = readFileSync(new URL('../docs/recall-evaluation.md', import.meta.url), 'utf8');
  const script = fileURLToPath(new URL('../bench-recall.mjs', import.meta.url));
  const output = execFileSync(process.execPath, ['--no-warnings', script], {encoding:'utf8', timeout:60000});
  const lines = output.split(/\r?\n/);
  const hash = /^fixtureHash ([a-f0-9]{64})$/m.exec(output)?.[1];
  assert.ok(hash && doc.includes('`' + hash + '`'), 'fixture digest drift');
  const prefix = 'assetEvidence ';
  const evidence = JSON.parse(lines.find(line => line.startsWith(prefix)).slice(prefix.length));
  const bytes = Object.values(assets.pins).reduce((sum, [length]) => sum + length, 0);
  assert.deepEqual(evidence, {model:assets.model, dimension:256, verifiedBytes:bytes});
  assert.ok(doc.includes(`${evidence.dimension} 维，校验 ${bytes.toLocaleString('en-US')} 字节`));
  assert.ok(doc.includes(`vectors.bin\` 单文件 ${assets.pins['vectors.bin'][0].toLocaleString('en-US')} 字节`));
  const rows = lines.filter(line => line.startsWith('{')).map(line => JSON.parse(line));
  const scenarios = [['small',11,11], ['ceiling',64,64], ['over64',64,65]];
  const arms = ['recent','lexical','hybrid','semantic'];
  assert.equal(rows.length, scenarios.length * arms.length * 2);
  for (const [scenario, pool, size] of scenarios) {
    const values = [`${pool}/${size}`];
    for (const arm of arms) {
      for (const kind of ['exact','paraphrase']) {
        const found = rows.filter(r => r.scenario === scenario && r.arm === arm && r.kind === kind);
        assert.equal(found.length, 1);
        const [r] = found;
        assert.equal(r.n, 11);
        assert.equal(r.pool, pool);
        assert.equal(r.eligible, size > pool ? 10 : 11);
        if (kind === 'exact') {
          const recent = scenario === 'small' ? [1, 2] : [0, 0];
          const expected = arm === 'recent' ? recent : [r.eligible, r.eligible];
          assert.deepEqual([r.hit1, r.hit2], expected, `${scenario} ${arm}`);
        } else values.push(`${r.hit1}/${r.hit2}`);
      }
    }
    assert.ok(doc.includes('| ' + values.join(' | ') + ' |'), scenario);
  }
});
