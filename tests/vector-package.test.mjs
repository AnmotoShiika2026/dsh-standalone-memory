import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const pkg=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'));
test('release includes provider code, retains offline assets and bundles no external model',()=>{
  assert.ok(pkg.files.includes('embedding-provider.mjs'));
  assert.ok(pkg.files.includes('ollama-provider.mjs'), 'include optional Ollama provider in the installable package');
  for(const file of ['local-model.mjs','transport.mjs','health.mjs','host-adapter.mjs','inventory-local.mjs','storage-inventory.mjs','storage-counts.mjs'])assert.ok(pkg.files.includes(file),`package must ship ${file}`);
  assert.ok(pkg.files.includes('semantic-assets'));
  assert.ok(!pkg.files.some(s=>/\.(gguf|safetensors|onnx)$/i.test(s)));
});
