import { createHmac, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireContent, requireTenant } from './auth.ts';
import { generationInput, id, pathId } from './schemas.ts';
import { getCourse, mutate } from './store.ts';
import { bad, HttpError, missing } from './errors.ts';
import type { Config } from './config.ts';
import type { Database } from './db.ts';
import { isRecord, recordOf, type RecordValue } from './json-value.ts';
export function signBridge(secret:string,tenantId:string,path:string,method:string){const payload=Buffer.from(JSON.stringify({v:1,ownerId:`ola:tenant:${tenantId}`,method,path,exp:Math.floor(Date.now()/1000)+30,nonce:randomUUID()})).toString('base64url');return `${payload}.${createHmac('sha256',secret).update(payload).digest('base64url')}`;}
/**
 * 上游 run 对象的取值顺序与原来逐字一致：data.run → run → data → 整个响应；
 * 只是在边界上把「未知」收成按键取值的记录，读错键名会编译不过，而不是像 as any 一样静默通过。
 */
export const runOf=(value:unknown):RecordValue=>{
 const result=recordOf(value);
 const data=isRecord(result.data)?result.data:undefined;
 return recordOf([data?.run,result.run,data,result].find(Boolean));
};
export async function bridgeRequest(config:Config,tenantId:string,path:string,method='GET',body?:unknown):Promise<unknown>{
 if(!config.openmaicUrl||!config.bridgeSecret)throw new HttpError(503,'OPENMAIC_NOT_CONFIGURED','OpenMAIC 尚未配置，请设置服务地址与桥接密钥');
 const response=await fetch(new URL(path,config.openmaicUrl),{method,redirect:'error',signal:AbortSignal.timeout(20000),headers:{'x-ola-bridge':signBridge(config.bridgeSecret,tenantId,path,method),'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
 const chunks:Uint8Array[]=[];let size=0;const reader=response.body?.getReader();if(reader){try{while(true){const next=await reader.read();if(next.done)break;size+=next.value.byteLength;if(size>10*1024*1024){await reader.cancel();throw new HttpError(502,'UPSTREAM_ERROR','OpenMAIC 响应过大');}chunks.push(next.value);}}finally{reader.releaseLock();}}const text=Buffer.concat(chunks).toString('utf8');let value:unknown;try{value=JSON.parse(text);}catch{throw new HttpError(502,'UPSTREAM_ERROR','OpenMAIC 返回格式不正确');}if(!response.ok)throw new HttpError(502,'UPSTREAM_ERROR',`OpenMAIC 拒绝请求（${response.status}）`);return value;
}
export async function registerIntegration(app:FastifyInstance,db:Database,config:Config){
 const prefix='/api/tenants/:tenantId/integrations/openmaic';
 app.get(`${prefix}/status`,async req=>{const a=requireTenant(req);requireContent(a);if(!config.openmaicUrl||!config.bridgeSecret)return {configured:false,connected:false};try{await bridgeRequest(config,a.tenantId,'/api/generation-runs?active=1');return {configured:true,connected:true};}catch{return {configured:true,connected:false};}});
 app.get(`${prefix}/jobs`,async req=>{const a=requireTenant(req);requireContent(a);return {items:(await db.query('SELECT id,course_id AS "courseId",upstream_id AS "upstreamId",stage_id AS "stageId",state,error,created_at FROM generation_jobs WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 100',[a.tenantId])).rows};});
 app.post(`${prefix}/jobs`,async req=>{
  const a=requireTenant(req);requireContent(a);if(!config.openmaicUrl||!config.bridgeSecret)throw new HttpError(503,'OPENMAIC_NOT_CONFIGURED','OpenMAIC 尚未连接');const input=generationInput.parse(req.body);const requestKey=id.parse(req.headers['idempotency-key']);
  const prior=(await db.query('SELECT * FROM generation_jobs WHERE tenant_id=$1 AND request_key=$2',[a.tenantId,requestKey])).rows[0];if(prior){if(prior.course_id!==input.courseId||prior.requirement!==input.requirement)throw new HttpError(409,'IDEMPOTENCY_CONFLICT','同一幂等键不能用于不同制课请求');return {id:prior.id,state:prior.state};}
  const jobId=randomUUID();await mutate(db,a,req.headers['if-match'],'启动AI制课',input.courseId,async tx=>{const course=await getCourse(tx,a.tenantId,input.courseId);if(course.status!=='draft')throw bad('AI 制课结果只能绑定草稿课程');await tx.query('INSERT INTO generation_jobs(id,tenant_id,course_id,request_key,requirement,state) VALUES($1,$2,$3,$4,$5,$6)',[jobId,a.tenantId,course.id,requestKey,input.requirement,'starting']);});
  try {const result=await bridgeRequest(config,a.tenantId,'/api/generation-runs','POST',{requirement:input.requirement,materialIds:[],interactive:false,taskEngine:false,agents:{mode:'auto'},outlineReview:'wait',learnerProfile:{bio:`平台任务 ${jobId}；语言 ${input.language}`}});const run=runOf(result);if(!run.id)throw new Error('Missing run id');await db.query('UPDATE generation_jobs SET upstream_id=$1,state=$2 WHERE tenant_id=$3 AND id=$4',[run.id,run.state||'preparing',a.tenantId,jobId]);return {id:jobId,state:run.state};}
  catch {await db.query("UPDATE generation_jobs SET state='start_unknown',error=$1 WHERE tenant_id=$2 AND id=$3",['上游启动结果未确认，请人工核对后关联任务，禁止直接重复启动。',a.tenantId,jobId]);throw new HttpError(502,'UPSTREAM_START_UNKNOWN',`AI启动结果不确定，平台任务 ${jobId} 已保留，请核对上游任务。`);}
 });
 const getJob=async(tenantId:string,jobId:string)=>{const job=(await db.query('SELECT * FROM generation_jobs WHERE tenant_id=$1 AND id=$2',[tenantId,jobId])).rows[0];if(!job)throw missing();return job;};
 app.get(`${prefix}/jobs/:id`,async req=>{const a=requireTenant(req);requireContent(a);const job=await getJob(a.tenantId,pathId(req.params));if(!job.upstream_id)return {job};const result=await bridgeRequest(config,a.tenantId,`/api/generation-runs/${encodeURIComponent(job.upstream_id)}`);const run=runOf(result);await db.query('UPDATE generation_jobs SET state=$1,stage_id=$2 WHERE tenant_id=$3 AND id=$4',[run.state||job.state,run.stageId||job.stage_id,a.tenantId,job.id]);return {job:{id:job.id,courseId:job.course_id,state:run.state||job.state,stageId:run.stageId||job.stage_id},run};});
 app.post(`${prefix}/jobs/:id/command`,async req=>{const a=requireTenant(req);requireContent(a);const input=z.object({action:z.enum(['confirm-outline','retry']),commandId:id,outlineRevision:z.number().int().positive().optional()}).parse(req.body);const job=await getJob(a.tenantId,pathId(req.params));if(!job.upstream_id)throw bad('任务上游ID尚未确认');if(input.action==='confirm-outline'&&!input.outlineRevision)throw bad('缺少大纲修订号');return bridgeRequest(config,a.tenantId,`/api/generation-runs/${encodeURIComponent(job.upstream_id)}/${input.action}`,'POST',{commandId:input.commandId,...(input.outlineRevision?{outlineRevision:input.outlineRevision}:{})});});
 app.get(`${prefix}/jobs/:id/document`,async req=>{const a=requireTenant(req);requireContent(a);const job=await getJob(a.tenantId,pathId(req.params));if(!job.stage_id)throw bad('课堂文档尚未生成，请先刷新任务状态');return bridgeRequest(config,a.tenantId,`/api/stages/${encodeURIComponent(job.stage_id)}`);});
}
