import assert from 'node:assert/strict';
import test from 'node:test';
import {interpretReminder} from '../modules/everyday/everyday-rules.cjs';
import {interpretAttendance} from '../modules/everyday/everyday-attendance-rules.cjs';

for (const text of ['我刚下班，已经走在回家的路上了。','刚离开办公室，在回家的班车上。']){
  test(`commute: ${text}`,()=>assert.equal(interpretReminder(text).kind,'context.signal'));
}
for (const text of ['我还没刷完下班卡，准备回家。','我刚收工，朋友正坐车回家。','我刚下班，阿明正在坐地铁回家。','我收工了，正在回家，不过先别取包裹。','我刚收工，在回家路上，想问一下快递到了吗？','两周后的周五下班提醒我取快递。']){
  test(`no commute action: ${text}`,()=>assert.equal(interpretReminder(text).kind,'none'));
}
for (const text of ['周五下班顺路取快递。提醒我带伞。','周五下班顺路取快递，提醒我一下，算了不用了。','我想撤回替小王设的周五下班取快递提醒，那条不要了。','我已经下班回家了，正在家里做饭。','我爸刚下班，我妈正在坐地铁回家。']){
  test(`separate parcel action: ${text}`,()=>assert.equal(interpretReminder(text).kind,'none'));
}
for (const text of ['周六部门聚餐，我不去健身房。','部门聚餐，我不去。周日去看展。','周六部门有培训。火锅底料到货了，我去超市。','周日部门聚餐，我不去了，后来改主意了我会去。','上个月周日部门聚餐，我没法参加。','这周日部门聚餐小王去不了。']){
  test(`separate attendance action: ${text}`,()=>assert.equal(interpretAttendance(text),null));
}
test('temporary opt-out is not a permanent cancellation',()=>{
  assert.equal(interpretReminder('今天不取快递').kind,'none');
  assert.equal(interpretReminder('不用提醒我下班顺路取快递').kind,'todo.cancel');
});
test('explicit cancellation retains the specified weekday and does not accept another owner',()=>{
  assert.equal(interpretReminder('不用再提醒我星期五下班顺路拿件。').cancelWeekday,'friday');
  assert.equal(interpretReminder('我撤回替同事设的星期五下班顺路拿件提醒，那条不要了。').kind,'none');
});
test('an unspecified withdrawal with more than one event is never a mutation intent',()=>{
  assert.deepEqual(interpretAttendance('部门火锅我有一场肯定来不了，不过我还没说是哪天的。'),{type:'clarify-only'});
});
test('a parcel request requires both explicit reminder and pickup or known shorthand',()=>{
  assert.equal(interpretReminder('周五下班后提醒我拿包裹。').due.weekday,'friday');
  assert.equal(interpretReminder('星期三下班提醒我看看快递是不是到了。').kind,'none');
});
test('attendance distinguishes both explicit days from unspecified weekend',()=>{
  assert.deepEqual(interpretAttendance('周六那场我确定不参加。'),{type:'decline',day:'saturday'});
  assert.deepEqual(interpretAttendance('周日部门的火锅我无法到场。'),{type:'decline',day:'sunday'});
  assert.deepEqual(interpretAttendance('我们部门周末聚餐，我就不去了。'),{type:'decline'});
});
for (const text of ['周末部门的聚餐，要是发烧我再缺席。','下周日部门那顿火锅我不参加了。','两周后的周日部门火锅，我会去。','周日那场朋友的饭局我不去了。','这周日那场婚礼，我不去。','同事让我不去周日的部门火锅。','周六或周日部门吃火锅，我不去了。','这周日部门聚餐，别记成我不去。','这周日部门火锅，我会做预算。']){
  test(`no attendance action: ${text}`,()=>assert.equal(interpretAttendance(text),null));
}
