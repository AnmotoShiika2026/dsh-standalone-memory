'use strict';
const allow='确认加密保存', deny='不保存私密信息';
function privateDecision(raw){
 if(typeof raw!=='string')return null;
 return raw===allow?'save':raw===deny?'decline':null;
}
// Detect disclosed values rather than ordinary discussion about privacy/security.
// Never use the normalized form as the stored original.
function hasPrivateData(raw){
 if(typeof raw!=='string')return false;
 const t=raw.normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/gu,'');
 return /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-[\w-]{12,}|gh[pousr]_[\w]{12,}|github_pat_[\w]{12,}|AKIA[A-Z0-9]{16})\b|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?<!\d)(?:\+?86[ -]?)?1[3-9]\d{9}(?!\d)|(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dX](?!\d)|(?:[?&](?:access_token|api_key|password|secret)=)[^\s&#]+/iu.test(t)
  || /(?:密码|口令|验证码|私钥|密钥|访问令牌|身份证号?|护照(?:号码|号)|银行卡号?|住址|家庭地址|我家(?:的)?地址|手机号|电话号码|病历号|诊断结果|工资|月薪|收入|性取向|\b(?:password|passcode|api[ _-]?key|access token|private key|phone number|home address|salary|diagnosis)\b)\s*(?:[:=]|为|是|\bis\b)\s*[^\s?!？。！；;]/iu.test(t)
  || /(?:我家住(?:在)?|我住在)[^\s，,。！？?]{3,}(?:省|市|县|区|镇|路|街|巷|栋|号|室)|(?:我|本人)(?:最近|刚刚|刚|去年|今年|曾经)?(?:被确诊|确诊了?|被诊断为|患有)[^\s，,。！？?]{2,}/u.test(t);
}
module.exports={hasPrivateData,privateDecision,allow,deny};
