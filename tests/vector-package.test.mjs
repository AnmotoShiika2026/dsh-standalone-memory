import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const pkg=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'));
test('release includes provider code, retains offline assets and bundles no external model',()=>{
  assert.ok(pkg.files.includes('modules/vectors/embedding-provider.mjs'));
  assert.ok(pkg.files.includes('modules/vectors/ollama-provider.mjs'), 'include optional Ollama provider in the installable package');
  for(const file of ['modules/vectors/local-model.mjs','modules/vectors/transport.mjs','modules/console/health.mjs','modules/host/host-adapter.mjs','modules/storage/inventory-local.mjs','modules/storage/storage-inventory.mjs','modules/storage/storage-counts.mjs'])assert.ok(pkg.files.includes(file),`package must ship ${file}`);
  assert.ok(pkg.files.includes('semantic-assets'));
  assert.ok(!pkg.files.some(s=>/\.(gguf|safetensors|onnx)$/i.test(s)));
});
