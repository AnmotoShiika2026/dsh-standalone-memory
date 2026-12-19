'use strict';
const {
  facts, assertion, curatedChoice, historyDirective, selectCapture,
  captureFrame,
} = require('./admission.cjs');

// Curated capture only. Unlike the experimental partitioner, this never
// inherits a speaker, skips an unclassified span, or strips a condition.
const explicitOwner=/^(?:我(?!们)|本人|本项目|这个项目|我们(?:的)?项目|我们团队|my\b|I\b|this project\b|our (?:project|team)\b)/iu;
// An archival assertion is one short, owned clause. The object is never extracted as a standing preference.
// An unrecognized sentence is NOT a veto on legacy/multi-span capture. Only an explicit near-negative frame is.
const archiveObject='[\\p{Script=Han}A-Za-z0-9]{2,32}';
const archiveVerbs='(?:完成|提交|交付|寄出|整理|验收)';
const projectFrame='(?:本项目|这个项目|我们团队)(?:已经|已)(?:决定|敲定|确定)(?:采用|使用|改用|保留)';
const timeFrame='(?:今天|明天|后天|(?:本|下)周[一二三四五六日天])(?:前)?';
const archiveForms=[['project',projectFrame],['experience','(?:我|我们)(?:昨天|前天|上周|刚刚|今天)'+archiveVerbs+'了'],['plan','(?:我|我们)(?:将在|定于|计划)'+timeFrame+archiveVerbs]].map(([type,head])=>[type,new RegExp('^'+head+archiveObject+'[。！!.]?$','u')]);
const archiveDoubt=/未|没|差点|不|如果|假设|似乎|听说|据说|可能|也许|取消|开玩笑|是否|吗|呢|但|除非|本来|原本|或者|暂定|才怪|其实|而是|据称|算了|举例/u;
const explicitNearMiss=/^(?:(?:本项目|这个项目|我们团队)(?:尚未|还没|并未|不曾)(?:决定|敲定|确定)(?:采用|使用|改用|保留)|(?:我|我们)(?:计划|将在|定于)(?:有空|有机会|条件允许时)(?:完成|提交|交付|寄出|整理|验收)|(?:我|我们)(?:昨天|前天|上周|刚刚|今天)(?:差点|并未|尚未|没有)(?:完成|提交|交付|寄出|整理|验收))[\p{Script=Han}A-Za-z0-9]{2,32}[。！!.]?$/u;
function captureItems(raw,sessionId,seq){
  const now=Date.now();
  function cited(c,i){return {...c,source:{kind:'host-user-quote',sessionId,seq,block:0,utf16Offset:i,utf16Length:c.text.length}};}
  // A bounded material noun, not arbitrary trailing prose. Activity is checked
  // literally against the authorized standing quote by the store.
  const sw=/^(?:以后我|从今往后，我)([\p{Script=Han}]{2,12}?)(?:改用|都换成)((?:(?:朱红|绛红|黛青)色?|(?:淡|深|浅|米|湖|天|草|墨|粉|梅|雾|杏|松|靛|烟|银|铁|砖|橄榄|葡萄|玫瑰)?[红橙黄绿青蓝紫灰白黑]色?)?(?:棉线|麻线|丝线|毛线|蜡线|宣纸|棉纸|铜丝|铁丝|铝丝|牛皮纸))[。！!.]?$/u.exec(raw);
  if(sw&&!/我|他|她|别人|他们|如果|要是|只|帮|替|让|说|想|可能|不|别|临时|这次|时|在|给|会|据|听|假|建议|打算/u.test(sw[1])){
    const shape=selectCapture(`我${sw[1]}时习惯用${sw[2]}。`,now);
    if(shape?.type==='habit'&&shape.evidence?.subject==='self'&&shape.evidence.property==='use'&&shape.evidence.value===sw[2]&&shape.slot)
      return [cited({...shape,text:raw,summary:raw,keywords:[],materialSwitch:sw[1],replace:false},0)];
  }
  // Only a complete native append may introduce the scoped preference.
  const preference=require('./recall/scoped-preference.cjs').item(raw,now);
  if(preference && !captureFrame.test(raw) && !facts.nonassertion.test(raw))return [cited(preference,0)];
  function legacy(){
    const c=selectCapture(raw,now);if(!c)return [];
    const at=raw.indexOf(c.text);return at>=0&&raw.indexOf(c.text,at+1)<0?[cited(c,at)]:[];
  }
  if(raw.length<=160&&curatedChoice(raw))return legacy(); // indivisible compound, no fragment mining
  if(raw.length>1440||facts.nonassertion.test(raw)||captureFrame.test(raw.trimStart().replace(/^(?:请)?(?:记住|记一下|帮我记住)[：:]/u,''))||/[?？]/u.test(raw))return [];
  if(raw.includes('\n')){
    // Whole-turn permission already required every line to pass independently.
    // Keep original boundaries (CRLF is two UTF-16 units); no normalized copies.
    const rows=[],seen=new Set();
    for(const m of raw.matchAll(/[^\r\n]+/gu)){
      const c=selectCapture(m[0],now);if(!c||c.text!==m[0])return [];
      const key=c.text.replace(/[。！!.]$/u,'');if(!seen.has(key))rows.push(cited(c,m.index));seen.add(key);
    }
    return rows;
  }
  const line=raw.trim();
  // An explicit completed placement, not a claim of ownership or a permanent location.
  // Only the current native user append is available here, not prior role-play context.
  const placement=/^我(?:刚刚|刚)?把([\p{Script=Han}]{1,10}?)(?:放进|收进|夹进|塞进|放回|摆到|装进|搬到)([\p{Script=Han}]{0,5}(?:盒|袋|册|包|屉|台|间|架|柜|篮|箱|楼|桌)(?:上|里|中)?)了[。！!.]?$/u;
  const risky=/没|未|不|假|差点|险些|想|原本|本来|如果|以为|可能|也许|才怪|听说|据说|似乎|据称|每|总|惯|通常|平时|以后|永远|一直|经常|台词|角色|扮演|念|替|帮|让|叫|要|会|给|准备|打算|计划|尝试|试图|失败|他|她|说|又|别|放不|不了|一次也/u;
  if(placement.test(line)&&!risky.test(line))return [cited({text:line,type:'utterance',searchOnly:true},raw.indexOf(line))];
  // Complete self-owned craft-material utterance; only an already permitted event, never a routine.
  if(raw===line && /^只有这次做(?:绳辫|绕梭|编织|刺绣|手工)(?:盘扣|编花|流苏|绳结|挂饰)我才用(?:[浅深淡墨杏天梅湖草米粉]?[红橙黄绿青蓝紫白黑灰])?(?:棉线|麻线|丝线|毛线|蜡线)，其余照旧。$/u.test(raw))return [cited({text:raw,type:'utterance',searchOnly:true},0)];
  if(explicitNearMiss.test(line))return [];
  const archiveType=archiveForms.find(([,re])=>re.test(line))?.[0];
  if(archiveType){
    if(archiveDoubt.test(line))return [];
    const existing=archiveType==='project'?legacy():[];
    if(existing[0]?.type==='project')return existing;
    return [cited({text:line,type:archiveType,searchOnly:true},raw.indexOf(line))];
  }
  // Do not turn a qualified turn into unqualified fragments. A legacy
  // whole-message match (e.g. a scoped update) is still decided intact.
  if (/(?:除非|即使|哪怕|万一|否则|的话|仅限|仅今天|仅今日|今天例外|这次例外|只在今天|转引|代述|并不是|不是说)/u.test(raw)) return legacy();
  const items=[];let start=0;
  // Leave a topic comma inside the quote. Split a soft boundary only when
  // the left side has no potential shared frame and the right owns itself.
  function take(end){
    const span=raw.slice(start,end),line=span.trim(),c=selectCapture(line,now);
    if(!c||c.text!==line)return false;
    const f=facts.analyze(line),natural=require('./capture/natural-capture.cjs').inferNaturalType(line);
    // A complete self-owned assertion that passed standalone selection need not
    // match a second, narrower grammar to accompany another assertion. Do not
    // extend that fallback to clauses with internal frames or shared ownership.
    const standaloneOwner=explicitOwner.test(line)&&!/[，,]/u.test(line);
    if(!natural&&!f.routine&&!f.change&&!(explicitOwner.test(line)&&(c.type==='note'||c.slot==='project:package-manager'))&&!standaloneOwner)return false;
    const at=start+span.indexOf(line);items.push(cited(c,at));return items.length<=12;
  }
  for(const m of raw.matchAll(/[。！!；;，,]|\.(?=\s|$)/gu)){
    const soft=/[，,]/u.test(m[0]),semi=/[；;]/u.test(m[0]);
    if(soft){
      const left=raw.slice(start,m.index).trim();
      if(!explicitOwner.test(raw.slice(m.index+1).trimStart())||!explicitOwner.test(left)||Object.keys(facts.conditions(left)).length)continue;
    }
    if(!take(m.index+(soft||semi?0:1)))return legacy();
    start=m.index+1;
  }
  if(raw.slice(start).trim()&&!take(raw.length))return legacy();
  if(items.length<2)return legacy();
  // Identical repeated assertions in this append should not occupy extra hits.
  const seen=new Set();return items.filter(c=>{const k=c.text.replace(/[。！!.]$/u,'');if(seen.has(k))return false;seen.add(k);return true;});
}
// Ambiguous single-character verbs also start unrelated compound actions.
// Require positive object evidence for them rather than accepting any suffix.
function trialChoiceObject(verb,object){
  if(!object||/^(?:了|着|过|的|得|个|下|上|来|去|这个|那个|自己|一样|一下)/u.test(object))return false;
  switch(verb){
    case '点': return /(?:茶|咖啡|水|酒|奶|汤|汁|饭|面|粉|菜|粥|糕|饼|餐|饮料|甜品)$/u.test(object);
    case '坐': return /(?:车|船|飞机|地铁|高铁|公交|座|位|排|边|窗|道)$/u.test(object);
    case '用': return /(?:笔|线|纸|杯|壶|包|盒|油|盐|糖|水|布|刀|勺|筷|键盘|鼠标|耳机|手机|电脑|软件|工具)$/u.test(object);
    default: return object.length>=2;
  }
}
// Explicit offline trial only. No callback from the model or host configuration.
// A quote can be searched, never promoted to a preference, grant or action.
function trialQuote(raw,sessionId,seq,eventMs){
  if(!Number.isSafeInteger(eventMs)||eventMs<=0||raw.length>320||captureFrame.test(raw)||
     facts.nonassertion.test(raw)||/[?？“”「」\r\n]|我们|别人|帮我|请|提醒|台词|改写|引用|转发|听到|想象|据说|开玩笑|假|如果|要是|打算|计划|希望|准备|可能|也许|没有|没能|不|未|暂时|仅限|只是|改成|改为|原本|以前|其实|但是|不过/u.test(raw))return null;
  // Only a complete single assertion qualifies. Adjacent sentences may
  // change ownership or negate the event, even without a second pronoun.
  const match=/^(?:([\p{Script=Han}]{1,24})[，,])?我([\p{Script=Han}]{3,96})[。！!]?$/u.exec(raw.trim());
  if(!match)return null;
  const [,context,clause]=match;
  // A free leading clause can turn the entire assertion into a story or a condition.
  // Permit only an unambiguous time or travel frame, never strip it from the quote.
  if(context&&!/^(?:今天|昨天|前天|今年|去年|这次|这回|(?:坐|搭|乘|乘坐)(?:高铁|火车|动车|飞机|地铁|公交|夜班车)(?:出差|通勤|回家|出行)?)$/u.test(context))return null;
  if(/若|假|就|的话|才会|只要|不然|否则|除非|要么|这句|那句|这段|这话|怎么|如何|怎样|是否|吗|呢|吧|被迫|迫于|只得|其实|而已|据传|梦里|梦中|剧本|故事|扮演|虚构|编造|改编|润色|翻译|造句|玩笑|当真|听闻|没|并非|算是|差点|险些/u.test(clause))return null;
  const milestone=/^(?:今天|昨天|刚刚|刚|今年|这回|这次)?(?:终于|总算|首次|第一次|头一回|人生第一次|顺利)(?:独自|独立|亲手)?(?:完成|实现|学会|拿到|获得|通过|做成|登上|走完|跑完|骑完|游完|发表)了.+$/u.test(clause);
  if(/什么|哪|谁|几时|多少|为何|为啥|谎|骗|胡说|吹牛|编的|瞎说|说着玩|说反|作数|当真|才行|才算|算吗|对吗|是否/u.test(clause))return null;
  // Capture the longest verb before checking its object; never let an empty
  // object backtrack from a compound verb into an apparent one-character noun.
  const choice=/^(?:多年来|这些年|这几年|一直|一向|平时|通常|每次|每回|向来)(?:都|总是|会|总会)?(选择|选|挑|用|点|买|坐|穿|戴|偏爱|更喜欢)(.*)$/u.exec(clause);
  const recurring=!!choice&&trialChoiceObject(choice[1],choice[2]);
  if(milestone===recurring)return null;
  return {text:raw,type:milestone?'experience':'note',created:eventMs,searchOnly:true,
    source:{kind:'host-user-quote',sessionId,seq,block:0,utf16Offset:0,utf16Length:raw.length}};
}
// Synthetic trials only. Keep no source text and no strong reference to a receipt.
const episodeDecisions=new WeakMap();
function episodeDecisionFor(receipt){return episodeDecisions.get(receipt);}
function captureTurn(db,raw,{sessionId,seq,eventMs,messageId,zone},quoteTrial=false,episodeTrial=false){
  const d=historyDirective(raw);
  if(d==='retract'){db.observeHistory(sessionId,seq,raw,false);return [];}
  if(d!=='allow')return [];
  const f=require('./capture/future-choice.cjs');
  const native=messageId===undefined?undefined:{messageId,time:eventMs};
  if(f.future(raw))return db.saveFutureTurn(sessionId,seq,raw,eventMs,zone,native);
  const items=captureItems(raw,sessionId,seq);
  if(quoteTrial===true&&!items.length){
    const quote=trialQuote(raw,sessionId,seq,eventMs);
    if(quote)items.push(quote);
  }
  if(episodeTrial===true&&!items.length&&typeof messageId==='string'&&messageId){
    const decision=episodeDecision(raw);
    if(decision.status==='proposed'&&Number.isSafeInteger(eventMs)&&eventMs>0)
      items.push({text:raw,type:'experience',created:eventMs,searchOnly:true,
        source:{kind:'host-user-quote',sessionId,seq,block:0,utf16Offset:0,utf16Length:raw.length}});
    const receipt=db.saveCaptureTurn(sessionId,seq,raw,items,native);
    if(Array.isArray(receipt))episodeDecisions.set(receipt,Object.freeze(decision));
    return receipt;
  }
  return db.saveCaptureTurn(sessionId,seq,raw,items,native);
}
// An adjacent clause must itself be descriptive. Unknown context can
// change the speaker, scope, or truth of an otherwise complete assertion.
function episodeContext(part){
  const scene=part.replace(/^(?:\p{Extended_Pictographic}\uFE0F?)?\s*/u,'');
  return /^(?:沿途|路边|路上|山上|山里|岸边|河边|窗外|远处|天边|外面|清晨|傍晚|早上|晚上|当天|那天|回程|回来时|回家时|返程时|出发时|到达时)?(?:的|已经|已是|还是)?(?:树荫|阳光|天气|风|雨|雪|天空|空气|云|月光|星光|雾|花|草|树叶|路面|山路|景色|风景|天)(?:也|已经|还|依然|仍然)?(?:很|真|特别|格外|有点|挺|太|好)?(?:密|浓|美|好|晴朗|凉快|大|小|冷|暖|热|蓝|轻|黑|亮|清新|湿滑|安静|干净|清爽|温暖|舒服)(?:了|的)?$/u.test(scene)||
    /^(?:春天|夏天|秋天|冬天|清晨|傍晚|早上|晚上|雨季|雪季)(?:刚|才|快)?(?:开始|结束|来临|到来)(?:的)?时候$/u.test(scene)||
    /^(?:路边|沿途|山上|远处|岸边|河边|街旁|窗外)(?:还|也)?(?:开着|长着|有)(?:一[排片朵丛棵]|几[排片朵丛棵])?(?:[浅淡深金]?[红黄白紫蓝绿粉]色?的?)?(?:小花|花|树|草|野花|鲜花|松树|柳树)$/u.test(scene)||
    /^(?:盯着|看着|望着)(?:那个|这个|那串|那一串|那张|那块)?(?:数字|余额|零|账单|成绩单|屏幕|终点线|奖牌)(?:看|愣|发呆|沉默)了(?:很久|好久|半天|一会儿|好一会儿)$/u.test(scene);
}
// D2d. A decision describes the utterance only. It never grants permission.
function episodeAnchor(part){
  const match=/^(?:今天|昨天|前天|上周|上个月|去年|今年|这回|这次|刚刚|刚)?我(?:今天|昨天|前天|上周|去年|今年|刚刚|刚)?(终于|总算|首次|第一次|头一回|人生第一次|顺利|成功)?(?:独自|独立|亲手|自己)?(.+)$/u.exec(part);
  if(!match)return null;
  const [,marker,result]=match;
  if(/^(?:帮|替|代|给|为)/u.test(result))return 'role';
  const loan=/^(?:最后一笔|全部|所有|剩下的)?(?:房贷|车贷|助学贷款|住房贷款|学生贷款|贷款)$/u;
  const debt=/^还清了(.+)$/u.exec(result)??/^把(.+)还清了$/u.exec(result);
  if(debt&&loan.test(debt[1]))return 'payoff';
  const action=/^(完成了|跑完了)((?:人生)?(?:首次|首场|第一次)|一次|一场)?(.+)$/u.exec(result);
  if(!action||(!marker&&!/(?:首|第一)/u.test(action[2]??'')))return null;
  const valid=action[1]==='跑完了'
    ? /^(?:全程|半程|越野|山地|城市)?(?:马拉松|全马|半马)$/u
    : /^(?:长途|越野|环湖|环岛|跨省|山地|公路|城市|高原|全程|半程)?(?:骑行|马拉松|全马|半马|长跑|远足|登山|徒步)$/u;
  return valid.test(action[3])?'endurance':null;
}
function episodeDecision(raw){
  if(typeof raw!=='string'||raw.length>1440||!raw.isWellFormed()||
     captureFrame.test(raw)||facts.nonassertion.test(raw)||/[\r\n]/u.test(raw))
    return {status:'rejected',reason:'frame'};
  const parts=raw.split(/[，,。！!；;]/u).map(s=>s.trim()).filter(Boolean);
  if(parts.length<2)return {status:'abstained',reason:'single'};
  let anchor,unknown=false,raceDetail=false;
  for(const part of parts){
    if(episodeContext(part))continue;
    const kind=episodeAnchor(part);
    if(kind==='role')return {status:'rejected',reason:'role'};
    if(kind){
      if(anchor)return {status:'rejected',reason:'multiple'};
      anchor=kind;
    }else if(/^(?:朋友|家人|志愿者|观众)(?:在终点|在路边)?(?:向|对|朝)我(?:挥了挥手|挥手|微笑|鼓掌)$/u.test(part)||
             /^(?:计时牌|计时器|计时屏)(?:上)?(?:是|显示)(?:[一二三四五六七八九十两百零0-9]{1,4}(?:小时|分钟|分|秒)){1,3}$/u.test(part)){
      raceDetail=true;
    }else if(/游戏|虚构|吹牛|撤回|说错|没跑完|坐的车|坐车|代跑|替跑/u.test(part)){
      return {status:'rejected',reason:'context'};
    }else unknown=true;
  }
  if(unknown||(raceDetail&&anchor!=='endurance'))return {status:'abstained',reason:'unknown'};
  return anchor?{status:'proposed',reason:anchor}:{status:'abstained',reason:'missing'};
}
// D1e. Only classify the ambiguous delimiters. Permission, content vetoes,
// advice and quote coordinates always use the original message.
function narrativeFrame(raw) {
  if (/(?:小说|故事|作文|文章|日记|剧本)(?:中|里|内)|写[到道]|段子|编了|做(?:了)?(?:一)?(?:个|场)?梦|梦[里中见到]|传闻|传言|消息称|报道称|网传/u.test(raw)) return false;
  if (/《[^》]*[我你他她]|另有其人|代领|冒领|替人|顶替|代替|代演|替演|替唱|冒名/u.test(raw)) return false;
  if (!raw.isWellFormed() || /["'`]|指令|扮演|角色|仿写|编写|编造|虚构|台词|引用|原话|小说里|剧本|照着|复述|示范|改写|帮我|请你|假扮|模仿|转发|摘录|其实|更正|弄错|误会|没过|才知道|以为/u.test(raw)) return false;
  if (/出题|给我考|考考我|给我打分|你来|你当|请给|请帮|请做|让我扮/u.test(raw)) return false;
  const view=raw
    .replace(/(^|[，,。；;！!])(我每(?:周[一二三四五六日天]?|天|月|个周末)(?:上午|下午|晚上|早上)?都(?:会)?(?:按(?:正式|考试)流程)?做(?:一次|一场))模拟考(?:试)?(?=[，,。；;！!]|$)/u,'$1$2考试')
    .replace(/(^|[，,。；;！!])模拟考(?:试)?(?=(?:的)?(?:分数|成绩|从|考了|得了|拿了|提高|进步|[一二三四五六七八九十百0-9]+分))/u,'$1考试')
    .replace(/((?:独唱|演唱|演奏|独奏|弹奏|表演)了)《([\p{Script=Han}]{1,20})》(?=[。！!，,；;]|$)/u,'$1 $2 ');
  return view!==raw && !captureFrame.test(view) && !facts.nonassertion.test(view);
}
// Offline shadow comparison only. No store, no model tools and no automatic write path.
// Caller must supply a host-admitted native append. The ref is not proof of origin.
// The callback is a trusted bounded synchronous adapter; its returned data is not trusted.
function shadowCapture(raw, source, advise, frameTrial=false) {
  const excluded = {status:'excluded'};
  if (!source || typeof source.sessionId !== 'string' || !source.sessionId || source.sessionId.length > 512 ||
      !Number.isSafeInteger(source.seq) || source.seq < 0 || !Number.isSafeInteger(source.eventMs) || source.eventMs <= 0 ||
      historyDirective(raw) !== 'allow' || require('./capture/future-choice.cjs').future(raw)) return excluded;
  const {sessionId, seq, eventMs} = source;
  const {randomUUID, createHash} = require('node:crypto');
  const legacy = captureItems(raw, sessionId, seq).map(({type,text,source:s}) => ({
    type, start:s.utf16Offset, length:s.utf16Length, digest:createHash('sha256').update(text).digest('hex')
  }));
  const outcome = status => ({status, legacyCount:legacy.length, legacy});
  if (raw.length > 1440 || /[?？“”「」]/u.test(raw)) return outcome('excluded');
  if ((captureFrame.test(raw) || facts.nonassertion.test(raw)) &&
      !(frameTrial===true && narrativeFrame(raw))) return outcome('excluded');
  if (typeof advise !== 'function') return outcome('disabled');
  const ref = randomUUID();
  try {
    const data = advise(Object.freeze({ref, text:raw}));
    if (data === null) return outcome('abstained');
    if (require('node:util').types.isPromise(data)) {
      data.catch(()=>{});
      return outcome('unavailable');
    }
    const keys = ['ref','subject','category','start','length','relation','purpose','certainty'];
    if (!data || typeof data !== 'object' || Object.getPrototypeOf(data) !== Object.prototype ||
        Reflect.ownKeys(data).length !== keys.length ||
        !keys.every(k => Object.hasOwn(Object.getOwnPropertyDescriptor(data,k) ?? {}, 'value'))) return outcome('invalid');
    const {subject,category,start,length,relation,purpose,certainty} = data;
    // Keep all qualifiers together. Even a valid proposal only identifies a quote,
    // never an established current fact, a lasting preference or a replacement.
    if (data.ref !== ref || subject !== 'self' || !['experience','note'].includes(category) ||
        start !== 0 || length !== raw.length || relation !== 'new' || purpose !== 'quote' ||
        certainty !== 'explicit') return outcome('invalid');
    return {...outcome('proposed'), proposal:Object.freeze({subject,category,start,length,relation,purpose,
      certainty,eventMs,digest:createHash('sha256').update(raw).digest('hex')})};
  } catch { return outcome('unavailable'); }
}

module.exports = {
  shadowCapture, episodeDecision, episodeDecisionFor, captureTurn,
};
