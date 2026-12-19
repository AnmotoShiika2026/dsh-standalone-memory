import {types} from 'node:util';

// The host's optional transport metadata is not an authorization token and is
// never copied into a quote. Only accept ordinary serialized data properties.
function record(value, required, optional = []) {
  if (!value || typeof value !== 'object' || types.isProxy(value)) return false;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  return required.every(k => Object.hasOwn(value, k)) && Reflect.ownKeys(value).every(k => {
    if (!required.includes(k) && !optional.includes(k)) return false;
    const d = Object.getOwnPropertyDescriptor(value, k);
    return d.enumerable && Object.hasOwn(d, 'value');
  });
}
const cleanString = (v, max) => typeof v === 'string' && v.isWellFormed() && v.length > 0 && v.length <= max && v.trim() === v && !/[\u0000-\u001f\u007f]/u.test(v);
function nativeSource(src) {
  return record(src, ['kind'], ['rpcId', 'clientTimeZone']) && src.kind === 'user' &&
    (!Object.hasOwn(src, 'rpcId') || cleanString(src.rpcId, 512)) &&
    (!Object.hasOwn(src, 'clientTimeZone') || cleanString(src.clientTimeZone, 128));
}
export function serializedItems(a,n) {
  if (types.isProxy(a) || !Array.isArray(a) || Object.getPrototypeOf(a) !== Array.prototype || a.length !== n || Reflect.ownKeys(a).length !== n+1) return null;
  const items=[];
  for(let i=0;i<n;i++){
    const d=Object.getOwnPropertyDescriptor(a,String(i));
    if(!d?.enumerable || !Object.hasOwn(d,'value'))return null;
    items.push(d.value);
  }
  return items;
}
const onlyItem = a => serializedItems(a,1)?.[0];
const envelope = m => record(m, ['id','role','source','content']) && m.role === 'user' && cleanString(m.id, 512);
export function nativeUserText(m) {
  if (!envelope(m) || !nativeSource(m.source)) return null;
  const b=onlyItem(m.content);
  return record(b, ['type','text']) && b.type === 'text' && typeof b.text === 'string' ? b.text : null;
}
// Recognize the rc.5 native image-reference + caption form only to inspect the
// caption for a veto. No image bytes or metadata are read from attachment storage;
// the message cannot authorize a request or become an original through this path.
const positiveInt = n => Number.isSafeInteger(n) && n>0;
const dimensions = r => positiveInt(r.width) && positiveInt(r.height);
function imageReference(r) {
  return record(r,['attachmentId','mediaType','bytes','width','height'],['name','originalDimensions']) &&
    cleanString(r.attachmentId,512) && ['image/png','image/jpeg','image/webp','image/gif'].includes(r.mediaType) &&
    positiveInt(r.bytes) && dimensions(r) && (!Object.hasOwn(r,'name')||typeof r.name==='string') &&
    (!Object.hasOwn(r,'originalDimensions')||record(r.originalDimensions,['width','height'])&&dimensions(r.originalDimensions));
}
export function nativeImageCaption(e) {
  if(!nativeUserAppend(e)||!envelope(e.data)||!nativeSource(e.data.source))return null;
  const parts=serializedItems(e.data.content,2);
  if(!parts)return null;
  const [image,caption]=parts;
  if(!record(image,['type','attachment'])||image.type!=='image'||!imageReference(image.attachment))return null;
  return record(caption,['type','text'])&&caption.type==='text'&&typeof caption.text==='string'?caption.text:null;
}
// A time snapshot may coexist with an authenticated owner turn, but cannot
// grant a claim itself. Compare structure and content, not a prefix of prose.
export function timeSnapshot(e) {
  if (!nativeUserAppend(e) || !envelope(e.data)) return false;
  const {source,content}=e.data;
  if (!record(source,['kind','form','sections']) || source.kind!=='time-context' || source.form!=='snapshot') return false;
  const section=onlyItem(source.sections), block=onlyItem(content);
  return record(section,['name','text']) && section.name==='time-context' && typeof section.text==='string' && record(block,['type','text']) && block.type==='text' && block.text===section.text;
}

export function isInstructionBaseline(e) {
  if (!nativeUserAppend(e) || !envelope(e.data)) return false;
  const {source,content}=e.data;
  if (!record(source,['kind','form','baseline','baselineIdentity','changes']) || source.kind!=='agent-instructions' ||
      source.form!=='instructions' || source.baseline!==true || !cleanString(source.baselineIdentity,4096)) return false;
  const block=onlyItem(content), changes=source.changes;
  if (!record(block,['type','text']) || block.type!=='text' || typeof block.text!=='string' || !block.text ||
      types.isProxy(changes) || !Array.isArray(changes) || changes.length>512) return false;
  return serializedItems(changes,changes.length)?.every(change => {
    if (!record(change,['action','scope','path'],['digest']) || !cleanString(change.path,4096) ||
        typeof change.scope!=='string' || change.scope.length>4096) return false;
    const parts=change.scope.split('\0');
    if (parts.length!==2 || !parts.every(part=>cleanString(part,4096)) || parts[1]!==change.path.split(/[\\/]/u).at(-1)) return false;
    return change.action==='remove' ? !Object.hasOwn(change,'digest') :
      ['set','replace'].includes(change.action) && typeof change.digest==='string' && /^[a-f0-9]{40}$/.test(change.digest);
  }) ?? false;
}
// The append discriminator also runs on history outside live subscriptions.
// Inherited and accessor fields cannot supply even a seemingly absent value.
function dataFields(value, keys) {
  if (!value || typeof value !== 'object' || types.isProxy(value)) return false;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  for (const key of keys) {
    const d = Object.getOwnPropertyDescriptor(value, key);
    if (d ? !d.enumerable || !Object.hasOwn(d, 'value') : key in value) return false;
  }
  return true;
}
const metadata = ['type','seq','time','data','surfaceOp','sourceEventSeqs'];
const message = ['id','role','source','content'];
const origin = ['kind'];
export function messageEnvelope(data) {
  return dataFields(data, message) && (data.source === undefined || dataFields(data.source, origin));
}
export function eventEnvelope(event) {
  return dataFields(event, metadata) && (event.type !== 'user/message' || messageEnvelope(event.data));
}
const coordinate = n => n === undefined || (Number.isSafeInteger(n) && n >= 0);
export const nativeUserAppend = e => eventEnvelope(e) && e.type === 'user/message' &&
  e.surfaceOp === 'append' && e.sourceEventSeqs === undefined && coordinate(e.seq) && coordinate(e.time);
