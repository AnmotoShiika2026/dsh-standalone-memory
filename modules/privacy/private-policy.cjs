'use strict';
const allow='确认加密保存', deny='不保存私密信息';
function privateDecision(raw){
 if(typeof raw!=='string')return null;
 return raw===allow?'save':raw===deny?'decline':null;
}
// Keep the left boundary before the email local part to avoid rescanning long
// runs of identifier characters at every position. Never store normalized text.
const common=/-----BEGIN [A-Z ]{0,64}PRIVATE KEY-----|\b(?:sk-[\w-]{12,}|gh[pousr]_[\w]{12,}|github_pat_[\w]{12,}|AKIA[A-Z0-9]{16})\b|(?<![\w.+-])[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?<!\d)(?:\+?86[ -]?)?1[3-9]\d[ -]?\d{4}[ -]?\d{4}(?!\d)|(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dX](?!\d)|(?:[?&](?:access_token|api_key|password|secret)=)[^\s&#]+/iu;
const labeled=/(?:密码|口令|验证码|私钥|密钥|访问令牌|身份证号?|护照(?:号码|号)|(?:银行)?卡号|住址|家庭地址|我家(?:的)?地址|手机号|电话号码|病历号|诊断结果|工资|月薪|收入|性取向|\b(?:password|passcode|api[ _-]?key|access token|private key|phone number|home address|salary|diagnosis)\b)\s*(?:[:=]|为|是|\bis\b)\s*[^\s?!？。！；;]/iu;
const spaced=/(?:银行卡号?|卡号|身份证号?|手机号|电话号码)[ \t]+\d(?:[ -]?\d){5,18}(?!\d)|护照(?:号码|号)[ \t]+[a-z]{0,3}\d{5,12}(?![a-z0-9])|(?:密码|口令|验证码|私钥|密钥|访问令牌|\b(?:password|passcode|api[ _-]?key|access token|private key)\b)[ \t]+[\x21-\x7e]{4,}(?![\x21-\x7e])/iu;
const personal=/(?:我家(?:住(?:在)?|在)|我住在)[^\s，,。！？?]{2,100}(?:省|市|县|区|镇|路|街|巷|栋|号|室)|(?:我(?:的?(?:朋友|丈夫|妻子|家人|父亲|母亲)(?:的(?:丈夫|妻子|家人|父亲|母亲))?)?|本人)(?:最近|刚刚|刚|去年|今年|曾经|上周|上个月)?(?:被确诊|确诊了?|被诊断为|查出|患有)[^\s，,。！？?]{2,100}/u;
function hasPrivateData(raw){
 if(typeof raw!=='string')return false;
 const t=raw.normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/gu,'');
 return common.test(t)||labeled.test(t)||spaced.test(t)||personal.test(t);
}
module.exports={hasPrivateData,privateDecision,allow,deny};
