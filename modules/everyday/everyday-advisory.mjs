// Optional host-side second opinion, not a provider or an authorization source.
// The caller owns native proof, snapshot comparison and the eventual transaction.
// Shared wire grammar for benchmark and host. JSON.parse alone overwrites repeated keys.
const ws='[ \\t\\r\\n]*';
const field=`"(action|source)"${ws}:${ws}(?:"(none|remind|decline|c[1-9][0-9]{0,2})"|(null))`;
const proposalPattern=new RegExp(`^${ws}\\{${ws}${field}${ws},${ws}${field}${ws}\\}${ws}(?![\\s\\S])`,'u');
export function parseEverydayProposal(raw){
  if(typeof raw!=='string'||raw.length>256)return undefined;
  const fields=proposalPattern.exec(raw);
  if(!fields)return undefined;
  const [,key1,str1,,key2,str2]=fields;
  if(key1===key2)return undefined;
  const [action,source]=key1==='action'?[str1,str2??null]:[str2,str1??null];
  if(action==='none'?source===null:(action==='remind'||action==='decline')&&/^c[1-9][0-9]{0,2}$/u.test(source??''))return {action,source};
  return undefined;
}
export async function confirmEverydaySuggestion({action, date, text, active, authorized, advise, signal, timeoutMs=800}) {
  if (!['remind','decline'].includes(action) || typeof date!=='string' || !/^\d{4}-\d{2}-\d{2}$/u.test(date) ||
      typeof text!=='string' || !text.length || text.length>120 || typeof advise!=='function' ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs<1 || timeoutMs>1500) return false;
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)].filter(Boolean));
  const permitted=()=>!deadline.aborted && active()===true && authorized()===true;
  let onAbort;
  try {
    if(!permitted()) return false;
    const expired=new Promise(resolve=>{
      onAbort=()=>resolve(null);
      deadline.addEventListener('abort',onAbort,{once:true});
    });
    // One host-authorized candidate. No native ids, paths, source texts or stores.
    const request=Object.freeze({text,candidates:Object.freeze([Object.freeze({id:'c1',action,date})])});
    const reply=await Promise.race([expired,Promise.resolve().then(()=>permitted()?advise(request,{signal:deadline}):null)]);
    if(!permitted()) return false;
    const verdict=parseEverydayProposal(reply);
    return verdict?.action===action && verdict.source==='c1';
  } catch {return false;}
  finally {if(onAbort)deadline.removeEventListener('abort',onAbort);}
}
