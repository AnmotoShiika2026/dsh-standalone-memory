import test from 'node:test';
import assert from 'node:assert/strict';
import rules from '../private-policy.cjs';

test('named sensitive values are withheld but ordinary long numeric identifiers are not',()=>{
 for(const text of ['我的护照号是E12345678。','我家的地址是测试市样例区杉木大道100号。','银行卡号：1234567890123456','身份证号：12345620000101123X','我的邮箱是 demo@example.test。','我刚被确诊样例病。']) assert.equal(rules.hasPrivateData(text),true,text);
 for(const text of ['订单号：2026120812345','时间戳 1765300000000 对应哪天？','快递单号 1234567890123456789。','型号 X1234567890123 到货了。']) assert.equal(rules.hasPrivateData(text),false,text);
});
