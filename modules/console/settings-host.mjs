import z from '../../vendor/schemastery.mjs';
import { validateEmbeddingConfig } from '../vectors/embedding-provider.mjs';
const optIn = new Set(['sessionIsolation']);
export const keys = Object.freeze(['conversationArchive','autoCapture','autoRecall','historyLookup','legacyImport',...optIn]);
// rc.5 discovers volatile entry Config fields and writes overrides through configEditor.
export const Config = z.object({...Object.fromEntries(keys.map(k => [k,z.boolean().default(!optIn.has(k)).volatile()])),futureTimeZone:z.string(),experimentalEverydayReminder:z.boolean().default(false),experimentalEverydayAttendance:z.boolean().default(false),vectorConfig:z.string().default('').volatile()});
// 0.6.0 binds hooks/tool availability at startup; never coerce a ref object into true.
export function readStartupConfig(settings, entry = {}) {
  settings.configure({auto:false});
  const out={...entry,...Object.fromEntries(keys.map(k=>{const ref=entry[k],v=typeof ref?.get==='function'?ref.get():ref; if(v!==undefined && typeof v!=='boolean') throw Error('Invalid '+k);return [k,v ?? !optIn.has(k)];}))};
  return Object.defineProperty(out,'vector',{get(){
    const raw=typeof entry.vectorConfig?.get==='function'?entry.vectorConfig.get():entry.vectorConfig;
    if(raw===undefined||raw==='')return {provider:'none'};
    try{if(typeof raw!=='string'||raw.length>2048)throw Error();return validateEmbeddingConfig(JSON.parse(raw.replace(/^\uFEFF/u,'')));}catch{throw Error('invalid_vector_config');}
  }});
}
