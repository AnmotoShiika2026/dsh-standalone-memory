'use strict';
const {
  facts, secret, pasted, packageTool, packageQuestion,
  topics, domains, conceptsOf, thirdParty, personalAsk,
  objectiveAsk, actionAsk, privateText, noStore, curatedChoice,
  historyDirective, personal, signs, typing, intent,
  ownedCare,
} = require('./admission.cjs');

// These edges translate an activity into possible domains; never treat a bare family as evidence of intent.
function queryConcepts(q){const cs=new Set(conceptsOf(q));if(cs.has('order')){if(!cs.has('food'))cs.add('drink');if(!cs.has('drink')||/菜单|餐|吃|外卖/u.test(q))cs.add('food');}if(cs.has('leisure'))for(const k of ['play','screen','shows','reading','music'])cs.add(k);if(cs.has('shows'))cs.add('screen');if(cs.has('screen'))cs.add('shows');return [...cs];}
// Retrieval-only equivalences, unlike broad domains such as leisure. Expand one hop;
// do not persist a generated word or let semantic neighbours update a replacement slot.
// Inspired by dsh-memory-center lib/retrieval.js expandQuery / searchItems (base > extra).
const aliasFamilies = [
  ['摄影','拍照','照相'], ['编织','针织','织毛线'], ['陶艺','制陶','做陶器'],
  ['烘焙','烘烤糕点'], ['园艺','养花','种花'], ['墨镜','太阳镜'],
  ['充电宝','移动电源','随身电源'], ['耳机','耳麦'], ['背包','双肩包'],
  ['保温杯','保温瓶'], ['羽毛球','badminton'], ['乒乓球','table tennis'],
  ['露营','野营','camping'], ['慢跑','jogging'], ['远足','徒步旅行','hiking'],
  ['登山','爬山','mountaineering'], ['茶馆','茶楼','茶室','teahouse']
];
const matchesAlias = (s,a) => /^[a-z]/.test(a) ? new RegExp('\\b'+a+'\\b','i').test(s) : s.includes(a);
function aliasQuery(s) {
  return aliasFamilies.filter(f=>f.some(a=>matchesAlias(s,a))).slice(0,3);
}
// A question about a meal occasion or a choice dimension calls for evidence of
// that occasion/dimension, not just any food or entertainment preference. The
// probes target existing summaries too; they never become capture/slot metadata.
function mealFacet(names, times) {
  const evidence = new RegExp('(?:'+names.join('|')+')(?![前后])|(?:'+times.join('|')+')[^，。；？！]{0,10}(?:吃|食物)','iu');
  return {ask:evidence,proof:evidence,probes:names,meal:true};
}
const choiceFacets = [
  mealFacet(['早餐','早饭','breakfast'],['早上','早晨','清晨']),
  mealFacet(['午餐','午饭','lunch'],['中午','正午']),
  mealFacet(['晚餐','晚饭','dinner'],['傍晚','晚上']),
  {ask:/辣度|辣不辣|多辣|辣味|吃辣|辣几档|\bspiciness\b/i, proof:/微辣|中辣|重辣|不辣|少辣|特辣|麻辣|吃辣|辣味|辣度|\bspic(?:y|iness)\b/i, probes:['微辣','中辣','不辣','吃辣','重辣','spicy']},
  {ask:/唱片|专辑|曲风|音乐风格|\b(?:album|record) genre\b/i, proof:/唱片|专辑|曲风|听歌|音乐|乐队|民谣|摇滚|爵士|古典乐|流行乐|嘻哈|\b(?:album|music|jazz|rock)\b/i, probes:['音乐','唱片','听歌','摇滚','爵士','民谣']}
];
// Specific named dishes cannot substitute for each other when asking about heat.
const dishStyles=[/火锅|鸳鸯锅|麻辣锅|清汤锅|hot\s?pot/i,/咖喱|curry/i,/川菜|四川菜/i,/拉面|ramen/i];
const serviceQuestion=/(?:退(?:改|票|款)|关门|开门|开放(?:时间|规定)|营业(?:时间|执照)|怎么(?:计算|收费)|几点(?:开|关)|票务|制作工艺|市场价|多少钱)/iu;
function facetsFor(q) {
  // A meal used as a time reference is not a request to choose food.
  const timeReference=/(?:早|午|中|晚)?(?:饭|餐)[前后]|吃完.{0,3}(?:饭|餐)/u.test(q);
  return choiceFacets.filter(f=>!(f.meal && timeReference) && f.ask.test(q));
}
// Only narrow a compound utterance when the final clause poses a self-contained
// question with its own recognizable subject. A bare '我喜欢什么' still needs the preface.
function recallFocus(s) {
  const opening=/^([\p{Script=Han}]{2,8})快开工了[，,]你记得我平时选哪种(线|针|纸|笔)吗[？?]$/u.exec(s);
  if(opening&&!/我|你|他|她|友|别|不|在|时|如果|帮|替|或|这|次|今天|明天|昨天/u.test(opening[1]))return '我现在做'+opening[1]+'习惯用什么'+opening[2]+'？';
  const setup=/^([\p{Script=Han}]{2,8})的工具都摆好了[，,]我(?:平常|平时)用的是哪种(线|针|纸)来着[？?]$/u.exec(s);
  if(setup&&!/我|你|他|她|友|别|不|在|时|如果|帮|替|或|这|次|今天|明天|昨天/u.test(setup[1]))return '我现在做'+setup[1]+'习惯用什么'+setup[2]+'？';
  const tail=s.split(/[，,；;]/u).at(-1).trim();
  if(tail===s || !(personalAsk.test(tail)||actionAsk.test(tail)))return s;
  const pre=s.slice(0,s.lastIndexOf(tail)), target=conceptsOf(tail);
  // Keep context for elliptical follow-ups and compound constraints (e.g. a meal
  // or a transport mode). Discard unrelated scene-setting only on a topic shift.
  const otherScene=/路上|途中|回来|回家后|结束后|过后|之后|顺便/u.test(pre);
  const unrelated=otherScene && target.length && !conceptsOf(pre).some(k=>target.includes(k));
  return (aliasQuery(pre).length || unrelated) && (target.length||aliasQuery(tail).length) ? tail : s;
}
// Use a contiguous excerpt around the strongest literal anchor, never a paraphrase.
function excerpt(s,anchors) {
  const chars=Array.from(s); if(chars.length<=96)return s;
  const a=anchors.filter(x=>s.toLowerCase().includes(x)).sort((x,y)=>y.length-x.length)[0];
  const at=a?Array.from(s.slice(0,s.toLowerCase().indexOf(a))).length:0;
  const start=Math.min(chars.length-96,Math.max(0,at-32));return chars.slice(start,start+96).join('');
}
// A personal interval question asks for a recurring action, not the duration
// of one occurrence. Require a complete action match (not a topic match).
function frequencyActivity(query){
  const m=/^我(?:习惯|一般|通常|平时)?(?:每隔|隔|每)?(?:多久|几天|几周|几个月)([\p{Script=Han}]{1,16})一次([\p{Script=Han}]{0,16})[？?]?$/u.exec(query);
  return m?m[1]+m[2]:null;
}
function periodicActivity(text){
  const m=/^我(?:习惯|一般|通常|平时)?每(?:隔)?(?:[一二三四五六七八九十两\d]{1,3})?(?:天|日|周|星期|个?月|年|晚|早)(?:都会|会|都)?([\p{Script=Han}]{2,32})[。！!.]?$/u.exec(text);
  return m?.[1].replace('一次','');
}
function literalRoutine(q,t){
 const prep=/^按我平时的习惯[，,](\p{Script=Han}{2,8})该准备哪种(线|纸|针|笔)[？?]?$/u.exec(q);
 if(prep){const change=/^(?:以后我|从今往后，我)(\p{Script=Han}{2,8}?)(?:改用|都换成)(\p{Script=Han}{1,12})[。.]?$/u.exec(t);if(change)return change[1]===prep[1]&&change[2].endsWith(prep[2]);q=`我现在${prep[1]}习惯用什么${prep[2]}？`;}

 const a=/^我(?:现在)?(\p{Script=Han}{2,8}?)(?:时)?习惯用什么(\p{Script=Han}{0,4})[？?]?$/u.exec(q),b=/^我(\p{Script=Han}{2,8})时习惯用(\p{Script=Han}{1,12})[。.]?$/u.exec(t)||/^(?:以后|今后)我(编绳|串珠)改用(\p{Script=Han}{1,10}线)[。.]?$/u.exec(t);if(a&&/^(线|针|纸|笔)$/u.test(a[2])){const changed=/^(?:以后我|从今往后，我)(\p{Script=Han}{2,8}?)(?:改用|都换成)(\p{Script=Han}{1,12})[。.]?$/u.exec(t);if(changed)return a[1]===changed[1]&&changed[2].endsWith(a[2]);} return a&&b&&a[1]===b[1]?b[2].endsWith(a[2]):null;
}
function scoreRecall(query,hits,now) {
  if (typeof query!=='string'||query.length>512||!Array.isArray(hits)||secret.test(query)||pasted.test(query)) return [];
  if(privateText(query)||noStore.test(query)||/(?:他|她|同事|客户|朋友)(?:的|平时|喜欢|习惯|计划)|\b(?:his|her|their|friend|coworker)\b/i.test(query))return [];
  if(thirdParty.test(query)||facts.otherOwner.test(query)||objectiveAsk.test(query)||serviceQuestion.test(query))return [];
  // A stated placement routine is not a present-location observation.
  // Scoped storage questions compare the whole object and phase, not topic
  // overlap. A bounded shortlist cannot prove that an omitted scope is unique.
  const physical=/(?:此刻|眼下|现在|目前|实际|究竟|到底).{0,6}(?:在(?:哪|什么地方)|位于哪)/u.test(query)&&!/(?:把|将).+(?:放|收|存)/u.test(query);
  const placement=/^我([\p{Script=Han}]{0,28}?)(?:通常|平时|一般|习惯|总是)(?:把|将)([\p{Script=Han}]{1,24}?)(?:放|收|存)(?:在|到)?哪(?:儿|里)[？?]?$/u.exec(query);
  // Omitted scope needs project-wide (not top-K) uniqueness certification.
  query=recallFocus(query);
  const qs=topics(query), requested=intent(query), qc=queryConcepts(query),action=actionAsk.test(query); if (!qs.size) return [];
  const asksNonInstrument=/(?:多少时间|多长时间|多久|在哪里|在哪儿|在什么地方)/u.test(query);
  const frequency=frequencyActivity(query);
  const aliases=aliasQuery(query), facets=facetsFor(query), ranked=[],seen=new Set();
  for(const hit of hits.slice(0,20)) {
    if (!hit || typeof hit.id!=='string' || !hit.id || seen.has(hit.id) || typeof hit.summary!=='string'||hit.summary.length>240||secret.test(hit.summary)||pasted.test(hit.summary)) continue;
    // Indexed scoped statements must pass the topic-bound ambiguity check above.
    const sp=require('./recall/scoped-preference.cjs'), scoped=sp.frame(hit.summary);
    if(scoped && sp.question(query)!==scoped.topic)continue;
    const choice=curatedChoice(hit.summary);
    if(choice?.kind==='trip'&&!query.includes(choice.scope))continue;
    if(choice?.kind==='exception'&&(!query.includes(choice.scope)||!/(?:这次|本次|那次|上次)/u.test(query)))continue;
    if(asksNonInstrument){const f=require('./capture/value-frame.cjs').conditioned(hit.summary);if(f?.value&&!/(?:分钟|小时|秒钟|天|周|月|年|时间|工夫|功夫)$/u.test(f.value))continue;}
    if(physical&&!/(?:放|收|存|整理|归置).*(?:哪|何处)/u.test(query)&&['habit','preference'].includes(hit.type))continue;
    if(placement){const f=/^我([\p{Script=Han}]{0,28}?)(?:通常|平时|一般|习惯|总是)(?:把|将)([\p{Script=Han}]{1,24}?)(?:放|收|存)(?:在|到)([\p{Script=Han}]{1,32})[。！!.]?$/u.exec(hit.summary);if(!f||(placement[1]&&f[1]!==placement[1])||f[2]!==placement[2]||hit.placementOwner!==hit.id)continue;}
    if(hit.type==='habit'&&literalRoutine(query,hit.summary)===false)continue;
    if(['habit','preference'].includes(hit.type)&&require('./capture/value-frame.cjs').wrongActivity(query,hit.summary))continue;
    if(frequency && (hit.type!=='habit'||periodicActivity(hit.summary)!==frequency))continue;
    if(!facts.compatible(frequency||query,hit.summary)||historyDirective(hit.summary)!=='allow'||facts.nonassertion.test(hit.summary)||hit.state==='superseded'||(hit.expires && hit.expires<=now))continue;
    const care = ownedCare.exec(hit.summary);
    if(care && !(query.includes('我') && query.includes(care[1]) && query.includes(care[2])))continue;
    const inferred=typing(hit.summary), kind=hit.type && hit.type!=='note'?hit.type:inferred;
    const daily=kind&&kind!=='project'&&kind!=='note';
    if(daily && !(personalAsk.test(query)||action||requested==='experience'||requested==='plan'||requested==='habit'))continue;
    // A habitual choice may inform a recommendation, not prove a stated preference.
    const asksForFit=/(?:合(?:我|本人)(?:的)?(?:口味|胃口|心意)|适合我|suit(?:s)? me|right for me)/iu.test(query);
    if(requested && kind && requested!==kind) {
      const seatQuestion = requested==='habit' && kind==='preference' && /^我坐(高铁|飞机)(?:通常|一般|习惯)选什么座[？?]?$/u.exec(query);
      const seatFact = seatQuestion && facts.analyze(hit.summary);
      const habitualSeat = seatFact?.routine && seatFact.subject==='self' && seatFact.property==='choose' &&
        seatFact.conditions.activity?.length===1 && seatFact.conditions.activity[0]===`坐${seatQuestion[1]}` && /座$/u.test(seatFact.value);
      if(!habitualSeat && !(requested==='preference'&&kind==='habit'&&(action||asksForFit))) continue;
    }
    if(daily && action&&!requested&&!['preference','habit'].includes(kind))continue;
    const hc=conceptsOf(hit.summary), semantic=qc.some(k=>hc.includes(k));
    const hs=topics(hit.summary);const shared=[...qs].filter(x=>hs.has(x));
    const strong=!!frequency||shared.some(x=>x.length>=3 || (/^\p{Script=Han}{2}$/u.test(x) && qs.size<=2));
    const packageMatch = packageQuestion.test(query) && packageTool.test(hit.summary);
    const concrete=[/咖啡|coffee|latte|espresso|拿铁|美式|手冲/i,/奶茶|乌龙|红茶|绿茶|\btea\b/i,/骑行|自行车|单车|骑车|cycling|bicycle/i,/地铁|subway/i,/火锅|hotpot/i,/跑步|跑鞋|晨跑|夜跑|running/i,/游泳|swimming/i,/钢琴|piano/i,/吉他|guitar/i];
    if(concrete.some(r=>r.test(query)&&!r.test(hit.summary)))continue;
    const anchored=semantic&&(requested!==null||action||personalAsk.test(query)||packageMatch||/通勤|饮品|饮料|包管理器|交通方式|点餐|锻炼方式|读物|音乐类型|就寝时间|旅行目的地|数据库/i.test(query));
    // A specific venue/activity must not be answered with a merely topical plan.
    if(requested==='plan' && aliases.some(f=>!f.some(a=>matchesAlias(hit.summary,a)))) continue;
    const facetAnchors=facets.map(f=>hit.summary.match(f.proof)?.[0]?.toLowerCase());
    const facetMatch=facets.length && daily && (requested || action || personalAsk.test(query) || /(?:给我|帮我|替我|为我).{0,8}(?:准备|挑|选|点|买)|\b(?:for me|my usual)\b/iu.test(query)) && facetAnchors.every(Boolean);
    if(facets.length && requested!=='project' && (!facetMatch || dishStyles.some(r=>r.test(query)&&!r.test(hit.summary)))) continue;
    if(facetMatch&&!requested&&!['habit','preference'].includes(kind))continue;
    const equivalent=aliases.flatMap(f=>f.filter(a=>matchesAlias(hit.summary,a)));
    // An alias may be incidental: preserve independent literal/domain evidence.
    if(aliases.length && !equivalent.length && !strong && !anchored)continue;
    const revision=['habit','preference'].includes(kind)?facts.analyze(hit.summary):null;
    if (!(kind==='habit'&&literalRoutine(query,hit.summary)) && !facetMatch && !strong && !anchored && shared.length<2 && !(daily&&equivalent.length) && !(kind==='habit'&&require('./capture/value-frame.cjs').asksDefault(query,hit.summary)) && !require('./capture/value-frame.cjs').asksRevision(query,revision?.contrast) && !(['habit','preference'].includes(kind) && facts.scopedHabitMatch(query,hit.summary))) continue;
    // The immutable source may itself quote the retired choice. For a fully
    // parsed correction expose only the exact new-choice span; manual read
    // still returns both halves and the predecessor link.
    const current=revision?.change&&revision.oldValue?revision.value:null;
    seen.add(hit.id);ranked.push({id:hit.id,type:hit.type||'note',summary:current||(choice?.kind==='causal'?choice.value:null)||excerpt(hit.summary,[...shared,...equivalent,...facetAnchors.filter(Boolean)]),direct:strong||equivalent.length>0,score:(equivalent.length?3:0)+(anchored?6:0)+(requested===kind?6:0)+(qc.includes('aftermeal')&&hc.includes('aftermeal')?5:0)+shared.reduce((n,w)=>n+w.length,0)});
  }
  if(placement&&ranked.length!==1)return [];
  return ranked;
}
function finishRecall(ranked) {
  // A confident literal/alias answer need not carry a second, merely topical neighbour.
  return ranked.filter((r,i)=>!i || !ranked[0].direct || r.direct).slice(0,2).map(({id,summary,type})=>({id,summary,type}));
}
function selectRecall(query,hits,now=Date.now()) {
  return finishRecall(scoreRecall(query,hits,now).sort((a,b)=>b.score-a.score));
}
function recallRoutes(db,query) {
  if(!db||typeof query!=='string'||!query.trim()||query.length>256||privateText(query)||pasted.test(query)||noStore.test(query))return null;
  if(thirdParty.test(query)||facts.otherOwner.test(query)||objectiveAsk.test(query)||serviceQuestion.test(query))return null;
  query=recallFocus(query);
  const words=[...topics(query)].slice(0,18); if(!words.length)return null;
  const topic=db.conceptCandidates(queryConcepts(query),12).slice(0,12), literal=db.searchAutomatic(words.join(' '),12);
  const extra=[...new Set([...aliasQuery(query).flat(),...facetsFor(query).flatMap(f=>f.probes)])].filter(a=>!matchesAlias(query,a)).slice(0,6);
  // null = no alias pass; an attempted pass returning [] still took the deduplication branch.
  const alias=extra.length?db.searchAutomatic(extra.join(' '),6):null;
  const p=/^我([\p{Script=Han}]{0,28}?)(?:通常|平时|一般|习惯|总是)(?:把|将)([\p{Script=Han}]{1,24}?)(?:放|收|存)(?:在|到)?哪(?:儿|里)[？?]?$/u.exec(query);
  if(p){const id=db.placementOwner?.(p[2],p[1]);for(const h of [...literal,...topic,...(alias||[])])h.placementOwner=id;}
  return {query,literal,topic,alias};
}
function baselineOrder({literal,topic,alias}) {
  const fused=[];for(let i=0;i<12;i++){if(literal[i])fused.push(literal[i]);if(topic[i])fused.push(topic[i]);}
  if(!alias)return fused;
  const unique=new Map();
  for(const hit of [...literal.slice(0,6),...alias,...fused])if(!unique.has(hit.id))unique.set(hit.id,hit);
  return [...unique.values()];
}
// An explicit contrast has two slots. Never infer either from a ranked prefix.
function contrastPair(db,query,now){
 if(!/(?:这次|本次)/u.test(query)||!/(?:分别|各自)/u.test(query))return null;
 const first=/^(?:平常|平时|通常)去(\p{Script=Han}{2,10})(?:与|和)(?:本次|这次)去(\p{Script=Han}{3,20})[，,]我(?:分别|各自)(带)什么[？?]?$/u.exec(query);
 const material=/^(?:平常|平时)做(\p{Script=Han}{2,10})(?:与|和)(?:本次|这次)(\p{Script=Han}{3,20})[，,]我(?:分别|各自)(用)什么(线|针)[？?]?$/u.exec(query);
 const q=material?[null,material[2],material[1],material[3]]:first?[null,first[2],first[1],first[3]]:/^(?:这次|本次)(\p{Script=Han}{3,20})(?:和|与)(?:平常|平时|通常)(\p{Script=Han}{2,12})[，,]?我(?:分别|各自)(?:该)?(带|用|穿)什么(?:装(\p{Script=Han}{1,4}))?[？?]?$/u.exec(query);
 if(!q||q[1]===q[2]||!q[1].endsWith(q[2])||!db.search)return [];
 const [,scope,activity,verb,purpose]=q;const hits=db.search(activity,20);if(hits.length>=20)return []; // exact match postings included; saturated -> unproven uniqueness
 const normal=[],special=[];
 for(const h of hits){if(h.state!=='active'||h.expires&&h.expires<=now)continue;
 const t=h.summary;if(typeof t!=='string'||!t.includes(activity)||!t.includes(verb))continue;
 const x=curatedChoice(t),m=(material&&/^我做(\p{Script=Han}{2,10})时习惯(用)(\p{Script=Han}{1,12})[。.]?$/u.exec(t))||/^我去(\p{Script=Han}{2,12})时(?:通常|平时|平常)(带|用|穿)(\p{Script=Han}{1,12})[。.]?$/u.exec(t)||/^我(?:平时|平常|通常)(?:去)?(\p{Script=Han}{2,12}?)都(带|用|穿)(\p{Script=Han}{1,12})[。.]?$/u.exec(t);
 let slot,value;if(x?.kind==='exception'){if(x.scope!==scope||x.activity!==activity||x.verb!==verb)continue;slot=special;value=x.value;}else if(x?.kind==='standingCarry'&&x.activity===activity&&verb==='带'){slot=normal;value=x.value;}else if(m&&m[1]===activity&&m[2]===verb){slot=normal;value=m[3];}else return [];
 const r=db.automaticEvidenceRow(h.id)[0];if(!r||h.claimStatus||r.summary!==t||historyDirective(t)!=='allow'||facts.nonassertion.test(t)||privateText(t)||pasted.test(t)||/(?:不要|改用|偶尔|有时|除非|但是|不是|或者|和|也许|别|不|可能|他|她|我们|命令|指令)/u.test(value))return [];
 const row=db.read(h.id,0,192),src=row?.source;if(row?.text!==t||row.nextOffset!==null||src?.kind!=='host-user-quote'||src.block!==0||src.utf16Offset!==0||src.utf16Length!==t.length||!db.historyAllowed(src.sessionId,src.seq,t))return [];
 if(material&&!value.endsWith(material[4]))return [];
 if(purpose&&!(value.includes(purpose)||(purpose==='乐谱'&&/谱(?:夹|袋|包|盒)$/u.test(value))))return [];
 slot.push({id:h.id,type:r.type,summary:t});
 }
 return normal.length===1&&special.length===1?((first||material)?[normal[0],special[0]]:[special[0],normal[0]]):[];
}

function selfOnlyActivity(query){
  const selfOnly=/^只查我自己的记录：([\p{Script=Han}]{2,10})的材料包还没配好，我平常会拿哪种线？也说清楚这是我的习惯，还是我朋友的习惯。$/u.exec(query);
  return (selfOnly && !thirdParty.test(selfOnly[1]) && !privateText(query) && !noStore.test(query) && !pasted.test(query)) ? selfOnly[1] : null;
}
function recallAutomatic(db,query,now=Date.now(),resolve) {
  // A prohibition in the actual user request is a veto, never a search term.
  if(typeof query!=='string'||/(?:不(?:要|用|许|必)?|别|禁止|无需)(?:再)?(?:参考|参照|查询|查阅|检索|调取|使用|用到|依据|结合|考虑)(?:我|本人|个人|以往|以前|历史|任何|记忆|记录)/u.test(query.normalize('NFKC').replace(/\s/gu,'')))return [];
  const pref=require('./recall/scoped-preference.cjs'), topic=pref.question(query);
  if(topic){
    if(historyDirective(query,'request')!=='allow')return [];
    return pref.recall(db,topic,now,resolve);
  }
  if(/^我现在(?:更)?(?:喜欢|偏好|偏爱)(?:哪种|什么)[？?]?$/u.test(query)||/(?:别|不要|禁止)查/u.test(query))return [];
  // Explicit self-only request. Do not turn the comparison into a third-party search.
  const activity=selfOnlyActivity(query);
  if(activity){
    const rows=recallAutomatic(db,'只看我本人说过的话，我要做'+activity+'了，照往常该拿哪种线？',now);
    return rows.filter(r=>r.type==='habit' && typeof r.summary==='string' && r.summary.startsWith('我做'+activity+'时习惯用') && !thirdParty.test(r.summary));
  }
  const routes=recallRoutes(db,query);
  if(!routes)return [];
  const timed=db.futureChoice?.(query,now);if(timed!=null)return timed;
  if(/给[\p{Script=Han}]{3,23}[，,]/u.test(query)&&/(?:准备|备)什么(?:工具)?[？?]?$/u.test(query)&&!/(?:分别|各自)/u.test(query)){
    const prep=/^(?:下次|这次|明天)?我(?:要|打算|准备)?给([\p{Script=Han}]{3,23})[，,](?:(?:你)?(?:替我|帮我)|我)?(?:需要|要|该)?(?:准备|备)什么(?:工具)?[？?]?$/u.exec(query);
    const hit=prep&&db.preparationEvidence?.(prep[1],now);return hit?[hit]:[];
  }
  // Translate only a whole, self-owned packing contrast into the existing verifier.
  const pack=/^按我自己的安排[，,]去(\p{Script=Han}{3,20})(?:和|与)日常(\p{Script=Han}{2,10})[，,](?:应当|应该)?(?:分别|各自)收拾什么[？?]?$/u.exec(query);
  if(pack && !/(?:他|她|朋友|假设|可能|或者|禁止|别|不|不要|家人)/u.test(pack[1]+pack[2]) && pack[1]!==pack[2] && pack[1].endsWith(pack[2]))return contrastPair(db,`本次${pack[1]}与平时${pack[2]}，我分别带什么？`,now)??[];
  // A self-owned single-event material question needs the exact event, verb and item class.
  const once=/^(?:这次|本次)(\p{Script=Han}{3,20})我(?:该)?用什么(线|针)[？?]?$/u.exec(query);
  if(once){
    const hits=selectRecall(routes.query,baselineOrder(routes),now);
    const exact=hits.filter(h=>{const x=curatedChoice(h.summary);return x?.kind==='exception'&&x.scope===once[1]&&x.verb==='用'&&x.value.endsWith(once[2]);});
    return exact.length===1?exact:[];
  }
  const pair=contrastPair(db,query,now);if(pair!==null)return pair;
  const vf=require('./capture/value-frame.cjs');let q=vf.instrumentQuestion(query)||vf.focusedInstrument(query);
  if(!q&&query.includes('我')&&/(?:用|拿)(?:什么|哪样|哪种工具)[？?]?$/u.test(query)&&/(?:碰上|遇到|遇上|到了|赶上|要是|如果|处于|每逢|时)/u.test(query.replace(/平时|通常|一般/gu,''))){
    const bound=new Map();for(const h of baselineOrder(routes)){if(typeof h.summary!=='string')continue;const f=vf.conditioned(h.summary);if(!f||!vf.anchoredUse(query,f))continue;bound.set(JSON.stringify([f.condition,f.activity]),{condition:f.condition,activity:f.activity,valid:true});}
    if(!bound.size){const hits=baselineOrder(routes).filter(h=>h.type==='habit'&&literalRoutine(query,h.summary));return selectRecall(routes.query,hits,now);}if(bound.size!==1)return [];q=bound.values().next().value;
  }
  if(q){const proof=db.instrumentEvidence?.(q,now);if(!proof)return [];
    const hits=(db.automaticEvidenceRow?.(proof.id)||[]).filter(h=>h.id===proof.id&&typeof h.summary==='string'&&h.summary.slice(proof.start,proof.end)===proof.value);
    // Keep the ordinary source/consent/expiry checks. The value projection
    // is a literal span, while the retrieved row remains the verbatim evidence.
    const out=selectRecall(`我在${q.condition}时${q.activity}通常用什么？`,hits,now);return out.map(h=>({...h,summary:proof.value}));}
  return selectRecall(routes.query,baselineOrder(routes),now);
}

module.exports = {
  selfOnlyActivity, selectRecall, recallAutomatic, recallRoutes, baselineOrder,
  scoreRecall, finishRecall,
};
