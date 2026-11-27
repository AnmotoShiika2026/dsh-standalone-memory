import policy from './auto-policy.cjs';
import {nativeUserText} from './native-user.mjs';
const MAX=256*1024, MAX_BLOCKS=32, projected=new WeakMap();
// The normalized projection can discard original envelope fields. Prove the
// envelope, source and each text block before granting even the skip-only path.
function proven(m){return Array.isArray(m?.content)&&m.content.length>0&&m.content.length<=MAX_BLOCKS&&m.content.every(b=>nativeUserText({...m,content:[b]})!==null);}
export function noteLongProjection(raw,projection){projected.set(projection,proven(raw));}
export function checkLongOwner(m,strs,length,budget){
 if(length>MAX||strs.length>MAX_BLOCKS)return 'limit';
 if(!(projected.has(m)?projected.get(m):proven(m)))return 'unverified_source';
 const check=s=>{if(!s.trim())return null;if(!s.isWellFormed())return 'unverified_source';const n=s.normalize('NFKC').replace(/[\u200b-\u200d\ufeff]/gu,'');
  if((budget.left-=s.length+n.length)<0||n.length>MAX)return 'limit';
  // The exact forget grammar caps selectors, and the local-tail rule uses
  // repeated optional whitespace. Refuse these shapes before calling the
  // shared policy on a large string; no substring is treated as an allow.
  if(/移除|留下|关闭本工作区对话归档/u.test(n)||policy.ongoingArchiveRefusal(n)||policy.historyDirective(n,'archive')!=='allow'||policy.historyDirective(s,'archive')!=='allow')return 'privacy_boundary';return null;};
 for(const s of strs){const r=check(s);if(r)return r;}
 if(strs.length>1){for(const sep of ['', '\n']){const r=check(strs.join(sep));if(r)return r;}}
 return null;
}
