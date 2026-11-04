import {assetMediaUrl} from '../../../shared/course-assets.ts';
import DOMPurify from 'dompurify';
import { validateScene, type Scene, type InteractiveContent, type PBLContent, type SceneContent } from '@openmaic/dsl';
export type ClassroomScene=Scene<import('@openmaic/dsl').Action,SceneContent|InteractiveContent|PBLContent>;

export function safeMedia(value:unknown,client:'admin'|'learner'='learner'):string|undefined {
 if(typeof value!=='string')return undefined;
 if(value.startsWith('/')&&!value.startsWith('//'))return assetMediaUrl(value,client);
 if(/^https:\/\//i.test(value)||/^blob:/i.test(value))return value;
 if(/^data:image\/(png|jpeg|webp|gif);base64,[a-zA-Z0-9+/=]+$/.test(value)&&value.length<2*1024*1024)return value;
 return undefined;
}
export function safeHtml(value:string,client:'admin'|'learner'='learner'){
 const result=DOMPurify.sanitize(value,{FORBID_TAGS:['script','style','iframe','object','embed','form','input','button','link','meta','base'],FORBID_ATTR:['srcdoc'],ALLOW_DATA_ATTR:true});
 const fragment=document.createElement('template');fragment.innerHTML=result;
 const safeProperties=/^(font(-size|-family|-weight|-style)?|text(-align|-decoration|-indent)?|color|background-color|line-height|letter-spacing|vertical-align|white-space|width|height|min-width|max-width|margin(-top|-bottom|-left|-right)?|padding(-top|-bottom|-left|-right)?|border(-color|-width|-style|-radius)?)$/;
 for(const node of fragment.content.querySelectorAll<HTMLElement>('[style]'))for(const property of Array.from(node.style)){
  if(!safeProperties.test(property)||/url\s*\(|expression\s*\(|@import/i.test(node.style.getPropertyValue(property)))node.style.removeProperty(property);
 }
 for(const image of fragment.content.querySelectorAll<HTMLImageElement>('img')){const src=safeMedia(image.getAttribute('src'),client);if(src)image.src=src;else image.removeAttribute('src');}
 for(const anchor of fragment.content.querySelectorAll<HTMLAnchorElement>('a')){anchor.removeAttribute('href');anchor.removeAttribute('target');}
 return fragment.innerHTML;
}
export function cleanScene(value:unknown,client:'admin'|'learner'='learner'):ClassroomScene|null {
 if(!validateScene(value).valid)return null;
 const clone=structuredClone(value) as ClassroomScene;
 const clean=(value:any):any=>{
  if(Array.isArray(value))return value.map(clean);
  if(!value||typeof value!=='object')return value;
  for(const key of Object.keys(value)){
   if(['src','url','poster'].includes(key)&&typeof value[key]==='string')value[key]=safeMedia(value[key],client)||'';
   else if(['content','label','textContent'].includes(key)&&typeof value[key]==='string')value[key]=safeHtml(value[key],client);
   else if(key==='hyperlink')delete value[key];
   else if(key!=='html')value[key]=clean(value[key]);
  }return value;
 };
 return clean(clone);
}
// 同一份包裹字符串后端也要用来渲染 `/api/widget/:token`，放在 shared 里避免两处 CSP 分叉。
export { sandboxHtml } from '../../../shared/widget-frame.ts';
