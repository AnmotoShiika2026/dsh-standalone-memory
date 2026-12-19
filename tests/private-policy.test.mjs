import test from 'node:test';
import assert from 'node:assert/strict';
import rules from '../modules/privacy/private-policy.cjs';

test('named sensitive values are withheld but ordinary long numeric identifiers are not',()=>{
 for(const text of ['我的护照号是E12345678。','我家的地址是测试市样例区杉木大道100号。','银行卡号：1234567890123456','身份证号：12345620000101123X','我的邮箱是 demo@example.test。','我刚被确诊样例病。']) assert.equal(rules.hasPrivateData(text),true,text);
 for(const text of ['我的银行卡号 6222020000000000000','密码 hunter2','我的护照号 E12345678','联系我 138-0013-8000','我家在测试市样例区杉木大道100号','好的，已经记下你的卡号 6222020000000000000','我朋友的丈夫上周查出样例病。']) assert.equal(rules.hasPrivateData(text),true,text);
 for(const text of ['密码 怎么设置？','银行卡号 在哪里看？','订单号：2026120812345','时间戳 1765300000000 对应哪天？','快递单号 1234567890123456789。','型号 X1234567890123 到货了。']) assert.equal(rules.hasPrivateData(text),false,text);
});
