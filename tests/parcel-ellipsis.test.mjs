import test from 'node:test';
import assert from 'node:assert/strict';
import { interpretReminder } from '../modules/everyday/everyday-rules.cjs';
import { decideReminder } from '../modules/everyday/everyday-reminder.cjs';

// Synthetic Monday, with no stored reminders or host dependencies.
const at = Date.parse('2030-01-07T10:00:00+08:00');
const timeZone = 'Asia/Shanghai';
const plan = '我周四下班后要去取包裹';
const alert = '等我动身回家时才提醒我';

for (const [label, text] of [
  ['名词性计划与时机限制', '帮我记下本星期四的取件安排：下班回家路上提醒我，别在我还在单位时发。'],
  ['前置计划与途中', '这个周四包裹得领一下，等我收工走在回家路上再提醒我。'],
  ['前置主题与回程', '本周四包裹我打算等收工回家时拿，到我开始往家走才喊我。'],
  ['前置地点与能力', '包裹在回家途中可以取到。星期四收工后，我开始回家再提醒我。'],
  ['到件及顺路', '我星期四有个包裹到站，收工后正好顺路，记得提醒我。'],
  ['到件及本人回程', '周四我的快递会到，下班回家顺路，提醒我。'],
  ['前置指令与冒号', '请给我设一个提醒：周四收工后顺便去领包裹。'],
  ['前置指令与半角冒号', '提醒我: 本周四下班回家途中取件。'],
  ['指定代收点', '周四我收工顺道到代收点领包裹，回家途中再提醒我。'],
  ['本周加星期', '本周星期四我收工后去领包裹，回家时提醒我。'],
  ['这周加礼拜', '这周礼拜四下班取件，回家路上提醒我。'],
  ['带周范围和地点', '这周星期四收工顺道去代收点领件，到我回家途中时提醒我一声。'],
  ['前置指令与复合周', '给我设个提醒：这个星期的周四下班去取包裹。'],
  ['指定驿站', '本周四下班我得去驿站取件，等我往家走时提醒我。'],
  ['地点与前置指令组合', '给我加条提醒：本周四收工去取件柜拿快递。'],
  ['同句省略', plan + '，' + alert + '。'],
  ['相邻两句省略', plan + '。' + alert + '。'],
  ['换用拿快递', '我周四下班后要去拿快递。' + alert + '。'],
  ['换用领件', '我周四下班后要去领件。' + alert + '。'],
  ['明示补语对照', '周四下班后，' + alert + '取包裹。'],
]) {
  test('下班取件应建档：' + label, () => {
    const intent = interpretReminder(text);
    const decision = decideReminder({ at, timeZone, intent, pending: [] });
    assert.equal(decision.action, 'create', text + ' → ' + intent.kind);
    assert.equal(intent.kind, 'todo.request');
    assert.equal(intent.actor, 'owner');
    assert.equal(intent.explicit, true);
    assert.equal(decision.subjectKind, 'parcel');
    assert.equal(decision.condition, 'after-work');
    assert.equal(decision.date, '2030-01-10');
    assert.equal(decision.zone, timeZone);
  });
}

for (const [label, text] of [
  ['前置指令另有任务', '给我设个提醒：周四下班去取药，顺便领包裹。'],
  ['前置指令与过去事实', '给我设个提醒：周四下班已经领了包裹。'],
  ['非本人前置指令', '提醒我：周四收工后室友去驿站取件。'],
  ['前置指令否定取件', '提醒我：周四下班不要去取件。'],
  ['前置指令与跨句借用', '给我加条提醒。周四收工去取包裹。'],
  ['他人的指令', '同事给我设个提醒：周四下班去取件。'],
  ['取件位置不是动作', '周四下班去取件柜，回家路上再提醒我。'],
  ['取件地点另有任务', '我周四下班去驿站寄快递，回家再提醒我。'],
  ['取件地点并列任务', '我周四下班去驿站拿包裹再缴费，回家再提醒我。'],
  ['寄件而非取件', '我周四下班后要去寄包裹。' + alert + '。'],
  ['到件但没有顺路意图', '我周四有个快递到，下班时提醒我。'],
  ['顺路但取件为他人', '周四我同事有个快递到，下班正好顺路，提醒我。'],
  ['顺路但没授权', '周四我有个包裹到，收工正好顺路。'],
  ['顺路另有任务', '周四我有个包裹到，收工顺路去取药，提醒我。'],
  ['否定顺路', '我周四有个快递到，收工不顺路，提醒我。'],
  ['只有到件信息', '我周四下班后有包裹到站。' + alert + '。'],
  ['提醒另有补语', plan + '。' + alert + '关灯。'],
  ['提醒被否定', plan + '。我动身回家时别提醒我。'],
  ['否定动作', '周四下班我不去取快递，' + alert + '。'],
  ['另有任务', plan + '。我还得给家人打电话，' + alert + '。'],
  ['另一人计划', '周四下班室友去取包裹，' + alert + '。'],
  ['接收者之外的人', plan + '。等同事动身往家走时再提醒我。'],
  ['取件被取消', plan + '。不过已经不用取了，' + alert + '。'],
  ['提醒的补语在下个分句', plan + '，' + alert + '，先给客户回电话。'],
  ['只有计划', plan + '。'],
  ['取件人是室友', '室友周四下班后要去取包裹。' + alert + '。'],
  ['动身的是室友', plan + '。等室友动身回家时才提醒我。'],
  // “记下星期四” can also mean the Thursday of next week. Never assume this week.
  ['记下与下星期歧义', '帮我记下星期四的取件安排：下班回家路上提醒我，别在我还在单位时发。'],
  ['未来周范围', '下周星期四下班后领包裹，回家时提醒我。'],
  ['冲突星期', '本周星期四或周五收工去取件，回家时提醒我。'],
  ['没有星期几', '这周下班去驿站领件，回家途中提醒我。'],
  ['复合日期遮不住否定', '这周礼拜四下班不去领包裹，回家路上提醒我。'],
  ['复合日期不引入第二任务', '这周星期四下班取件再取药，回家时提醒我。'],
  ['明确下周', '帮我记下下周四的取件安排：下班回家路上提醒我。'],
  ['过去的计划', '我上周四下班后要去取包裹。' + alert + '。'],
  ['已经拿到', '我周四下班已经拿到快递了。' + alert + '。'],
  ['完成态前置', '周四快递我已经拿到了。下班回家提醒我。'],
  ['否定回家时机', plan + '，' + alert + '，别在回家路上发。'],
  ['已经取完', '我周四下班后已经取完包裹了。' + alert + '。'],
  ['缺少下班条件', '我周四要去取包裹。' + alert + '。'],
]) {
  test('不应借用前文建取件档：' + label, () => {
    const intent = interpretReminder(text);
    assert.notEqual(intent.kind, 'todo.request', text);
    assert.equal(decideReminder({ at, timeZone, intent, pending: [] }).action, 'none', text);
  });
}
