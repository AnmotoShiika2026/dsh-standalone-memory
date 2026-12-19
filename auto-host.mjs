import {nativeUserText,timeSnapshot} from './modules/host/native-user.mjs';
import {loadedSession} from './modules/host/host-adapter.mjs';
import {registerAutomaticCapture} from './modules/capture/auto-capture-host.mjs';
import {registerAutomaticRecall} from './modules/recall/auto-recall-host.mjs';
// Exact native envelope observed in headless: runtime-context, tool and scheduler messages are not user input.
function userText(m){
 const raw=nativeUserText(m);return raw!==null&&raw.length<=16000&&!/<(?:system-reminder|untrusted-memory)|\[model changed:|^Agent .* sent a message:/i.test(raw)?raw:null;
}
// Only these host-authored append envelopes were verified on resumed native sessions.
// Never classify an intervening message using its displayed words.
function ancillaryAppend(e){
 if(timeSnapshot(e))return true;
 const m=e.data,src=m?.source,k=src?.kind,field=k==='runtime-context'?'sections':k==='skill-catalog'?'entries':null;
 return !!field&&e.type==='user/message'&&e.surfaceOp==='append'&&e.sourceEventSeqs===undefined&&m.role==='user'&&typeof m.id==='string'&&Object.keys(m).sort().join(',')==='content,id,role,source'&&Object.keys(src).sort().join(',')===[field,'form','kind'].sort().join(',')&&Array.isArray(src[field])&&m.content?.length===1&&m.content[0]?.type==='text';
}
// Stable assembly: one shared claim lifecycle and one set of host-derived
// identities for both listeners; the extracted modules receive only what they use.
export function registerAutomatic(ctx,config,useDB,isManagement=()=>false,quoteTrial=false,reservedForHistory,episodeTrial=false){
 const capture=config.autoCapture!==false,recall=config.autoRecall!==false;
 const claims=new WeakMap();
 const sessionOf=a=>a&&loadedSession(ctx,a.id);
 const eligible=s=>s&&!s.header?.parentSession&&!s.header?.origin;
 const warn=(where)=>ctx.logger?.warn?.('standalone-memory: automatic '+where+' unavailable; continuing without memory');
 const shared={claims,sessionOf,eligible,warn,userText};
 // Claims are shared with recall, so capture tracking stays installed even when capture is disabled.
 registerAutomaticCapture(ctx,useDB,{...shared,capture,getTimeZone:()=>config.futureTimeZone,isManagement,quoteTrial,episodeTrial,ancillaryAppend});
 if(recall)return registerAutomaticRecall(ctx,useDB,{...shared,reservedForHistory});
}
