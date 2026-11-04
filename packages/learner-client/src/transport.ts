import {sessionContext} from '../../../shared/session-context.ts';
type Identity={id:string;tenantId:string;memberId:string};
/**
 * 浏览器报告的离线状态。只用于在发请求前拦下注定失败的写操作；真实可达性仍以请求结果为准
 * （在线但后端不可达时继续走原有的 NETWORK_ERROR 分支）。
 */
const offline=()=>typeof navigator!=='undefined'&&navigator.onLine===false;
const OFFLINE_MESSAGE='网络已断开，恢复连接后才能保存。网络恢复后请重新提交，未确认保存成功前请勿关闭页面。';
export class ApiError extends Error {
 public status:number;public code:string;
 constructor(message:string,status:number,code:string){super(message);this.status=status;this.code=code;}
}
export class LearnerTransport {
 public csrf='';public context='';
 // A late response from a previous login/tenant must not invalidate its replacement.
 private revision=0;
 constructor(privateOptions:{fetch?:typeof fetch;onExpired:()=>void},initial?:{csrf:string;context:string}){
  this.fetcher=privateOptions.fetch||((input,init)=>fetch(input,init));this.onExpired=privateOptions.onExpired;
  if(initial){this.csrf=initial.csrf;this.context=initial.context;}
 }
 private fetcher:typeof fetch;private onExpired:()=>void;
 private async fetchResponse(input:RequestInfo|URL,init?:RequestInit){
  try{return await this.fetcher(input,init);}
  catch(error){
   if((error as {name?:string})?.name==='AbortError')throw new ApiError('请求已取消，请重试',0,'REQUEST_CANCELLED');
   throw new ApiError('连接中断，请检查网络后重试。尚未确认保存成功前，请勿关闭当前页面。',0,'NETWORK_ERROR');
  }
 }
 setSession(user:Identity,csrf:string){this.revision++;this.context=sessionContext(user);this.csrf=csrf;}
 clear(){this.revision++;this.csrf='';this.context='';}
 async request<T>(path:string,method='GET',body?:unknown,kind:'json'|'response'='json'):Promise<T>{
  // 离线时不发写请求：否则界面要等浏览器超时才报错，用户容易以为已经保存。
  if(!['GET','HEAD'].includes(method)&&offline())throw new ApiError(OFFLINE_MESSAGE,0,'OFFLINE');
  const context=this.context,revision=this.revision,payload=body===undefined?undefined:JSON.stringify(body);
  const expireCurrent=()=>{if(revision===this.revision){this.clear();this.onExpired();}};
  const requireCurrent=()=>{if(revision!==this.revision)throw new ApiError('登录身份或企业已变化，请重新加载当前页面',403,'SESSION_CHANGED');};
  const send=()=>this.fetchResponse('/api'+path,{method,credentials:'same-origin',headers:{'x-ola-client':'learner',...(context&&path!=='/auth/me'&&path!=='/auth/login'?{'x-ola-context':context}:{}),...(payload!==undefined?{'content-type':'application/json'}:{}),...(!['GET','HEAD'].includes(method)?{'x-csrf-token':this.csrf}:{})},...(payload===undefined?{}:{body:payload})});
  const read=(response:Response)=>response.ok&&kind==='response'?Promise.resolve(response):response.json().catch(()=>null);
  let response=await send();let value=await read(response);
  if(response.status===403&&value?.error?.code==='CSRF_REFUSED'&&context){
   requireCurrent();
   // The server rejected this request before executing any business mutation.
   const fresh=await this.fetchResponse('/api/auth/me',{credentials:'same-origin',headers:{'x-ola-client':'learner'}});
   const identity=await fresh.json().catch(()=>null);
   requireCurrent();
   if(!fresh.ok){if(fresh.status===401)expireCurrent();throw new ApiError(identity?.error?.message||'会话恢复失败，请重新登录',fresh.status,identity?.error?.code||'REQUEST_FAILED');}
   if(!identity?.user||!identity.csrf||sessionContext(identity.user)!==context){expireCurrent();throw new ApiError('登录身份或企业已变化，请重新进入学习空间',403,'SESSION_CHANGED');}
   this.csrf=identity.csrf;response=await send();value=await read(response);
  }
  if(!response.ok){if((response.status===401&&path!=='/auth/login')||value?.error?.code==='SESSION_CHANGED')expireCurrent();throw new ApiError(value?.error?.message||'服务暂不可用，请重试',response.status,value?.error?.code||'REQUEST_FAILED');}
  return value as T;
 }
 /** Multipart upload: the browser must set the boundary, so no content-type header here. */
 async upload<T>(path:string,form:FormData,options:{method?:string;timeoutMs?:number}={}):Promise<T>{
  if((options.method||'POST')!=='GET'&&offline())throw new ApiError(OFFLINE_MESSAGE,0,'OFFLINE');
  const context=this.context,revision=this.revision,method=options.method||'POST',timeoutMs=options.timeoutMs??30000;
  const expireCurrent=()=>{if(revision===this.revision){this.clear();this.onExpired();}};
  const requireCurrent=()=>{if(revision!==this.revision)throw new ApiError('登录身份或企业已变化，请重新加载当前页面',403,'SESSION_CHANGED');};
  const timed=async(input:RequestInfo|URL,init:RequestInit)=>{
   const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
   try{return await this.fetchResponse(input,{...init,signal:controller.signal});}
   catch(error){if((error as ApiError).code==='REQUEST_CANCELLED')throw new ApiError('上传超时，请检查网络后重试',0,'UPLOAD_TIMEOUT');throw error;}
   finally{clearTimeout(timer);}
  };
  const send=()=>timed('/api'+path,{method,credentials:'same-origin',headers:{'x-ola-client':'learner',...(context?{'x-ola-context':context}:{}),'x-csrf-token':this.csrf},body:form});
  const read=(response:Response)=>response.json().catch(()=>null);
  let response=await send(),value=await read(response);
  if(response.status===403&&value?.error?.code==='CSRF_REFUSED'&&context){
   requireCurrent();
   const fresh=await this.fetchResponse('/api/auth/me',{credentials:'same-origin',headers:{'x-ola-client':'learner'}});
   const identity=await fresh.json().catch(()=>null);
   requireCurrent();
   if(!fresh.ok){if(fresh.status===401)expireCurrent();throw new ApiError(identity?.error?.message||'会话恢复失败，请重新登录',fresh.status,identity?.error?.code||'REQUEST_FAILED');}
   if(!identity?.user||!identity.csrf||sessionContext(identity.user)!==context){expireCurrent();throw new ApiError('登录身份或企业已变化，请重新进入学习空间',403,'SESSION_CHANGED');}
   this.csrf=identity.csrf;response=await send();value=await read(response);
  }
  if(!response.ok){if(response.status===401||value?.error?.code==='SESSION_CHANGED')expireCurrent();throw new ApiError(value?.error?.message||'上传失败，请重试',response.status,value?.error?.code||'REQUEST_FAILED');}
  return value as T;
 }
}
