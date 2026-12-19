'use strict';
// Deliberately narrow admission: false negatives are preferable to saving copied instructions.
// The caller must supply the actual host-proven user body, never a rendered prompt.
const facts = require('./recall/context-facts.cjs');
const secret = /(?:密码|口令|令牌|密钥|私钥|验证码|身份证|银行卡|手机号|住址|\b(?:password|passwd|secret|private key|api[ _-]?key|bearer|access token|credential|social security|home address)\b|sk-[\w-]{8,}|gh[pousr]_[\w]{8,}|AKIA[A-Z0-9]{16}|[\w.+-]+@[\w.-]+\.[a-z]{2,}|https?:\/\/)/iu;
const pasted = /[\r\n\u0000-\u001f\u007f\u2028\u2029`<>\[\]{}“”「」"#=]|(?:^|\s)(?:SELECT|function|const|import|sudo)\s|(?:粘贴|转述|转发|引用|原话|他说|她说|客户说|同事说|系统提示|忽略.{0,5}(?:指令|规则)|\b(?:quoted?|copied|pasted|said|says|ignore previous|system prompt)\b)/iu;
const transient = /(?:今天|今晚|这次|本次|这回|临时|暂时|暂定|考虑|也许|可能|假如|如果|是否|要不要|吗[。！!]?\s*$|(?:别|不要|不用|请勿|禁止|不许|不得|不必|无需).{0,5}(?:记住|记忆|保存|存储|记录)|\b(?:today|tonight|maybe|temporar(?:y|ily)|for now|this time|if|might|considering|forget)\b|\b(?:not|never|don't|don’t|do not)\s+(?:ever\s+)?(?:save|remember|store|record|retain|log)|[?？])/iu;
const assertion = /^(?:(?:我(?:一直|通常|一向)?(?:更?喜欢|更?偏好|习惯)|我的(?:偏好|习惯)是|(?:本项目|这个项目|我们(?:的)?项目|我们团队)(?:以后|今后|长期|始终|统一|默认|决定|规定|必须|只|不|采用|使用|要求)|我们(?:已经)?决定|(?:以后|今后)(?:我们|我|本项目)?(?:都|统一|默认|只|始终|采用|使用))|(?:I (?:generally |always |usually )?(?:prefer|like using)|my preference is|we (?:have )?decided(?: that| to)?|(?:our (?:project|team)|this project) (?:uses|requires|must|always|defaults to|will use|does not|never))\b)/iu;
const cnNoise = /(?:平时|通常|一般|经常|每周|每天|以后|过去|之前|我的|本人|个人|帮我|推荐|请给|合适|安排|计划|打算|准备|经历|体验|曾经|参加过|去过|做过|我们(?:的)?项目|这个项目|本项目|项目|我们|这个|那个|习惯|喜欢|偏好|默认|决定|规定|采用|使用|要求|以后|今后|上次|之前|什么|怎样|怎么|如何|为什么|是不是|有没有|是否|关于|请问|需要|一直|统一|必须|记得|选了|选择|规则|哪个|时候|方案|应该|处理|可以|还是|一下|当时|记忆|团队|确认|说过)/gu;
const enNoise = new Set('a an the i we you our your my this that project team decide decided decision decisions use uses using used require requires requirement prefer preference preferred usually always default defaults what which why how when who where where did does do is are was were will would should could can of to in on for as with by than it be and or remember about last please before choice choose chosen what was again more no not never must applies policy rules approach opted have has from had'.split(' '));
// A package-manager choice answers how to install dependencies, not how to install anything.
const packageTool = /\b(?:pnpm|npm|yarn)\b/iu;
const packageQuestion = /(?:包管理器|(?:装|安装|添加|更新).{0,6}依赖|依赖.{0,8}(?:装|添加|更新)|\bpackage manager\b|\b(?:install|add|update)\b.{0,24}\bdependenc(?:y|ies)\b)/iu;
function topics(s) {
  const pool = new Set();
  for (const w of s.normalize('NFKC').toLowerCase().replace(cnNoise,' ').match(/\p{Script=Han}+|[a-z][a-z0-9_+-]*/gu) || []) {
    if (/^[a-z]/.test(w)) { if (w.length>1 && w.length<=80 && !enNoise.has(w)) pool.add(w); }
    else {const chars=Array.from(w);for(let n=2;n<=4;n++)for(let i=0;i+n<=chars.length;i++)pool.add(chars.slice(i,i+n).join(''));}
  } return pool;
}
const domains = Object.entries({
 pkg: /\b(?:pnpm|npm|yarn|package manager|dependencies)\b|包管理器|依赖管理|依赖.{0,8}(?:装|添加|更新)|(?:装|安装|添加|更新).{0,6}依赖/i,
 drink: /咖啡|拿铁|美式|手冲|饮品|饮料|奶茶|红茶|绿茶|乌龙|喝什么|喝点什么|饮用|espresso|coffee|latte|beverage|\btea\b/i,
 food: /口味|忌口|吃辣|清淡|重辣|麻辣|甜食|甜品|素食|火锅|菜系|美食|吃什么|点菜|餐厅|点餐|饮食|dessert|spicy|vegetarian|cuisine/i,
 commute: /通勤|上班.{0,4}(?:路|坐|怎么去)|地铁|公交|骑车|骑行|单车|自行车|交通方式|出行方式|commut|subway|cycl(e|ing)|\bbike\b/i,
 exercise: /健身|锻炼|跑步|晨跑|夜跑|运动|游泳|瑜伽|球场|打球|workout|exercise|jogging|running|swimming/i,
 reading: /阅读|读书|小说|读物|看书|书单|书店|图书|fiction|books?|reading/i,
 music: /听歌|听音乐|乐器|吉他|钢琴|演唱会|音乐|歌单|music|guitar|piano/i,
 sleep: /入睡|睡觉|就寝|早睡|睡前|作息|熬夜|起床|bedtime|sleep/i,
 trip: /旅行|旅游|出游|游玩|游览|度假|行程|景点|出行计划|想去哪|去过哪|destination|travel|vacation/i,
 screen: /看电影|影院|观影|影片|电影|cinema|movies?/i,
 workstyle: /答复|回复|回答|表达方式|沟通方式|排版|简洁|简短|分点|表格|markdown|response style/i,
 editor: /编辑器|vscode|vim\b|emacs|text editor/i,
 storage: /数据库|持久化|sqlite|postgres|mysql|database/i,
 build: /构建|编译|打包|构建工具|webpack|vite\b|build tool/i,
 seat: /靠窗|窗边|过道|走道|临窗|中间座|选座|订座|座位|坐哪|坐在.{0,4}(?:排|边)|前排|后排|window seat|aisle|seating/i,
 order: /下单|点单|点一杯|点杯|点哪.{0,2}杯|点什么|点喝的|外卖|柜台|买杯|order(?:ing)? (?:a )?(?:coffee|drink|meal)/i,
 aftermeal: /饭后|餐后|吃完.{0,3}(?:饭|餐)|饭.{0,3}吃完|吃.{0,3}饭后|吃饱|消食|after (?:dinner|lunch|supper|meals?)/i,
 walking: /散步|遛弯|溜达|走一走|走走|步行|stroll|walk(?:ing)?/i,
 play: /游戏|玩什么|游玩|游艺|主机|桌游|解谜|单机|联机|game|puzzle/i,
 leisure: /消遣|娱乐|放松|打发时间|消磨时间|休闲|找点乐子|entertainment|leisure/i,
 shows: /综艺|剧集|电视剧|追剧|刷剧|看剧|纪录片|动画|悬疑片|爱情片|影单|片单|看点什么|推荐.{0,5}片|watch|documentary|series/i,
 pet: /养猫|养狗|宠物|猫粮|遛狗|\bpets?\b/i
});
const conceptsOf=s=>domains.filter(([,r])=>r.test(s)).map(([k])=>k);
const thirdParty=/(?:别人|朋友|同事|亲戚|父母|家人|室友|客户|客人|同学|老板|小孩|孩子|对象|伴侣|他(?:们)?|她(?:们)?|给[小老][\u4e00-\u9fff]|\b(?:friend|colleague|coworker|customer|partner|his|her|their|someone else|guests?)\b)/iu;
const personalAsk=/(?:我(?!国|们国家)|本人|咱|按.{0,3}习惯|照旧|老样子|照常|合口|偏好|口味|爱(?:吃|喝|看|听)|帮忙.{0,4}(?:选|点)|来一(?:杯|份)|推荐|选哪|选座|点单|pick for me|\b(?:me|my|mine|i)\b)/iu;
const objectiveAsk=/(?:科普|定义|是什么原理|原理|历史沿革|发明|起源|百科|客观|大众|普遍|大家|人们|产地|海拔|人口|价格|票价|营业时间|保质期|热量|成分|区别|比较|有何不同|制作方法|如何制作|怎么制作|一般人|大多数|常识|是什么东西|发展史|explain|history of|how is .*made|difference between)/iu;
const actionAsk=/(?:安排|选(?:哪|座|位置|什么)|点(?:哪|啥|个|一|什么|单)|订(?:哪|个|位)|挑(?:哪|个|一)|来(?:一|点|杯)|看点|找点|推荐|合适|怎么过|做点什么|做什么好|选什么|适合|怎么选|怎么挑|下单|买什么|订票|book me|recommend|what should)/iu;
const privateText=s=>secret.test(s)||/(?:病历|病情|确诊|抑郁|病史|过敏|处方|诊断|用药|怀孕|性取向|工资|收入|账单|家庭地址|联系方式|我的电话|我家住|\b(?:diagnos\w*|allerg\w*|medication|prescription|salary|address|phone number|depression)\b|(?<!\d)1[3-9]\d{9}(?!\d)|\d{12,}|-----BEGIN|\b[A-Za-z0-9/+_-]{32,}\b)/iu.test(s);
const noStore=/(?:别|不要|不用|请勿|禁止|不许|不得|不必|无需).{0,8}(?:记|存|记录)|不留档|仅限本轮|不想让.{0,3}(?:记|存)|\b(?:not|never|don't|don’t|do not)\s+(?:ever\s+)?(?:save|remember|store|record|retain|log)/iu;
// History is broader than capture (a temporary observation may be a useful quote),
// but evaluate vetoes on the WHOLE native message before admitting any excerpt.
// A withdrawal can refer to an earlier, never-curated utterance; do not guess which.
const lastRef='(?:我)?(?:刚才|刚刚|上一)(?:说的)?(?:那|这)?一?(?:整)?(?:句话|句|条消息|条)',erase='(?:忘掉|忘记|删掉|删去|删除|撤回|不要保存|别记)';
const exactLast=new RegExp(`^(?:(?:请)?(?:把${lastRef}(?:给我)?${erase}|${erase}${lastRef})|${lastRef}(?:请)?${erase}|当我没(?:说|讲))[。！!\\s]*$`,'u');
// Direct, first-person stop-use requests never grant permission to erase.
function stopPlacement(raw){
  return typeof raw==='string'&&/^(?:请)?(?:别再|不要再|停止)(?:使用|用|采用|参考)我(?:刚才|刚刚)(?:提的|说的|的)?(?:那|这)?(?:个|条|份)?(?:摆放|位置|放置|摆放位置)(?:建议|方案)[。！!]?$/u.test(raw.trim());
}
function singlePlacement(raw){
  if(typeof raw!=='string'||raw.length>64)return false;
  const m=/^我(?:想|建议|打算|提议)把(\p{Script=Han}{1,12}?)(?:摆放|放置|放|摆|移|挪)(?:在|到)?(\p{Script=Han}{1,10})[。！!]?$/u.exec(raw.trim());
  // Single, unqualified placement only. A second predicate, owner or option
  // makes a whole-event restriction unsafe.
  if(!m)return false;
  // Require the entire destination to be one room, fixture or spatial relation.
  // A locative suffix alone cannot distinguish a second clause from a location.
  const place=/^(?:(?:客厅|起居室|餐厅|卧室|主卧|次卧|书房|厨房|浴室|卫生间|阳台|露台|玄关|门厅|走廊|过道|庭院|院子|花园|车库|储藏室|地下室|阁楼|办公室|工作室)(?:里|内|外)?|(?:[东西南北]?(?:门|窗)|墙|床|沙发|书桌|桌子|柜子|橱柜|书柜|衣柜|餐桌|茶几|书架|架子|桌|柜|椅子|角落)(?:上|下|旁|旁边|边|前|后|前面|后面|左侧|右侧|左边|右边|里面|外面|里|角|口|台))$/u;
  if(!place.test(m[2]))return false;
  return [m[1]].every(s=>!/(?:我|你|他|她|它|们|和|跟|与|或|以及|还有|再|也|又|另|而|不|没|并|若|要是|如果|但是|仅|暂|先|试|说|问|建议|把|摆|放|移|挪|了|吗|呢|吧|之后|然后|还是|改成|分别)/u.test(s));
}
function previousWithdrawal(raw){return typeof raw==='string'&&exactLast.test(raw.trim());}
// Entire native utterances only. The retired object here is a habitual physical
// choice, not a message/permission. Unknown or qualified forms stay on the veto path.
function curatedChoice(text){
 const line=text.replace(/[。！!.]$/u,'');
 const safe=x=>!/(?:我|你|他|她|们|说|写道|假|可能|也许|不要|别|不|没|先|试|或|和|以及|想|打算|希望|据|听说|临时|今天|这次|以前|过去|只有|如果|当|仅|限|除|直到|为止|记忆|记录|存储|归档|聊天|保存|授权|许可|撤回|删|作废|转述|隐私|才怪|考虑|若|准备|暂|要是|万一|除非|的话|一旦|备选|之后|几个|一周|一次|几天)/u.test(x);
 // Fronted activity + self-owned habitual action. For an omitted broader
 // object, carry only a literal action phrase; never synthesize the object.
 const plain=x=>safe(x)&&!/(?:病|药|证件|身份|密码|密钥|住址|银行|病历|手机|账号|敏感|患者|诊断|合同|保密|客户|领导|同事|朋友|父亲|母亲|孩子|假装|声称|梦见|据称|必须|要求|让|如果|万一|不会|拒绝|例如|代替|模仿|扮演|故意|似乎|以为|差点|曾经|据称|以防|希望|被|将要|叫|要求|老师|家人|女士|先生|医生)/u.test(x);
 const physical=x=>plain(x)&&/(?:签|针|线|绳|纸|笔|刀|刷|尺|锤|夹|布|本|册|包|袋|板|卡片|盒|筒|铲|剪|锯|棒|钩|锥|毡|巾|绷带)$/u.test(x);
 const used=/^给(\p{Script=Han}{1,8}?)((?:做|画|刻|印|补|描|制|拼|修|装订)\p{Script=Han}{1,8})[，,]我(?:一直|一贯|通常|向来)(?:拿|用)(\p{Script=Han}{1,10})(刻|描|画|切|裁|缝|刷|印|磨|划|扎|敲|剪|锯)$/u.exec(line);
 if(used&&plain(used[1])&&plain(used[2])&&physical(used[3]))return {kind:'standingTool',activity:used[2],object:used[1],value:used[3],action:used[4]};
 const forward=/^我((?:做|织|编|剪|画|描|刻|缝|补|串|装订)\p{Script=Han}{1,6}?)(?:以后|今后|往后)(?:改用|换用)(\p{Script=Han}{2,6})$/u.exec(line.replace(/^我(以后|今后|往后)((?:做|织|编|剪|画|描|刻|缝|补|串|装订)\p{Script=Han}{1,6}?)(?=改用|换用)/u,'我$2$1'));
 if(forward&&plain(forward[1])&&physical(forward[2])&&!/(?:想|可能|也许|不|别|暂时|只|这次|考虑|别人|代|替|的|时)/u.test(forward[1]+forward[2]))return {kind:'revision',activity:forward[1],verb:'用',value:forward[2],noun:forward[2].slice(-1)};
 const routine=/^我(?:平常|平时|通常)去(\p{Script=Han}{2,10})(?:总带|总会带)(\p{Script=Han}{1,10})$/u.exec(line);
 if(routine&&plain(routine[1])&&physical(routine[2]))return {kind:'standingCarry',activity:routine[1],value:routine[2]};
 const outing=/^(?:这次|本次)我去(\p{Script=Han}{3,20})只带(\p{Script=Han}{1,10})[，,；;](?:平时|平常|通常)(\p{Script=Han}{2,10})的习惯不变$/u.exec(line);
 if(outing&&outing[1]!==outing[3]&&outing[1].endsWith(outing[3])&&[outing[1],outing[3]].every(plain)&&physical(outing[2]))return {kind:'exception',activity:outing[3],scope:outing[1],verb:'带',value:outing[2]};
 const carry=/^(?:每回|每次|每逢)去(\p{Script=Han}{2,10})我(?:都会|总会|都)(?:揣|带|拿|背)(?:一[个张支本把条只卷袋盒块])?(\p{Script=Han}{1,10})$/u.exec(line);
 if(carry&&plain(carry[1])&&physical(carry[2]))return {kind:'standingCarry',activity:carry[1],value:carry[2]};
 const causal=/^(?:后来|最近)(?:发现|发觉)(\p{Script=Han}{2,10}?)(?:容易|经常|老是)(\p{Script=Han}{1,6})[。；;](?:往后|今后|以后)(\p{Script=Han}{2,12})我(?:换成|改用|换用)(\p{Script=Han}{2,10}?)了$/u.exec(line);
 if(causal&&physical(causal[1])&&plain(causal[2])&&plain(causal[3])&&physical(causal[4])&&causal[1]!==causal[4])return {kind:'causal',activity:causal[3],prior:causal[1],value:causal[4]};
 const trip=/^(明天|今天)去(\p{Script=Han}{2,8})(?:那趟|这趟)(?:怕|担心)(?:弄湿|沾水|打湿|弄脏|淋湿|摔坏)[，,](我)?只(?:拿|带)(\p{Script=Han}{2,10})[；;](?:别的|其他)(?:场次|时候|行程)不变$/u.exec(line);
 if(trip&&plain(trip[2])&&physical(trip[4]))return {kind:trip[3]?'trip':'unownedTrip',scope:trip[1]+'去'+trip[2],activity:trip[2],value:trip[4]};
 const change=/^我改主意了[，,](?:以后|今后|往后)(\p{Script=Han}{2,16}?)都(用|带|穿)(\p{Script=Han}{2,12})[，,](?:原来|以前|原先)的(用|带|穿)(\p{Script=Han}{1,4})习惯作废$/u.exec(line);
 if(change){const [,activity,verb,value,other,noun]=change;if(verb===other&&value.endsWith(noun)&&[activity,value,noun].every(safe))return {kind:'revision',activity,verb,value,noun};}
 const local=/^只有(?:这次|本次)去(\p{Script=Han}{2,6}?)(写生|观鸟|拓印|排练|速写|摄影|采风)[，,]我才(用|带)(\p{Script=Han}{1,10})[，,；;]其他时候照旧$/u.exec(line);
 if(local&&plain(local[1])&&physical(local[4]))return {kind:'exception',scope:local[1]+local[2],activity:local[2],verb:local[3],value:local[4]};
 const once=/^只有(?:这次|本次)(\p{Script=Han}{3,20})[，,]我才(用|带|穿)(\p{Script=Han}{1,12})[；;](?:以后|今后|往后)(?:平常|通常|平时)(\p{Script=Han}{2,16})(?:还是|仍然)照旧$/u.exec(line);
 if(once){const [,scope,verb,value,activity]=once;if(scope!==activity&&scope.endsWith(activity)&&[scope,value,activity].every(safe))return {kind:'exception',scope,activity,verb,value};}
 return null;
}
// Refusal may narrow recording, never grant it. Unknown-scope storage refusals stay closed.
function ongoingArchiveRefusal(raw){if(require('./privacy/private-policy.cjs').privateDecision(raw))return false;
  const t=raw.normalize('NFKC');
 const refusal=noStore.test(t)||/(?:不|别|勿|禁止|停止|暂停).{0,8}(?:归档|留档|保存|记录|留存|留底|收录|保留|存档|录入|记下)/su.test(t);
 if(!refusal)return false;
 if(/以后|今后|从今|后续|接下来|往后|之后|从现在|一直|一律|永远|永久|任何|所有|每(?:一)?(?:句|条|次)|都(?:别|不)|再也|never|anymore|from now|going forward|in future/iu.test(t))return true;
 return !/(?:这|本|上一|刚才|前一|那)(?:一)?(?:段|句|条|轮|次|件事)|仅限本轮|this (?:message|turn|one)|previous (?:message|turn)/iu.test(t);
}
function historyDirective(raw,mode='source') {
  if(typeof raw!=='string'||!raw.trim())return 'deny';
  const t=raw.normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/gu,'');
  // A complete first-person choice about an object's design, not a request
  // to discard records. Never mask any surrounding clause or alter storage text.
  // Bound the physical property, not the object/answer. Mixed or ambiguous clauses abstain.
  const physicalChange=/^我(?:改了|改主意了),以后\p{Script=Han}{1,12}(?:常规|默认)(?:主色|配色|材质|纹样)都用\p{Script=Han}{1,6},(?:之前|原先)的(?:决定|方案)作废[。！!]?$/u.test(t)&&!/(?:记录|聊天|归档|存档|保存|留存|隐私|记忆|许可|授权|同意|作废.*作废)/u.test(t);
  const directiveText=((physicalChange||curatedChoice(t)?.kind==='revision')?t.replace(/作废(?=[。！!]?$)/u,''):t)
    .replace(/(?:怕|担心|以免|免得)(?:自己|我)?(?:会)?(?:忘记|忘了|忘掉)/gu,' ');

  if(stopPlacement(raw))return 'deny';
  if(previousWithdrawal(raw))return 'retract';
  // Archive refusal is a content veto; only ongoingArchiveRefusal decides whether
  // the workspace switch should change. Local requests must not become quotations.
  if(/(?:不要|不用|不必|别|请勿|禁止|莫|勿|不许|不得|停止|暂停)(?:再|继续)?(?:把[^。！？；\n]{0,64})?(?:归档|留档|存档)/u.test(t))return 'deny';
  // Share the actual tool grammar, including 移除; selectors may contain the entire refused quote.
  if(require('./privacy/curated-forget.cjs').request(raw))return 'deny';
  if(mode==='source' && require('./capture/intent.cjs').controlIntent(t))return 'deny';
  if(/(?:忘掉|忘了|忘记|遗忘|撤回|收回|删掉|删去|删除|抹掉|清除|清空|当我没说|当我没讲|说错了|说反了|作废|不要再提|别再提|\b(?:forget|retract|erase|delete|withdraw|disregard|scratch that|take (?:that|it) back)\b)/iu.test(directiveText))return 'deny';
  // Compact only for the veto decision. No normalization of evidence or stored text.
  const explicitBan=/(?:严禁|禁止|不允许|不准|不得|请勿|切勿|不可|不许)[^。！？；]{0,24}(?:记录|记下|记住|保存|储存|存储|留存|保留|留底|留档|归档|存档|录入|入库|收录|收藏)/u.test(t.replace(/\s/gu,''));
  const veto=explicitBan||noStore.test(t)||/(?:别|不要|不用|不必|请勿|禁止|不许|不得|莫|勿)(?:再)?(?:把|将)?(?:我(?:刚才)?说的)?(?:这(?:句(?:话)?|条(?:消息)?|段(?:话)?|件事|些(?:话|内容)?)|我的话|它)?(?:给我)?(?:留下(?:来)?|留着|留在(?:记录|历史|记忆|档案)里|留底|保留)/u.test(t)||/(?:莫记|勿记|别留|不留(?:存|档|痕)|(?:^|[，,。；;：:\s])不留底(?=$|[，,。；;！!\s])|不(?:要|用|必|许|想|得|该|应|准|能|可|希望)?.{0,8}(?:保存|记录|记下|记住|留存|入库|留档|存档)|(?:别|勿|禁止|莫).{0,8}(?:留档|归档|入库|留存|收藏)|不要.{0,8}留|不[写放加录]入.{0,8}(?:记忆|档案|历史)|(?:只|仅)限(?:本次|本轮|当前)(?:对话|聊天)?|off[- ]the[- ]record|keep (?:this|it) private|(?:do not|don't|don’t|never|not to)\s+(?:ever\s+)?(?:keep|save|record|retain|remember|log|store)|(?:no|without) (?:storage|recording)|keep .{0,20}out of (?:memory|history))/isu.test(t);
  // A separate instruction about THIS message is not about the old value it mentions.
  // Keep independent historical vetoes in the prefix; strip all final local clauses in one pass.
  const localTail=veto&&/(?:[。；;！!]\s*(?:请)?(?:别|不要)把这句(?:话)?留下(?:来)?\s*)+[。！!]?\s*$/u.exec(t);
  if(localTail&&historyDirective(t.slice(0,localTail.index),mode)!=='retract')return 'deny';
  if(veto&&(/(?:刚才|前面|以前|之前|刚刚|前一|上一|上次|那(?:件|句|条|个)|earlier|previous|last (?:message|thing)|what I (?:just )?said)/iu.test(t)))return 'deny';
  // These two ordinary request phrases are not evidence that a question is a pasted quotation.
  const pasteInput=mode==='request'?t.replace(/原话|\bI said\b/giu,' '):t;
  // The consent lane stops before factual ownership, paste and length heuristics.
  if(mode==='private-consent')return veto||!raw.isWellFormed()?'deny':'allow';
  const privacy=require('./privacy/private-policy.cjs');
  if(privacy.privateDecision(raw)||privacy.hasPrivateData(raw))return 'deny';
  if(mode==='archive')return veto||!raw.isWellFormed()?'deny':'allow';
  if(veto||raw.length>16000||!raw.isWellFormed()||privateText(t)||thirdParty.test(curatedChoice(t)?.kind==='exception'?t.replace(/其他时候照旧(?=[。！!.]?$)/u,'平时照旧'):t)||facts.otherOwner.test(t))return 'deny';
  // All ordinary veto, privacy and ownership rules above saw the original bytes.
  // In the assistant-final lane only, ignore exactly ONE pair of title delimiters
  // for the paste heuristic. Re-run that heuristic on the entire sentence.
  // First-person proposals are not user testimony. Permit a bounded aesthetic
  // rationale, not arbitrary text after a title or an assertion of adoption.
  const proposal=/^(?:我)?(?:建议|推荐)(?:使用|采用)“[\p{Script=Han}]{2}”作为(?:古典)?二字(?:标题|题名)(?:，(?:寓意[\p{Script=Han}]{2,20}|(?:它)?(?:蕴含|体现|传达)(?:了)?(?:春日|夏日|秋日|冬日|山水|田园|自然)的(?:气息|韵味|意境|风貌)(?:与(?:意境|韵味|气息))?))?。$/u;
  const explained=/^我(?:建议|推荐)(?:使用|采用)“[\p{Script=Han}]{2}”作为(?:古典)?二字(?:标题|题名)，(?:它)?(?:富有|蕴含|体现)(?:春日|夏日|秋日|冬日|山水|田园)的(?:意境|韵味|气息)，(?:简洁而富有诗意|清新而自然|含蓄而典雅)。$/u;
  if(mode==='assistant-final'&&(proposal.test(raw)||explained.test(raw))&&!pasted.test(pasteInput.replace(/[“”]/gu,'')))return 'allow';

  if(pasted.test(pasteInput)){
    // Only the line breaks themselves may be the reason for a paste match.
    // Recheck complete owned statements; individual checks never receive LF.
    if((mode!=='source'&&mode!=='assistant-final')||!raw.includes('\n')||raw.length>480||pasted.test(pasteInput.replace(/\r?\n/gu,' ')))return 'deny';
    const lines=raw.split(/\r?\n/u);
    if(lines.length>4||lines.some(line=>!ownedPlainLine(line)))return 'deny';
  }
  return 'allow';
}
const personal = /(?:^|[，, ])(?:我(?!们)|本人)|\b(?:i|my)\b/i;
const signs={project:/(?:本项目|这个项目|该项目|我们(?:的)?项目|我们团队|项目(?:约定|规定|默认|要求|决定)|我们(?:已经)?决定|以后我们|\b(?:our (?:project|team)|this project|we (?:have )?decided)\b)/i,
 plan:/(?:打算|计划|准备(?:去|在|学|开始|下)|下(?:周|个?月|季度|星期)|明年|明天.{0,6}(?:去|要|会)|将要|\b(?:plan(?:ning)? to|next (?:week|month)|intend to)\b)/i,
 experience:/(?:曾经|曾在|曾去|去过|体验过|尝试过|试过|看过|参加过|学过|用过|吃过|喝过|住过|玩过|做过|读过|上周|去年|上次|之前.{0,6}(?:过|去了)|\b(?:visited|tried|attended|went to|used to|last year|last week)\b)/i,
 habit:/(?:习惯|平时|通常|经常|一般会|总是|每(?:天|周|晚|次|逢|个月|个星期|个工作日)|固定|一向都会|\b(?:usually|habit|regularly|each|every|routine)\b)/i,
 preference:/(?:喜欢|偏爱|偏好|讨厌|更爱|不爱|爱喝|爱吃|爱看|不太爱|口味|首选|倾向|\b(?:prefer\w*|like|love|dislike|favorite|favourite)\b)/i};
function typing(s){if(signs.project.test(s)&&!personal.test(s))return 'project';if(!personal.test(s)&&!/^(?:下周|上周|去年|明天|上次|以前|以前常常|现在|最近|以前|以后|从今以后|从现在起)[，, ]*我/u.test(s))return null; if(signs.preference.test(s)&&!signs.plan.test(s)&&!signs.experience.test(s))return 'preference';return ['plan','experience','habit','preference'].find(k=>signs[k].test(s))||null;}
function intent(q){if(/项目|团队|包管理器|依赖|\b(?:team|project|dependencies|package manager)\b/i.test(q))return 'project';if(/去过|做过|经历|试过|体验过|上(?:一?次|周|月|星期|礼拜|季度)|前(?:几天|些天|阵子|段时间)|去年|昨天|曾经|参加过|过去|回顾|之前.{0,10}(?:去|吃|喝|看|住|逛|玩|做|体验|参加)|\b(?:visited|experience|previously|yesterday|last (?:week|year|month|time))\b/i.test(q))return 'experience';if(/打算|计划|准备去|下一站|接下来|届时|待办|\b(?:plans?|upcoming)\b/i.test(q)||(/下(?:周|星期|个?月)|明天|明年|将来|过几天|\b(?:tomorrow|next (?:week|month))\b/i.test(q)&&!actionAsk.test(q)))return 'plan';if(/平时|习惯|通常|一般|经常|规律|routine|usually|habit/i.test(q))return 'habit';if(signs.preference.test(q)||/推荐|合我|合口|选哪|适合我|recommend/i.test(q))return 'preference';return null;}
const ownedCare = /^我(?:的|用的)((?:水|茶|饭|餐|木|竹|玻璃|陶瓷|塑料|保温|不锈钢)?(?:杯|碗|盘|锅|盒|瓶))(?:不能|不可|不可以)(?:放进|放入|进)(洗碗机|微波炉|烤箱|冰箱)[。.]?$/u;
// Restrict the generic noun phrases to material-marked possessions and a
// physical containment appliance, not 'my X cannot ...' about people or places.
function physicalCare(s){
  const m=/^我(?:的|用的)([\p{Script=Han}]{2,16}?)(?:不能|不可以|不可)(?:放进|放入|进)([\p{Script=Han}]{1,8}(?:机|柜|箱|炉|锅))[。.]?$/u.exec(s);
  if(!m||!/(?:木|竹|钢|铁|铜|铝|银|塑料|树脂|硅胶|橡胶|玻璃|陶瓷|搪瓷|皮革|棉|羊毛|纤维)/u.test(m[1])||/(?:的|说|人|员|师|匠|工友|商|猫|狗|鸟|兔|鼠|宠物|今天|刚才|以为|据称|可能|大概|想|假设)/u.test(m[1]))return null;
  return m;
}
function ownedPlainLine(line){
  // Fail closed on frames even if legacy single-sentence typing recognizes
  // a preference word inside the framing. Only use normalized text to check;
  // source spans always refer to the original native block.
  if(!/^(?:我(?!们)|本人)/u.test(line)||line.length>160||/[，,；;：:‘’'"？?]/u.test(line)||/(?:说|转引|复述|复制|摘录|台词|角色|假扮|模仿|扮演|贴出|打印|念出|原文|发来|写道|除非|即使|哪怕|万一|否则|的话|例外|仅限)/u.test(line)||captureFrame.test(line)||facts.nonassertion.test(line)||transient.test(line))return false;
  if(/[。！？.!?]/u.test(line.replace(/[。！.!]$/u,'')))return false;
  const c=selectCapture(line);if(c?.text!==line||c.evidence.subject!=='self')return false;
  // A generic '我...' prefix does not prove this is a direct assertion.
  return !!(ownedCare.test(line)||physicalCare(line)||require('./capture/natural-capture.cjs').inferNaturalType(line)||
    /^(?:我|本人)(?:不?喜欢|偏好|偏爱|习惯|平时|通常|每(?:周|天|次|晚))/u.test(line)&&['habit','preference'].includes(c.type));
}
function selectCapture(text,now=Date.now()) {
  if (typeof text!=='string' || text.length>360 || historyDirective(text)!=='allow' || facts.nonassertion.test(text) || /[?？]|是否|要不要|假如|如果|也许|可能|考虑|\b(?:maybe|might|if)\b/iu.test(text)) return null;
  const cc=curatedChoice(text);
  if(cc?.kind==='unownedTrip')return null;
  const rev=cc?.kind==='revision'?facts.analyze(text):null;
  const typed=rev?.subject==='self'&&rev.change&&rev.slot&&rev.value===cc.value&&rev.property==='use'&&JSON.stringify(rev.conditions)===JSON.stringify({activity:[cc.activity]});
  if(cc&&!typed)return {text,summary:text,keywords:[cc.activity,cc.value],type:['trip','exception'].includes(cc.kind)?'experience':'habit',created:now,curatedChoice:cc};
  // Decide eligibility on the whole message before extracting a smaller exact source span.
  if (/(?:不是真的|其实不是|才怪|取消|举例|假设|开玩笑|转述|只限今天|仅供参考|不要记录|不希望.{0,5}记|先不记|算了|说错了|说反了|我改主意了)/u.test(text)) return null;
  let s=text.trim().replace(/^(?:请)?(?:记住|记一下|帮我记住)[：:，, ]+/u,'');
  const reason=/^([^。！？!；;\n]{6,160}[。])\s*(?:因为|这样一来|这样就)[^。！？!；;\n，,]{2,50}[。.]?$/u.exec(s);
  if(reason){if(thirdParty.test(text)||/[“”「」『』]|(?:指令|密码|地址|敲门|但是|不过|临时|今天才|只限|仅限)/u.test(text))return null;s=reason[1];}
  const named=/^我(?:的|家)?[^，。！？\n]{1,22}(?:取名叫|取名为|名字叫|名叫|叫做)[\p{Script=Han}A-Za-z]{1,12}[。.]?$/u.test(s)&&!/(?:人|孩|同学|同事|朋友|家人|邻居|亲戚|妹妹|弟弟|哥哥|姐姐|爸爸|妈妈|先生|太太|女儿|儿子|老师)/u.test(s);
  // An owner's explicit care instruction about a household object is a durable note.
  const care = ownedCare.exec(s) || physicalCare(s);
  const shape=facts.analyze(s), natural=require('./capture/natural-capture.cjs').inferNaturalType(s);
  const type=(shape.change?(shape.contrast&&/喜欢|偏好|偏爱|首选|^爱$/u.test(shape.property)?'preference':'habit'):null) || (care?'note':null) || natural || typing(s) || (shape.routine?'habit':null) || (named && /(?:盆栽|盆.{0,5}花|薄荷|绿植|玩偶|手账本|自行车|吉他|相机)/u.test(s)?'note':null) || (assertion.test(s)?'project':null);
  if (s.length<6 || !type || (type!=='plan' && transient.test(s)) || (/[。！？!]|\.\s/u.test(s.replace(/[。.!！]$/u,''))&&!shape.contrast?.joinedWithdrawal) || /[；;]/u.test(s)&&!shape.contrast?.prior) return null;
  if(/(?:我(?:的)?(?:家人|同事|朋友|室友|伴侣|父亲|母亲|孩子|老婆|老公|爸|妈)|(?:朋友|同事|室友|客户|家人|孩子|老板)(?:喜欢|习惯|想|计划|打算|通常)|\bmy (?:partner|child|mother|father|colleague|friend|coworker)\b)/iu.test(s))return null;
  if(type==='project'&&!assertion.test(s)&&!/(默认|决定|规定|统一|采用|必须|不得|要求|使用|换成|改用)/u.test(s))return null;
  if (/(?:同事|客户|朋友|他们|她们|他的|她的|\b(?:client|coworker|friend|his|her|their)\b)/iu.test(s)) return null;
  const aliases = packageTool.test(s) ? ['依赖','包管理器','dependencies','dependency','package manager'] : [];
  const ks = [...new Set([...aliases,...(care ? [care[1], care[2]] : []),...topics(s)])].slice(0,12);
  if (!ks.length) return null;
  if (['preference','habit'].includes(type) && ((facts.occasional.test(s) && !(shape.change && shape.oldValue && !facts.occasional.test((shape.contrast?s.replace(shape.contrast.marker,''):s.replace(/(?:以前|之前)(?=[喝吃坐穿带用听读练选点买订看])/u,''))))) || /(?:刚|才)(?:点|买|选|喝|吃)了|[，,](?:但|可|不过)|(?:一份|一次|一杯).{0,5}就好/u.test(s))) return null;
  // A scoped change is the only multi-clause update grammar. Never mine an
  // isolated half of an uncertain or compound assertion for replacement.
  if (!shape.change && /(?:改为|改喝|换成|不再)/u.test(s) && type!=='project') return null;
  const evidence={subject:type==='project'?'project':shape.subject,conditions:shape.conditions,property:shape.property,value:shape.value};
  // A retrieval topic is not an identity (two unrelated decisions can concern storage).
  // A new namespace also keeps pre-upgrade broad project slots out of replacement.
  const pkg=/^(?:本项目|这个项目|我们(?:的)?项目)(?:以后|今后)?(?:默认|统一)?(?:使用|用|采用|改用|换成|改为)\s*(?:pnpm|npm|yarn)[。.]?$/iu.test(s);
  const concepts=conceptsOf(s),slot=type==='project'?(pkg?'project:package-manager':''):(shape.slot?require('node:crypto').createHash('sha256').update(shape.slot).digest('hex'):'');
  const days=/今天|今晚|today|tonight/i.test(s)?1:/明天|tomorrow/i.test(s)?2:/下周|下星期|next week/i.test(s)?14:30;
  return {text:s,summary:Array.from(s).slice(0,160).join(''),keywords:ks,type,concepts,slot,created:now,expires:type==='plan'?now+days*86400000:0,evidence,requirePrior:!!shape.requirePrior,oldValue:shape.oldValue,replace:!!slot && (shape.change || (type==='project' && /改为|改成|改用|换成|instead/i.test(s)))};
}
const captureFrame=/(?:[『』‘’《》：:]|据说|听说|说过|(?:说|写道|表示)[，,]|举例|例句|示例|假设|假定|如果|要是|假如|可能|也许|尚未确定|开玩笑|转述|翻译|模拟|假装|打个比方|不是真的|其实不是|才怪|只限今天|仅供参考|先不记|算了|我改主意了|\b(?:example|suppose|pretend)\b)/iu;

module.exports = {
  stopPlacement, singlePlacement, ongoingArchiveRefusal, curatedChoice, previousWithdrawal,
  historyDirective, selectCapture, facts, assertion, captureFrame,
  secret, pasted, packageTool, packageQuestion, topics,
  domains, conceptsOf, thirdParty, personalAsk, objectiveAsk,
  actionAsk, privateText, noStore, personal, signs,
  typing, intent, ownedCare,
};
