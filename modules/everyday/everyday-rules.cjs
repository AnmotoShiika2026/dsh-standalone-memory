'use strict';

const weekday={一:'monday',二:'tuesday',三:'wednesday',四:'thursday',五:'friday',六:'saturday',日:'sunday',天:'sunday'};
const NONE=Object.freeze({kind:'none'});
const quote=/[“”‘’「」『』"']/u;
const report=/(?:转述|代转|据说|听说|原话|发来|转发|举例|例如|假设|复述)|(?:^|[，,。！!；;])[^，,。！!；;]{0,8}(?:说|告诉我|让|叫我)(?:[：:]|(?:已经|刚|正在|在)?(?:下班|收工|回家))/u;
const isQuestion=/[？?]|(?:吗|么)(?:[。！!]|$)/u;
const clauseBreak=/[，,。！!；;：:]+/u;
const sentenceBreak=/[。！!；;]+/u;
const clausesOf=text=>text.split(clauseBreak).map(c=>c.trim()).filter(Boolean);

const parcel=/(?:快递|包裹|取件|驿站|代收点|取件柜|[个箱份批]件|(?:拿|取|领)件)/u;
const pickup=/(?:去|顺路|顺便|到[^，,。！!；;]{1,8})?(?:取|拿|领)(?:一下|一趟|上|到)?(?:我(?:的|那)?|这|那)?(?:个|一件|一份|一箱|件)?(?:快递|包裹|件)|(?:取|拿|领)(?:件|一下|一趟|到)|(?:快递|包裹)[^，,。！!；;]{0,8}(?:取|拿|领)|(?:去|顺路|顺便|趁[^，,。！!；;]{1,10})(?:取|拿|领)(?:[了。！!]|$)/u;
const afterWork=/(?:下(?:了|完)?班|收工|散[班工]|收摊|打烊)|(?:从(?:公司|单位|办公室|店里)(?:出来|离开)|离开(?:公司|单位|办公室))/u;
const notHomeward=/(?:不是|没在|没有在|不(?:再|会|打算)?)(?:\s)*(?:在|正)?(?:回家|往家|朝家|回住处|回去|走回家)|(?:去|赶去|正在上)(?:上)?(?:班|晚班|夜班|早班|白班)/u;
const alertPattern=/(?:提醒(?:一下|下)?我|给我(?:留|设|加|做)?(?:个|一个|条|一条)?提醒|别让我忘了|(?:叫|喊)我(?=(?:顺路|顺便)?(?:去|到|[取拿领]|一声)|$)|(?:跟|对)我说(?:一声|一下)|(?:再|到时候|到点|记得|记着|届时)\s*提醒(?:我|(?=$|一下|一声|在|去)))/gu;
const otherDate=/(?:上{1,2}|下{1,2})(?:个)?(?:周|星期|礼拜)|[两一二三四五六七八九十几]个?(?:周|星期|礼拜)(?:以|之)?[前后]|今天|明天|后天|昨天|上个月|下个月|月底/u;
const history=/(?:昨[天晚]|前天|上(?:次|周|回(?=我|[，,。！!；;]|下班|收工|走|是))|那天|以前|平时|曾经|今早|早上|上午|中午|午休)/u;
const parcelStop=/(?:先|暂时|今天|这次|这趟)?(?:别|不(?:再|用|必|要|打算)?)(?:再|替我|帮我|顺路|去)?(?:[取拿领](?:件|快递|包裹|了|$)|查[^，,。！!；;]{0,8}(?:快递|包裹|取件|提醒)|(?:[弹发提]|查看)?(?:取件|快递|包裹)?提醒)|(?:提醒|快递|包裹|取件)[^，,。！!；;]{0,12}(?:先|暂时)(?:别|不要|不用)|(?:包裹|快递|件)[^，,。！!；;]{0,12}(?:被|已经|替我)[^，,。！!；;]{0,8}(?:拿走|取走|领走|取了|拿了|领了)|(?:忘了[取拿领]|[取拿领](?:过|完|到了|了)(?:快递|包裹|件))|(?:^|[，,。！!；;])\s*(?:算了|不用了)(?=[，,。！!；;]|$)/u;
const thirdPerson=/(?:^|[，,。！!；;：:])\s*(?:(?:至于|不过|但|然后|而)\s*)?(?:(?:我(?:的)?|我们(?:的)?)?(?:爸妈|妈妈|爸爸|爸|妈|姐姐?|妹妹?|哥哥?|弟弟?|对象|丈夫|妻子|老公|老婆|家里人|家人|同事|室友|朋友|邻居|孩子|儿子|女儿)|他(?:们)?|她(?:们)?|别人|人家|小[\p{Script=Han}]|阿[\p{Script=Han}])/u;
const delegated=/(?:替|帮|给)(?:他(?:们)?|她(?:们)?|别人|人家|我(?:的)?(?:爸妈|爸|妈|姐|妹|哥|弟|家人|同事|室友|朋友|对象)|[小阿][\p{Script=Han}])(?:去|顺路)?(?:[取拿领]|设|记|提醒)|(?:叫|提醒|通知|告诉)(?:他|她|别人|我(?:的)?(?:爸妈|爸|妈|姐|妹|哥|弟|家人|同事|室友|朋友|对象))(?:\s|去|到|[取拿领]|下班|$)/u;
const ownerStart=/^(?:我(?!的|们)(?=自己|本人|人|刚|已|还|在|正|坐|骑|开|往|朝|走|回|返|下|收|从|离|交|打|刷|这|今|终|总|到|上|搭|步|乘|要|该|得|想|有)|咱自己|本人)/u;
const otherCondition=/(?:等(?:到)?|到|趁|(?:周|星期|礼拜)[一二三四五六日天])(?:我(?:的)?(?:爸妈|爸|妈|姐|妹|哥|弟|家人|同事|室友|朋友|对象)|他(?:们)?|她(?:们)?|别人|人家|[小阿][\p{Script=Han}])(?:真|刚|也|正|正在|先|已经)?(?:下(?:了)?班|收工|回家|到家|往家)/u;
const conditional=/(?:如果|假如|假设|要是|万一|倘若|除非|假装)([^，,。！!；;：:]*)/gu;
// Conditions must describe only the supported trigger, with no residual
// predicate. Merely containing 'after work' doesn't establish equivalence.
const commuteCondition=/^(?:我)?(?:(?:这|本)?(?:周|星期|礼拜)[一二三四五六日天])?(?:我)?(?:下(?:了)?班|收工)(?:后|以后|之后|时|的时候)?(?:在?(?:回家|往家走)(?:的路上|途中)?)?(?:的话)?$/u;

// Flatten punctuation only after establishing that the missing object has
// exactly one possible antecedent. Unknown intervening predicates are not time cues.
function implicitPickup(clauses,{index,part,at,end},crossSentence,text){
  // A leading command can govern a following complement only through a colon.
  // Apply the same single-task check in both directions.
  const forward=!crossSentence && index===0 && /^(?:请)?$/u.test(part.slice(0,at)) &&
    end===part.length && /^[：:]/u.test(text.slice(part.length).trimStart());
  const context=forward ? clauses.slice(1) : [...clauses.slice(0,index),part.slice(0,at)].filter(Boolean);
  const purpose=/^(?:免得|省得|怕)我(?:又|再)?忘(?:了|记)?$/u;
  const early=/^(?:别|不要)在我人?还在(?:公司|单位|办公室)(?:的?时候|时)(?:发|催我)$/u;
  if(!forward && clauses.slice(index+1).some(c=>!purpose.test(c)&&!early.test(c)))return false;
  // Consume a current-week qualifier only as part of a concrete weekday.
  // Conflicting days and other weeks are rejected separately by request().
  const date=/(?:(?:这(?:个)?|本)(?:(?:周|星期|礼拜)的?)?)?(?:周|星期|礼拜)[一二三四五六日天](?:下午|晚上)?/gu;
  const time=/(?:我(?:自己|本人)?|等到?|到|趁|当|刚|才|再|真(?:的)?|已经|开始|动身|出发|正(?:在)?|下(?:了)?班|收工|以后|之后|后|在|的?时候|那会儿?|时|了|回家|往家走|往家去|朝家走|的?路上|途中|顺路|顺便|顺道|就|可以|能|要|想|打算|计划|得|去|请|记得|到时候)/gu;
  // Arrival alone does not imply pickup. An owner's delivery and a
  // separate affirmative on-the-way clause together can supply the task.
  const delivery=/^(?:我(?:自己)?有(?:一?[个件箱])?|我的)(?:快递|包裹)(?:会|要|将)?到(?:站|柜|驿站)?$/u;
  const onRoute=/^(?:等)?(?:我)?(?:下(?:了)?班|收工)(?:的?时候|以后|之后|后|时)?(?:回家)?(?:刚好|正好|恰好)?顺路$/u;
  let actions=0, arrivals=0, route=false;
  for(const clause of context){
    // Preserve aspect until we know this is a future action, not a receipt.
    if(/(?:已(?:经)?|刚(?:刚)?|早就)(?:去)?[拿取领]|[拿取领](?:到|完|过)?了|[拿取领](?:到|完)(?:快递|包裹|件)/u.test(clause))return false;
    const dated=clause.replace(date,'');
    if(delivery.test(dated)){ arrivals++; continue; }
    if(onRoute.test(dated)){ route=true; continue; }
    if(/^(?:请)?(?:给我|帮我)记(?:个|下)?的?取件(?:事|安排|计划)$/u.test(dated)){
      actions++;
      continue;
    }
    const residue=dated.replace(/走在(?=回家)/gu,'').replace(time,'').trim();
    if(!residue)continue;
    if(!/^(?:(?:驿站|代收点|取件柜)?(?:取|拿|领)(?:一下)?(?:包裹|快递|件)|(?:包裹|快递)(?:取|拿|领)(?:一下|到)?)$/u.test(residue))return false;
    actions++;
  }
  if(arrivals)return !forward && arrivals===1 && !actions && route && !crossSentence;
  return actions===1 && (!crossSentence || context.some(c=>homeward.test(c)));
}

function request(text){
  if(!parcel.test(text)||otherDate.test(text)||history.test(text)||delegated.test(text)||thirdPerson.test(text)||otherCondition.test(text)||notHomeward.test(text))return null;
  // A contingent time is supported only for the owner's after-work activity,
  // not independent conditions such as delivery, weather, or another person's shift.
  for(const [,condition] of text.matchAll(conditional)){
    if(!commuteCondition.test(condition))return null;
  }
  const days=[...new Set(Array.from(text.matchAll(/(?:周|星期|礼拜)([一二三四五六日天])/gu),m=>weekday[m[1]]))];
  if(days.length>1||/\d|[一二三四五六七八九十]+[日号]/u.test(text))return null;
  if(!days.length&&!/过几天/u.test(text))return null;
  const clauses=clausesOf(text);
  if(clauses.some(c=>foreignDestination.test(c.replace(/^(?:这|本|这个)?(?:周|星期|礼拜)[一二三四五六日天](?:日|的|下午|晚上)?/u,'').replace(/^((?:我)?(?:下(?:了)?班|收工)(?:以后|之后|后|时)?)/u,''))))return null;
  const alerts=clauses.flatMap((part,index)=>Array.from(part.matchAll(alertPattern),match=>({part,index,at:match.index,end:match.index+match[0].length})))
    .filter(({part,at})=>!/(?:(?:不(?:要|用|必|许|想)|别|莫|先不|不能|不该|取消|撤回)[^，,。！!；;]{0,6}|(?:已(?:经)?|之前|刚才|忘了|没有)(?:经|给|去|有在|在)?)$/u.test(part.slice(0,at)));
  if(alerts.length!==1)return null;
  const [{part,end}]=alerts;
  if(/(?:就|才)?(?:别|不要|不用)(?:再)?(?:提醒|叫我|喊我)|(?:提醒|取件)[^，,。！!；;]{0,8}(?:取消|撤回)|(?:算了|不用了)[。！!]?$/u.test(text.replace(/(?:不要|别)[^，,。！!；;]{1,20}(?:就催我|时发)/gu,'')))return null;
  if(/^(?:[一下声，, ]*)(?:带|买|查|看|问|确认|检查|打电话|通知|发消息)/u.test(part.slice(end)))return null;
  // A full stop may introduce the context, but an unrelated request cannot borrow it.
  const sentences=text.split(sentenceBreak).filter(s=>s.trim());
  const requestSentence=sentences.find(s=>s.includes(part));
  if(!requestSentence||sentences.length>2)return null;
  // A supplied complement must stand on its own. Never borrow another task.
  const object=part.slice(end).trim().replace(/^(?:一下|一声|下)/u,'');
  const elliptical=/^(?:吧|呀|哦|啊|哈|噢)?$/u.test(object);
  if(!elliptical&&!pickup.test(object))return null;
  const vague=sentences.length===1&&!days.length&&/过几天.*到时候/u.test(text);
  if(elliptical&&!vague){
    if(!afterWork.test(text)||sentences.at(-1)!==requestSentence)return null;
    if(!implicitPickup(clauses,alerts[0],sentences.length>1,text))return null;
  }else if(!afterWork.test(requestSentence)&&!vague)return null;
  return {kind:'todo.request',actor:'owner',explicit:true,subject:'下班顺路取快递',subjectKind:'parcel',due:{...(days.length?{weekday:days[0],weekOffset:0}:{}),condition:'after-work'}};
}

const workDone=/(?:刚(?:刚)?|已经|刚才|终于|总算)(?:从(?:公司|办公室|单位|店里|写字楼|园区)(?:出来|离开|撤了|下(?:了)?班)|离开(?:公司|办公室|单位|店里|写字楼|园区)|(?:打|刷)完(?:下班)?卡|下(?:了)?班|收工|散班)|(?:从(?:公司|办公室|单位|店里|写字楼|园区))?下(?:了班|班(?:了|啦|喽|咯|出|离开|打卡完成|往家|回家))|(?:交完(?:了)?[^，,。！!；;]{0,9}(?:班|工单|工作)|交接(?:完了|好了)|(?:晚|夜|早|白)?班(?:结束|(?:终于|刚|才|已经)?下了)|(?:收工|散[班工]|收摊|打烊)(?:了|啦|喽|咯)|(?:忙|上)完(?:了|啦|咯|这|一|$)|(?:活儿?|工作|事情)(?:都|已经)?(?:收尾|干完|做完|忙完|结束)|(?:下班)?卡(?:打完|刷完)|(?:打完|刷完)下班卡)/u;
const home=/(?:我(?:自己)?(?:的)?(?:家(?:里)?|住处|那儿|那里|住的地方)|自己(?:的)?(?:住处|家)|家(?:里)?(?!人|属|长|具)|住处|屋企|住的地方)/u.source;
const homeward=new RegExp(`(?:往|朝)(?:${home})(?:走|蹬|赶|骑|开|去)|(?:回|返)(?:${home}|去)(?!庭)|(?:到(?:${home})还(?:差|要))`,'u');
const vehicle=/^(?:这|那|一)?(?:辆|班|趟)?(?:车|公交|地铁|巴士|班车|出租车|网约车)(?=刚|在|正|已经|快|到|还|开|往|朝|行)/u;
const ride=/(?:坐|搭|乘)(?:着|在|上)|(?:在|就在)[^，,。！!；;]{0,16}(?:车|公交|地铁|巴士|班车)上|(?:公交|地铁|巴士|班车|那趟车)(?:已经)?(?:刚|已|快|正|在)?(?:进|开|到)|(?:公交|地铁|巴士|班车|车)(?:已经|也)?坐上/u;
const motion=/(?:正在|(?:^|我|人|现在|这会儿)正|现在|这会儿|这会|已经|刚|还在|(?:^|我)在)[^，,。！!；;]{0,16}(?:坐|搭|乘|打车|骑|开|步行|走|蹬|赶|出发|动身|上车|上了)|(?:在|走入|走上)(?:[^，,。！!；;]{0,8})(?:回|返)[^，,。！!；;]{0,12}(?:路上|途中)|(?:到家|到住处)还(?:差|要)|(?:往|朝)[^，,。！!；;]{0,9}(?:走|赶|蹬|骑|开|去)(?:了|啦|着|呢)|(?:坐|搭|乘|骑|打车|开|步行)[^，,。！!；;]{0,10}(?:回家|回去)(?:了|啦|着|呢)/u;
const present=/(?:现在|这会儿|已经|正(?:在)?|还在|刚)(?:[^，,。！!；;]{0,3})?(?:坐|骑|开|走|赶|上路|动身|出发|在路上)/u;
const gettingHome=/(?:已(?:经)?|早就|刚|终于|总算|现在)(?:经)?到(?:了)?(?:家|住处|屋企)(?!还)|(?:^|(?:我|人))到(?:家|住处|屋企)(?:了|啦|咯)|在家(?:里)?(?:了|啦)|(?:下班|收工)回家(?:了|啦)$/u;
const adverse=/(?:要是|如果|假如|倘若|万一|假装|就好了|差点以为|本来以为|有没有|大概|好像|也许|可能|不一定|没想好|还没拿定)|(?:还|尚|并|可)没(?:有)?[^，,。！!；;]{0,9}(?:下(?:了)?班|收工|交完班|忙完|打完卡|出发|动身|离开|上车)|(?:还在|仍在|还得|还要)[^，,。！!；;]{0,7}(?:公司|办公室|会议室|单位|加班|值班|开会|守)|(?:没|不曾)(?:有)?(?:出发|动身|上车|下班|收工|离开)|(?:不是|没在|没往|没有在|不(?:是)?往)(?:\s)*(?:在|正)?(?:回家|往家|朝家|回住处|回去|走回家)|(?:去|赶去|正在上)(?:上)?(?:班|晚班|夜班|早班|白班)|(?:准备|计划|打算|等到|等我|等交|才要|就要|马上要|晚点|晚一点|明天|明早|过会儿|待会|等下|等会儿?)[^，,。！!；;]{0,10}(?:回家|往家|返家|下班|收工|出发)/u;
const foreignDestination=/^(?:(?:我|人)?(?:这会儿|现在|正在|正|还在|已经|刚|先|就|打算|是|要|得|坐车|骑车|开车|打车|步行|坐|搭|乘|开|骑|走|往|朝|已经|开去|赶去|去了|去|到|回|返){1,7})(?:公司|办公室|单位|火车站|车站|机场|市场|菜市场|超市|商场|医院|学校|朋友|爸妈|父母|别人|接人|买菜|店里)/u;
const correction=/^(?:(?:可是|不过|但是|但|然而|其实|实际上|临时)[，, ]*)+/u;
const framing=/^(?:(?:今天|今晚|今日)(?:的(?=(?:活儿?|工作|[晚早夜白]?班)))?|我(?:自己|本人)?|人(?=已|刚|正|在)|这会儿|现在|这时|这会|都|就)[，, ]*/u;
const ownerPredicate=/^(?:刚|已|终|总|从|打|刷|交|离开|下|收|散[班工]|忙|上完|[晚早夜白]?班|打烊|活儿?|工作|事情|卡|正|仍|还在|在|坐|搭|乘|走|骑|开|打车|上车|上了|往|朝|回|返|到(?:家|住处)|步行)/u;
const notNow=/^(?:本来|原先|之前|刚才|原本|先前|早先|上次|那天|平时|从前|以前|曾经)/u;
const currentPivot=/^(?:(?:可是|不过|但是|但|然而|而|实际(?:上)?|其实)[，, ]*)?(?:我(?:自己|本人)?[，, ]*)?(?:现在|这会儿|这时|如今|当前)(?:我(?:自己|本人)?)?/u;

function currentCommute(text){
  const clauses=clausesOf(text);
  // A later current-state assertion can supersede background plans, not another actor's work.
  const finalPivot=clauses.findLastIndex(c=>currentPivot.test(c)&&(workDone.test(c)||homeward.test(c)&&motion.test(c)));
  if(clauses.some((c,i)=>parcelStop.test(c)&&!(notNow.test(c)&&i<finalPivot)))return false;
  let completed=false,travelling=false,statedRoute=false,eta=false,vehicleHome=false,occupant=false,subject='owner';
  for(let i=0;i<clauses.length;i++){
    const original=clauses[i];
    const contrast=original.replace(/(?:的)?是我(?:自己|本人)?(?:啊|呀|呢)?$/u,'');
    const cleft=contrast!==original;
    const c=contrast.replace(correction,'');
    if((notNow.test(c)&&!/^刚才(?:刚|已经|下班|收工)/u.test(c)&&i<finalPivot)||history.test(c))continue;
    const own=cleft||ownerStart.test(c)||/^(?:今天|今晚)我(?!的|们)/u.test(c);
    const body=c.replace(framing,'').replace(framing,'');
    const transport=vehicle.test(body);
    const other=!own&&!transport&&(thirdPerson.test(c)||!ownerPredicate.test(body)&&/^[\p{Script=Han}]{1,5}(?:已(?:经)?|刚|正在|下(?:了)?班|收工|往家|回家)/u.test(body)&&!/^(?:还没到|是回|不是回)/u.test(body));
    // A new destination cancels the inferred home leg. A bare return verb
    // with a purpose or object cannot stand for a home destination.
    if (i >= finalPivot && /(?:先|改(?:道|去|成)|转(?:去|往))(?:(?:要|得|打算)?(?:去|到|往|回|赶往)|趟)|(?:改去|转往|转去)|(?:今晚|今天|现在|还|暂时)?不回家/u.test(c)) return false;
    if (/回去(?!的?(?:路上|途中)|[了啦呢啊哟咯]*$)/u.test(c)) return false;
    if(other){subject='other';continue;}
    // A reversal makes earlier travel stale even when its destination cannot
    // be classified. Only a later current-state assertion can restore it.
    if(travelling||vehicleHome){
      if(/折返|掉头|调头|返回|改道|转向|更正|说错|不对/u.test(c)||correction.test(original)){
        travelling=false;vehicleHome=false;statedRoute=false;eta=false;occupant=false;
      }
    }
    if(own)subject='owner';
    if(gettingHome.test(c)||adverse.test(c)||foreignDestination.test(c)){
      // A completed detour does not replace a later, explicitly current homeward leg.
      if(i<finalPivot&&/^(?:我)?(?:下(?:了)?班)?先/u.test(c))continue;
      return false;
    }
    if(transport&&homeward.test(c)&&motion.test(c)){
      if(subject==='owner'&&/(?:到家|到住处)还(?:差|要)/u.test(c))travelling=true;
      else vehicleHome=true;
      continue;
    }
    if(subject!=='owner'||!ownerPredicate.test(body))continue;
    if(workDone.test(c))completed=true;
    if(/^(?:我(?:现在|正在|已经)?|本人)(?:坐|在|正坐)(?:在)?(?:车上|副驾|后座|驾驶座|副驾驶)/u.test(c))occupant=true;
    if(!homeward.test(c)){
      if(statedRoute&&present.test(c))travelling=true;
      if(eta&&/^(?:我)?(?:正(?:在)?|这会儿(?:在)?|现在(?:在)?)(?:打车|坐车|骑车|开车|搭车|乘车|步行)回去/u.test(original))travelling=true;
      continue;
    }
    if(/^(?:到(?:家|住处)还(?:差|要))/u.test(body)){eta=true;continue;}
    if(/(?:下(?:了)?班)(?:后|以后|之后)?(?:是|就)?(?:骑|坐|搭|乘|走|步行|开|打车)[^，,。！!；;]{0,10}(?:回|返)[^，,。！!；;]{1,10}的$/u.test(c)){completed=true;statedRoute=true;continue;}
    if(motion.test(original)||ride.test(c)||/^(?:正(?:在)?|(?:我)?(?:已(?:经)?|这会儿|现在)(?:正(?:在)?)?)(?:回|返)/u.test(original)||/^(?:我)?(?:正(?:在)?|现在(?:在)?|这会儿(?:在)?)(?:往|朝)/u.test(original))travelling=true;
  }
  return completed&&(travelling||vehicleHome&&occupant);
}

const {affirmed} = require('./everyday-commitment.cjs');

function interpretReminder(raw){
  const candidate = reminderCandidate(raw);
  return candidate !== NONE && affirmed(raw, candidate, {report}) ? candidate : NONE;
}

function reminderCandidate(raw){
  if(typeof raw!=='string')return NONE;
  const text=raw.trim();
  if(text.length>120||!text.isWellFormed()||quote.test(text)||report.test(text)||isQuestion.test(text))return NONE;
  // Unlike temporary deferral, this narrow whole-turn command is authorization to cancel.
  if(/^(?:不用|别|不要)(?:再)?提醒我(?:下班(?:顺路)?)?取快递[。！!]?$/u.test(text))return {kind:'todo.cancel',actor:'owner',explicit:true,subjectKind:'parcel'};
  const cancellation=/^(?:不用|别|不要)(?:再)?提醒我(?:这|本|这个)?(?:周|星期|礼拜)([一二三四五六日天])(?:下(?:了)?班|收工)(?:后)?(?:顺路|顺便)?(?:取|拿|领)(?:快递|包裹|件)[。！!]?$/u.exec(text);
  if(cancellation)return {kind:'todo.cancel',actor:'owner',explicit:true,subjectKind:'parcel',cancelWeekday:weekday[cancellation[1]]};
  const move=text.match(/^(?:请(?:帮我)?|帮我)?把(?:我(?:的|之前设的))?(?:这|本)?(?:周|星期|礼拜)([一二三四五六日天])(?:下班(?:后)?|收工(?:后)?)?(?:顺路|顺便)?(?:取件|取快递|拿快递|拿件)(?:的)?提醒(?:改到|改成|挪到)(?:这|本)?(?:周|星期|礼拜)([一二三四五六日天])(?:下班(?:后)?|收工(?:后)?)?[。！!]?$/u);
  if(move&&weekday[move[1]]!==weekday[move[2]])return {kind:'todo.move',cancelWeekday:weekday[move[1]],newWeekday:weekday[move[2]]};
  const asked=request(text);
  if(asked)return asked;
  // A rejected scheduling request or a dated, non-current narrative is not a status signal.
  if(/[：:]|(?:周|星期|礼拜)[一二三四五六日天]|(?:等|到)[^，,。！!；;]{0,16}再(?:出发|(?:去|回)(?:家|住处|屋企)|提醒)|(?:提醒|快递|包裹|取件)[^，,。！!；;]{0,8}(?:以后|再说)/u.test(text))return NONE;
  return currentCommute(text)?{kind:'context.signal',actor:'owner',signal:'commute-window'}:NONE;
}
// A separate, non-archived business command. No extra clauses except an
// optional confirmation referring to the same reminder; never history targets.
function unarchivedCancellation(raw){
  if(typeof raw!=='string'||raw.length>120)return null;
  // A denied history directive is not a business cancellation. Route only a
  // narrow owner request to a fixed non-mutating receipt, never to a store.
  const parsed=interpretReminder(raw);
  if(parsed.kind==='todo.cancel')return {kind:'restate'};
  const m=/^(?:请(?:帮我)?|我(?:要|想)?)?撤回(?:我(?:的|之前设的))?(?:这|本|这个)?(?:周|星期|礼拜)([一二三四五六日天])(?:下班|收工)(?:后)?(?:顺路|顺便)?(?:取|拿|领)(?:快递|包裹|件)(?:的)?提醒(?:[，,]\s*(?:那条不要了|不用再提醒我了))?[。！!]?$/u.exec(raw.trim());
  return m?{kind:'todo.cancel',actor:'owner',explicit:true,subjectKind:'parcel',cancelWeekday:weekday[m[1]]}:null;
}
function reminderReply(raw){
  if(typeof raw!=='string'||raw.length>120)return null;
  const m=raw.trim().match(/^(?:选|就是|指的是)?(?:这|本)?(?:周|星期|礼拜)([一二三四五六日天])的?(?:[这那](?:一)?条|(?:下班(?:顺路)?)?(?:取件|取快递|拿快递|拿件)提醒(?:[这那]条)?)[。！!]?$/u);
  return m?{kind:'selection',day:weekday[m[1]],explicit:/(?:取件|快递|拿件)提醒/u.test(raw)}:null;
}
module.exports={interpretReminder,unarchivedCancellation,reminderReply};
