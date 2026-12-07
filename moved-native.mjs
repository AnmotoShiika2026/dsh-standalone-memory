// Owner-selected bytes only. This module never resolves a path or authenticates a header.
import * as zlib from 'node:zlib';
export const SELECTED_NATIVE_MAX_BYTES=8*1024*1024;
const MAX_PLAIN=32*1024*1024,MAX_LINE=2*1024*1024,MAX_ROWS=100000,MAX_FRAMES=32768,MAGIC=0xfd2fb528;
const fail=code=>{throw Object.assign(new Error(code),{code});};
// RFC 8878: Node versions that stop at the first frame must not accept a prefix.
function inflateAll(b){
 let p=0,total=0,frames=0,blocks=0;const chunks=[];
 const need=n=>{if(p+n>b.length)fail('invalid_native_file');};
 while(p<b.length){const start=p;need(5);if(b.readUInt32LE(p)!==MAGIC)fail('invalid_native_file');p+=4;
  if(++frames>MAX_FRAMES)fail('native_file_limit');const f=b[p++],single=!!(f&32);if(f&24)fail('invalid_native_file');
  if(!single){need(1);const wd=b[p++];if(wd>128)fail('native_file_limit');} // up to 64 MiB window (including 64 MiB exactly)
  const dict=[0,1,2,4][f&3],sz=[single?1:0,2,4,8][f>>>6];need(dict+sz);p+=dict;
  if(sz){const n=sz===8?b.readBigUInt64LE(p):BigInt(b.readUIntLE(p,sz)+(sz===2?256:0));if(n>BigInt(MAX_PLAIN-total))fail('native_file_limit');}p+=sz;
  let last=false;do{need(3);const h=b.readUIntLE(p,3),kind=(h>>>1)&3,size=h>>>3;p+=3;last=!!(h&1);if(kind===3||size>131072)fail('invalid_native_file');if(++blocks>131072)fail('native_file_limit');const n=kind===1?1:size;need(n);p+=n;}while(!last);
  if(f&4){need(4);p+=4;}if(typeof zlib.zstdDecompressSync!=='function')fail('native_codec_unavailable');
  let out;try{out=zlib.zstdDecompressSync(b.subarray(start,p),{maxOutputLength:Math.max(1,MAX_PLAIN-total),params:{[zlib.constants.ZSTD_d_windowLogMax]:26}});}catch(e){fail(e.code==='ERR_BUFFER_TOO_LARGE'?'native_file_limit':'invalid_native_file');}
  total+=out.length;if(total>MAX_PLAIN)fail('native_file_limit');chunks.push(out);
 }return Buffer.concat(chunks,total);
}
export function parseSelectedNative(bytes){
 if(!(bytes instanceof Uint8Array)||!bytes.length)fail('invalid_native_file');if(bytes.byteLength>SELECTED_NATIVE_MAX_BYTES)fail('native_file_limit');
 let b=Buffer.from(bytes);if(b.length>=4&&b.readUInt32LE()===MAGIC)b=inflateAll(b);
 let header;const events=[],decode=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
 for(let i=0;i<b.length;){let end=b.indexOf(10,i);if(end<0)end=b.length;if(end-i>MAX_LINE||events.length>=MAX_ROWS)fail('native_file_limit');
  let x;try{x=JSON.parse(decode.decode(b.subarray(i,end)));}catch{fail('invalid_native_file');}i=end+1;
  if(!x||typeof x!=='object'||Array.isArray(x))fail('invalid_native_file');
  if(!header){if(x.type!=='session'||![3,4].includes(x.version)||typeof x.id!=='string'||!x.id.trim()||x.id.length>512||typeof x.cwd!=='string'||!x.cwd.length||x.cwd.length>8192||!Number.isSafeInteger(x.createdAt))fail('invalid_native_header');if(x.origin!=null||x.parentSession!=null||![undefined,false].includes(x.isSeeded)||![undefined,0].includes(x.delegationDepth)||![undefined,0].includes(x.inheritedEventCount))fail('unsupported_native_lineage');header=x;}
  else{if(x.seq!==events.length||typeof x.type!=='string'||!x.type.length||x.type.length>512||x.type==='session'||!x.data||typeof x.data!=='object'||Array.isArray(x.data))fail('invalid_native_event');if(x.type==='session/end-seed'&&x.data.inherited!==false)fail('unsupported_native_lineage');events.push(x);}
 }if(!header)fail('invalid_native_header');return {header,events,inheritedEventCount:0};
}
