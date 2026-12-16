'use strict';

const days = { 六: 'saturday', 日: 'sunday', 天: 'sunday' };
const weekday = /(?:周|星期|礼拜)([六日天])/gu;
const monthDay = /(\d{1,2})月(\d{1,2})[日号]/gu;
const weekend = /周末|(?:本|这)周(?![一二三四五六日天])/u;
const department = /部门|组里|我们组|我们科|科室/u;
const hotpot = /火锅(?!底料|券)|涮锅/u;
const gathering = /聚会|聚餐|聚一聚|聚个餐|团建|约(?:好)?的那顿/u;
const demonstrative = /[这那](?:一)?(?:场|顿|桌|次|个|天)/u;
const reference = /^(?:(?:这|本|这个)?(?:周末|(?:周|星期|礼拜)[六日天])|\d{1,2}月\d{1,2}[日号])的?[这那](?:一)?(?:场|顿|桌|次|个|天)/u;
const otherEvent = /(?:家里|家庭|亲戚|朋友|同学|邻居|室友)(?:的|那场|那顿|约|吃|聚会|聚餐)|婚礼|演出|面试|球赛/u;
const unsupportedDate = /(?:上|下)(?:上|下)?(?:个)?(?:周|星期|礼拜|月)|去年|前年|明年|(?:周|星期|礼拜)[一二三四五]|明天|后天|昨天|前天|[两一二三四五六七八九十几]个?(?:周|星期|礼拜)(?:以|之)?[前后]/u;
const conditional = /假如|假设|如果|倘若|要是|万一|除非|说不准|不确定|不知道|说不好|可能|大概|也许|或许|估计|不一定|暂定|还没(?:决定|定)|等.{0,14}(?:再看|确定)/u;
const report = /转述|转发|据说|听说|代转|告诉我|原话|例如|举例|练习|(?:他|她|同事|朋友|组长|主管|领导|小\p{Script=Han})说|(?:让|叫|劝|问|建议)我(?:也|就)?(?:来|去|不|出席|参加|缺席)/u;
const optOut = /(?:别|不要|不用|不必)(?:(?:再|重复|替我|给我|帮我|把我|先|现在))*?(?:记|登记|标(?:记|成)|说|查|当真|改(?:我|名单|出席|记录)|更新|划掉|删掉)|(?:别|不要|不用|不必)(?:替|帮|给)我改|(?:还是|想|会|要)自己(?:跟|联系|处理)|(?:撤回|收回).*(?:话|句|缺席|不去|不参加)|不作数/u;
const eventChange = /取消|改期|推迟|延期/u;
const unchanged = /^(?:[^我]{0,12})?(?:不用动|不用减|别改|照去|照旧|不变|照常参加|正常到)(?:了|吧)?$/u;
const unidentified = /(?:一场|一顿|一桌|一个)(?!都|也)|哪(?:一)?(?:天|场|顿|桌)|有(?:场|顿|桌)/u;
const pluralEvents = /[两二多](?:场|顿|桌)|好几(?:场|顿|桌)/u;
const history = /(?:先前|本来|之前|原先|原本|原来|早先|刚才)(?:都)?(?:说|报|以为|答应)/u;

const timeText = s => s.replace(weekday, '').replace(monthDay, '').replace(/(?:这|本|这个)?周末|这周|本周|晚上|中午|上午|下午/gu, '').replace(/^(?:这|本|这个)$/u, '');
function dateOf(s) {
  if (unsupportedDate.test(s) || /[0-9]|[一二三四五六七八九十]+[号]/u.test(s.replace(monthDay, ''))) return null;
  const dates = [...new Set([...s.matchAll(monthDay)].map(([, m, d]) => `${+m}-${+d}`))];
  const weekdays = [...new Set([...s.matchAll(weekday)].map(([, d]) => days[d]))];
  if (dates.length + weekdays.length > 1) return null;
  if (dates.length) {
    const [m, d] = dates[0].split('-').map(Number);
    if (m < 1 || m > 12 || d < 1 || d > [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]) return null;
    return { monthDay: dates[0] };
  }
  return weekdays.length ? { day: weekdays[0] } : {};
}

// The event can precede a predicate as its topic or follow it as its object.
// Only recognize a bounded event phrase on either side; don't pool tokens from
// arbitrary mentions, destinations, or other actors elsewhere in the turn.
const offTopic = /健身房|超市|医院|修水管|看展|逛街|接人|问(?:组织|同事)|做预算|查(?:时间|地址)|培训|开会|底料|火锅券/u;
const eventAction = /取消|改期|推迟|延期|不吃(?!火锅)|不带|我不|我还|去不了|来不了|提到|聊到|问起/u;
const eventEnd = /(?:火锅(?:局|饭局|聚餐|聚会)?|涮锅|聚餐|聚会|聚一聚|团建|那顿|[这那](?:一)?[场顿桌次])(?:的事|的安排)?(?:只是)?$/u;
const correction = /改主意|反过来|还是(?:会|要|去|来|参加|到场|出席)|改成参加|不是不去|不去不行/u;
function eventOf(s, object = false) {
  if (!s || s.length > 46 || otherEvent.test(s) || offTopic.test(s) || eventAction.test(s) || report.test(s)) return null;
  const pot = hotpot.test(s) && (!/火锅店/u.test(s) || gathering.test(s));
  const dept = department.test(s);
  const explicit = dept && (pot || gathering.test(s) || demonstrative.test(s) && /(?:吃|涮)/u.test(s));
  if (!explicit && !(!object && reference.test(s) && /^.{0,15}(?:场|顿|桌|次|个|天)(?:的安排)?$/u.test(s))) return null;
  const date = dateOf(s);
  if (!date) return null;
  return { date, window: weekend.test(s), deictic: demonstrative.test(s), dept, pot };
}

const owner = '(?:我(?:的变动是|能确定的是我|自己|本人|人|那份)?(?:(?:这|本|这个)?(?:周末|(?:周|星期|礼拜)[六日天]))?(?:有事)?)';
const onset = '(?:这次|这回|这顿|那天|那次|只|也|就|确实|确定|确认|肯定|正式|已经|现在|到时|真|得|要|只好|只能|决定|答应|刚|都|不再|暂且|就得|有?一[场顿桌])*';
const unable = '(?:不会|不能|无法|没法|不再|不)(?:去|到场|到|参加|出席|来|跟|随)|(?:去不(?:了|成)|来不了|到不了|参加不了|出席不了|赶不过去)(?:了)?|缺席|请假|退出|退掉';
const attend = '(?:会|能|愿意|要|准备|打算)?(?:正常|照常|照样|仍然)?(?:参加|出席|到场|到|来|去|跟|随|和)|报(?:了)?名|填了报名表';
const tailParticles = /(?:去)?(?:了|啦|咯|吧|哈|呢)*$/u;
const act = (source) => new RegExp(`^(${owner})?(?:${onset})(?:${source})`, 'u');
const decline = act(unable);
const commit = act(attend);
const rosterDecline = /^(?:把我(?:从(?:到场|出席|参加|报名)?名单里)?(?:划掉|删掉|去掉)|把我(?:的)?出席(?:状态)?改成缺席|(?:记|登记|标记|算)我(?:为)?(?:缺席|请假)|(?:不给|别给|不必给)我留位|(?:名单|人数)(?:里|上)?(?:减|去掉|删掉)我(?:一个)?|(?:给我|帮我|替我)(?:标成|改成|记成)(?:不去|不来|缺席)|(?:没有|不算)我(?:了)?|我那份(?:就)?不算(?:了)?)/u;
const rosterCommit = /^(?:我(?:刚|已经)?跟(?:组织的)?(?:大伙儿|大家|他们|同事|组织者)(?:说了)?(?:报了名|我(?:会|能)(?:来|到|出席|参加))|我(?:已经)?答应(?:跟|和)(?:大伙儿|大家|他们)一起(?:吃|去)|(?:也)?算我一个|(?:定|订)座(?:时候|时)?(?:已经)?把我算进去了|(?:里头|其中)有我|我留了位)/u;
const ordinal = /^(?:第[一二三四五六七八九十\d]+|前一|后一|最后一)[场顿桌次](?:也就是)?/u;
const one = /^(?:了)?(?:一|有一)[场顿桌次](?:了)?$/u;
const intro = /^(?:(?:这回|这次|这两[场顿桌]|两[场顿桌]里|只是|只有|只|而|但|但是|不过|也就是|现在|确定了|我(?:本人|自己)?(?:的变动是|能确定的是)))*$/u;

function semantics(clause, context, vague, scoped = false) {
  // Try the owner's predicate after an event topic or at the start, including
  // an explicit event object. An implicit subject needs an event or a roster
  // operation that already names the speaker; it does not inherit a third party.
  for (let pos = 0; pos < clause.length; ++pos) {
    const lhs = clause.slice(0, pos);
    const rhs = clause.slice(pos);
    const topic = eventOf(lhs);
    if (!topic && !intro.test(timeText(lhs))) continue;
    for (const [type, pattern] of [['decline', rosterDecline], ['decline', decline], ['create', rosterCommit], ['create', commit]]) {
      const m = rhs.match(pattern);
      if (!m) continue;
      const plain = pattern === decline || pattern === commit;
      if (plain && !m[1] && topic && !eventEnd.test(lhs) && !/只是$/u.test(lhs)) continue;
      if (plain && !m[1] && type === 'create' && !context?.speaker && !/^(?:打算|准备|决定|确认)/u.test(m[0])) continue;
      const tail = rhs.slice(m[0].length).replace(tailParticles, '');
      const object = eventOf(tail.replace(ordinal, ''), true);
      if (tail && !object && !one.test(tail) && !(vague && unidentified.test(tail) && /^一?[场顿桌次]/u.test(tail))) continue;
      if (topic && object) continue;
      if (scoped && ((!context?.speaker && plain && !m[1]) || (topic && !bareTopic(lhs)) || (object && !bareTopic(tail)))) continue;
      const frame = topic ?? object ?? context?.event;
      if (!frame) continue;
      if (plain && !m[1] && !topic && !object && !context?.speaker && !/^(?:现在|正式|确定|确认|决定)/u.test(m[0])) continue;
      const date = dateOf(clause.replace(ordinal, ''));
      if (!date) continue;
      const ownDate = !!(date.day || date.monthDay);
      const frameDate = frame.date.day || frame.date.monthDay;
      if (!topic && !object && ownDate && frameDate && frameDate !== (date.day || date.monthDay)) continue;
      if (type === 'create' && !frame.pot) continue;
      return { type, frame, date: ownDate ? date : frame.date,
        window: frame.window || (!!(topic || object) && weekend.test(clause)), vague: one.test(tail) };
    }
  }
  return null;
}

const {affirmed} = require('./everyday-commitment.cjs');

// A closed background clause may contribute a topic, never a decision. Keep
// the rest of the turn intact for the shared quote/retraction/intent checks.
const pastMarker = /先前|本来|之前|原先|原本|原来|早先|刚才/u;
const uncertain = /还没(?:决定|定)|(?:还)?(?:说不准|不确定|不知道|说不好|可能|大概|也许|或许|估计|不一定|暂定)/u;
const resolution = /^(?:但(?:是)?|不过)?(?:我(?:本人)?)?(?:现在|如今)?(?:我(?:本人)?)?(?:这次|这回)?(?:已经)?(?:确定|确认|决定|正式)(?:了)?/u;
const absentPredicate = new RegExp(unable + '|赶不上', 'u');
const historicalPredicate = new RegExp(absentPredicate.source + '|(?:能|会)?(?:去|来|参加|出席|到场|赶上)', 'u');
const thirdParty = /^(?:他|她|同事|朋友|组长|主管|领导|小\p{Script=Han})(?:刚才)?(说)?/u;
const remains = /(?:照常|照样|正常)(?:参加|出席|到场|来|去|到)|照旧|不变|照去/u;

// Never interpret action words or another actor as part of an event name.
function bareTopic(s) {
  if (!eventEnd.test(s) || !eventOf(s)) return false;
  const rest = timeText(s).replace(department, '').replace(hotpot, '').replace(gathering, '').replace(demonstrative, '');
  return /^(?:的|本|这|个|局|吃|组织|安排|一起|约好)*$/u.test(rest);
}

function scopedDecline(text) {
  if (/[？?]/u.test(text) || eventChange.test(text) || correction.test(text) || pluralEvents.test(text)) return null;
  const parts = text.split(/[，,：:。！!；;]/u).map(s => s.trim()).filter(Boolean);
  let background = parts.shift();
  if (!background || !parts.length) return null;
  let topic;
  if (bareTopic(background)) {
    topic = background;
    background = parts.shift();
  }
  let evidence = text;
  let ownerKnown = false;
  const actor = background.match(thirdParty);
  if (actor) {
    // Unquoted speech must end before the speaker can take over. A reported
    // date and event cannot supply either binding for the speaker's action.
    const other = background.slice(actor[0].length);
    const date = dateOf(other);
    if (!date || !(date.day || date.monthDay) || !absentPredicate.test(other)) return null;
    const rest = other.replace(absentPredicate, '').replace(/(?:他|她)(?:本人|自己)?/u, '')
      .replace(/确定|确认|肯定|已经|也/u, '').replace(/了$/u, '');
    if (timeText(rest) && !bareTopic(rest)) return null;
    if (actor[1]) {
      if (topic || !/^[。！!；;]/u.test(text.slice(background.length).trimStart())) return null;
      evidence = text.slice(actor[0].length);
    }
  } else {
    // Resolve only an adjacent historical uncertainty, not a hypothetical
    // or another actor's earlier statement. Retain its actual event phrase.
    const past = background.match(pastMarker);
    const doubt = background.match(uncertain);
    const now = parts[0]?.match(resolution);
    if (!past || !doubt || !now || past.index > doubt.index) return null;
    const subject = background.replace(pastMarker, '').replace(/说过?|以为/u, '').replace(uncertain, '')
      .replace(/能不能|会不会|去不去|能否|是否/u, '').replace(historicalPredicate, '')
      .replace(/我(?!们)(?:本人|自己)?/gu, '').replace(/了$/u, '');
    if (subject) {
      if (topic || !bareTopic(subject)) return null;
      topic = subject;
    }
    ownerKnown = /我(?!们)/u.test(background) || now[0].includes('我');
    evidence = text.replace(uncertain, '');
    parts[0] = parts[0].slice(now[0].length);
    if (!parts[0]) parts.shift();
  }
  if (!parts.length) return null;
  const introduction = parts[0].match(/^我(?:本人|自己)?(?:的变动是|能确定的是)/u);
  if (introduction) {
    ownerKnown = true;
    parts[0] = parts[0].slice(introduction[0].length);
    if (!parts[0]) parts.shift();
  }
  if (!topic && parts.length > 1 && bareTopic(parts[0])) topic = parts.shift();
  const decision = parts.shift();
  if (!decision || (!ownerKnown && !/我(?!们)/u.test(decision)) || /他|她|不是|并非|没说|小\p{Script=Han}/u.test(decision)) return null;
  const context = {event: topic && eventOf(topic), speaker: ownerKnown};
  if (!dateOf((topic ?? '') + decision)) return null;
  const action = semantics(decision, context, false, true);
  if (action?.type !== 'decline' || action.vague || !(action.date.day || action.date.monthDay)) return null;
  // An unchanged day is evidence of contrast, not another write. Do not
  // silently discard a conflicting decision or any unparsed remainder.
  if (parts.length) {
    const other = dateOf(parts[0]);
    const field = action.date.day ? 'day' : 'monthDay';
    if (parts.length !== 1 || !other?.[field] || other[field] === action.date[field] || !remains.test(parts[0])) return null;
    const rest = parts[0].replace(remains, '').replace(/我(?:本人)?/u, '');
    if (!/^(?:那场|那顿|这场|这顿|会|也|则|的)*$/u.test(timeText(rest)) && !bareTopic(rest)) return null;
  }
  const candidate = {type: 'decline', ...action.date};
  return affirmed(evidence, candidate, {report, conditional}) ? candidate : null;
}

function interpretAttendance(raw) {
  const candidate = attendanceCandidate(raw);
  if (candidate && (candidate.type === 'query' || affirmed(raw, candidate, {report, conditional}))) return candidate;
  if (typeof raw !== 'string' || raw.length > 120 || !raw.isWellFormed() || optOut.test(raw)) return null;
  return scopedDecline(raw.trim());
}

function attendanceCandidate(raw) {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (text.length > 120 || !text.isWellFormed() || /[“”‘’「」『』"]/u.test(text) || optOut.test(text)) return null;
  if (/^我(?:这)?周日有什么安排(?:来着)?[？?]?$/u.test(text)) return { type: 'query', day: 'sunday' };
  // Explicit corrections refer to a saved event, never create one.
  const restore=text.match(/^([^，,。！？?!；;]{1,46})[，,](?:我(?:改主意了|改变主意了)[，,])?(?:我)?(?:还是|仍然|改成)(?:会|要)?(?:参加|出席|到场|去|来)(?:了)?[。！!]?$/u);
  if(restore){
    const event=eventOf(restore[1]);
    if(event?.dept&&(event.date.day||event.date.monthDay))return {type:'restore',...event.date};
  }
  const ask=text.match(/^我(.{1,16}?)(?:还|仍)?(?:去|参加|出席)(.{1,30}?)(?:吗|么)[？?]?$/u);
  if(ask){
    const event=eventOf(`${ask[1]}${ask[2]}`);
    if(event?.dept&&(event.date.day||event.date.monthDay))return {type:'query',...event.date};
  }
  if (!department.test(text) && !/(?:周末|(?:周|星期|礼拜)[六日天])的?[这那]/u.test(text)) return null;
  // A conditional anywhere in the operative statement is not a decision. A
  // separate historical belief or third-party report is not the owner's action.
  const sentences = text.split(/[。！？!?；;]/u);
  const vague = department.test(text) && (pluralEvents.test(text) || /哪(?:一)?(?:天|场|顿|桌)/u.test(text));
  if (/[？?]/u.test(text) && !(vague && /哪(?:一)?(?:天|场|顿|桌)/u.test(text))) return null;
  const actions = [];
  for (const sentence of sentences) {
    let context = null;
    const clauses = sentence.split(/[，,：:]/u).map(s => s.trim()).filter(Boolean);
    for (let i = 0; i < clauses.length; i++) {
      let clause = clauses[i];
      if (correction.test(clause)) return null;
      // The disposal construction puts the withdrawn subset before the verb.
      // Normalize just that grammatical construction, not whole utterances.
      let subset = clause.match(/^我(?:得|要|决定)把(.{1,46}?)(?:里|中)(?:有)?(一[顿场桌])退(?:掉)?了?$/u);
      if (subset && eventOf(subset[1])) clause = `${subset[1]}我退出${subset[2]}`;
      if (context && /^(?:我|我本人)?(?:原先|先前|原本|本来|已经)(?:都)?报了名$/u.test(clause)) {
        context.speaker = true;
        continue;
      }
      if (context && /^(?:人数|名单)(?:已经)?报上了$/u.test(clause) && /^(?:里头|其中)有我$/u.test(clauses[i + 1] ?? '')) continue;
      if (context && /^是/u.test(clause) && eventOf(clause.slice(1))?.dept && !dateOf(clause)?.day && !dateOf(clause)?.monthDay) {
        context.event.dept = true;
        continue;
      }
      const next = clauses[i + 1] ?? '';
      const resolvedNow = /^(?:现在|这次|这回)?(?:确定|确认|已经决定|正式)/u;
      if (/^(?:不是说(?:要)?取消|不用给(?:大伙|大家)改安排)/u.test(clause) || unchanged.test(clause)) continue;
      if (report.test(clause)) {
        // A report followed by its content (including unquoted speech) has no
        // authority. Only a new sentence can reset the attribution.
        break;
      }
      const past = clause.match(history);
      if (past && (resolvedNow.test(next) || /^(?:得跟你改|改一下)/u.test(next))) {
        clause = clause.slice(0, past.index);
        if (!clause) continue;
      }
      if (conditional.test(clause)) return null;
      if (eventChange.test(clause) || (unsupportedDate.test(clause) && (department.test(clause) || context))) return null;
      if (unchanged.test(clause) || /^(?:得跟你改一下|我说下(?:最新)?安排|你给我记一下|给个准话|日历上帮我放一条|现在确定了|我有事)$/u.test(clause)) continue;
      // A bare ordinal does not pick a date; only a same-clause or immediate
      // explicit apposition can resolve what “第一场” refers to.
      if (/^(?:现在)?只?(?:退出|退掉)第/u.test(clause) && /^也就是/u.test(next)) {
        clause += next;
        i++;
      }
      const linked = semantics(clause, context, vague);
      if (linked) {
        actions.push(linked);
        context = { event: { ...linked.frame, date: linked.date }, speaker: true };
        continue;
      }
      // Do not retain an earlier decision past an unbound correction or
      // conflicting owner assertion, even across a sentence boundary.
      if (actions.length && (/^(?:更正|不对|改口|说错)/u.test(clause) ||
          /^(?:但是|但|不过|然而|其实).*(?:去|来|到场|出席|参加|缺席|决定|退出|改主意)/u.test(clause) ||
          /^(?:我(?:本人)?)?(?:最终|现在|其实|确定|决定|会|要|仍然|照常)+(?:去|来|参加|出席|到场)(?:了)?$/u.test(clause))) return null;
      const event = eventOf(clause.replace(/^也就是/u, ''));
      if (event && !eventAction.test(clause) && !/(?:去不了|来不了|不参加|退出|缺席|不出席|不来|不去)/u.test(clause)) {
        context = { event, speaker: false };
        continue;
      }
      if (context && !context.event.pot && /^吃(?:四川)?火锅$/u.test(clause)) {
        context.event.pot = true;
        continue;
      }
      // An unchanged day is not a new affirmative commitment. An unrelated
      // clause, actor or action closes the topic instead of exporting its date.
      if (context && /^(?:我有事|一场|一顿)$/u.test(clause)) continue;
      context = null;
    }
  }
  const declines = actions.filter(a => a.type === 'decline');
  if (vague && declines.some(a => a.vague || !(a.date.day || a.date.monthDay))) {
    return { type: 'clarify-only' };
  }
  const key = a => a.date.day || a.date.monthDay || '';
  const keys = list => new Set(list.map(key));
  const commits = actions.filter(a => a.type === 'create');
  if (declines.length) {
    if (keys(declines).size !== 1 || commits.some(a => !key(a) || !key(declines[0]) || key(a) === key(declines[0]))) return null;
    const { date, frame, window } = declines[0];
    if (date.day || date.monthDay || window || frame.deictic && frame.dept) return { type: 'decline', ...date };
    return null;
  }
  if (commits.length && keys(commits).size === 1 && key(commits[0])) return { type: 'create', kind: 'department-hotpot', ...commits[0].date };
  return null;
}

// Date selection is not an action. The host must bind it to a live pending
// request; only an explicit domain reference can survive intervening turns.
function attendanceReply(raw) {
  if(typeof raw!=='string'||raw.length>120)return null;
  const text=raw.trim().replace(/[。！!]$/u,'');
  const match=text.match(/^(?:(?:选|就是|是|指的是))?((?:(?:这|本)?(?:周|星期|礼拜)[六日天]|\d{1,2}月\d{1,2}[日号]))(?:的)?(?:[这那](?:一)?[场顿次]|(?:部门|组里|科室)(?:的)?(?:火锅(?:聚会|聚餐)?|聚会|聚餐)(?:[这那]场)?)$/u);
  if(!match)return null;
  const date=dateOf(match[1]);
  return date?{type:'selection',...date,explicit:department.test(text)}:null;
}
module.exports = { interpretAttendance, attendanceReply };
