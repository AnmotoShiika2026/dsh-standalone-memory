import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,execSync} from 'node:child_process';
import {mkdtemp,readdir,readFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
function verify(name,bytes){
  assert.ok(!bytes.subarray(0,3).equals(Buffer.from([0xef,0xbb,0xbf])),name+' must be UTF-8 without BOM');
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  if(name.endsWith('.json'))assert.doesNotThrow(()=>JSON.parse(text),name+' must be valid JSON');
}
test('release guard rejects a BOM rather than normalizing it',()=>{
  for(const name of ['package.json','cordis.patch.yml'])assert.throws(()=>verify(name,Buffer.from('\uFEFF{}')),/without BOM/);
  assert.throws(()=>verify('locale/example.json',Buffer.from('{')),/valid JSON/);
});
test('all shipped JSON and patch manifests are valid BOM-free UTF-8 in source and actual npm pack',async t=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'memory-pack-bom-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  // Fixed shell command so the npm.cmd shim works on Windows; paths only enter via env/cwd or execFile arguments.
  execSync('npm pack --offline --ignore-scripts --json',{cwd:root,encoding:'utf8',env:{...process.env,npm_config_pack_destination:dir,npm_config_cache:path.join(dir,'npm-cache')}});
  const files=(await readdir(dir)).filter(x=>x.endsWith('.tgz'));assert.equal(files.length,1);const tgz=path.join(dir,files[0]);
  const names=execFileSync('tar',['-tzf',tgz],{encoding:'utf8'}).trimEnd().split(/\r?\n/).filter(x=>x.endsWith('.json')||x.endsWith('.yml')||x.endsWith('.yaml'));
  for(const name of ['package.json','cordis.patch.yml','locale/en.json','locale/zh.json','semantic-assets/vocab.json'])assert.ok(names.includes('package/'+name),name+' must ship');
  for(const member of names){
    assert.ok(member.startsWith('package/')&&!member.includes('..'));
    verify(member,await readFile(path.join(root,member.slice('package/'.length))));
    verify(member,execFileSync('tar',['-xOzf',tgz,member],{maxBuffer:16*1024*1024}));
  }
});
