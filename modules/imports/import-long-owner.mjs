import {nativeUserText} from '../host/native-user.mjs';
const MAX=256*1024, MAX_BLOCKS=32, projected=new WeakMap();
function proven(m){return Array.isArray(m?.content)&&m.content.length>0&&m.content.length<=MAX_BLOCKS&&m.content.every(b=>nativeUserText({...m,content:[b]})!==null);}
export function noteLongProjection(raw,projection){projected.set(projection,proven(raw));}
// This path never writes oversized text. Check only ownership, encoding and resources.
export function checkLongOwner(m,strs,length,budget){
 if(length>MAX||strs.length>MAX_BLOCKS||(budget.left-=length)<0)return 'limit';
 return (projected.has(m)?projected.get(m):proven(m))&&strs.every(t=>t.isWellFormed())?null:'unverified_source';
}
