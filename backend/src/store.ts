import { randomUUID } from 'node:crypto';
import type { Course, Knowledge, Member, Task, Tenant } from '../../shared/domain.ts';
import type { Queryable, Database, Row } from './db.ts';
import type { Actor } from './auth.ts';
import { conflict, missing } from './errors.ts';
import { z } from 'zod';
/** 列表分页参数：默认仍返回整页快照（旧调用方不带参），上限 500 防止一次拉空整表。 */
export const pageQuery=z.object({limit:z.coerce.number().int().min(1).max(500).default(200),offset:z.coerce.number().int().min(0).max(100000).default(0),query:z.string().trim().max(120).optional()});
export const iso=(v:unknown)=>v instanceof Date?v.toISOString():String(v);
/** 历史页的状态筛选：逗号分隔多个状态，整体带前导 `-` 表示「除这些以外」。 */
export const statusFilter=(raw?:string)=>{
 if(!raw)return {statuses:null,excluded:false};
 const excluded=raw.startsWith('-');
 const statuses=raw.replace(/^-/,'').split(',').map(s=>s.trim()).filter(Boolean);
 return {statuses:statuses.length?statuses:null,excluded:excluded&&statuses.length>0};
};
export const mapTenant=(r:Row):Tenant=>({id:r.id,name:r.name,shortName:r.short_name,description:r.description,departments:r.departments});
export const mapCourse=(r:Row):Course=>({...r.data,id:r.id,tenantId:r.tenant_id,title:r.title,kind:r.kind,category:r.category,status:r.status,version:r.version,updatedAt:iso(r.updated_at)});
export const mapMember=(r:Row):Member&{email?:string}=>({id:r.id,tenantId:r.tenant_id,name:r.name,employeeNo:r.employee_no,department:r.department,role:r.role,active:r.active,...(r.email?{email:r.email}:{})});
/** 列表场景的列清单：不下发正文，只带回字符数。 */
export const knowledgeColumns="id,tenant_id,name,category,size,mime,status,file_key,updated_at,parse_token,parse_started_at,parse_error,parse_units,audience,length(coalesce(text_content,'')) AS text_length";
export const mapKnowledge=(r:Row):Knowledge=>{
 // Parsing claims expire after the same three-minute lease used by the parser route.
 const parsing=Boolean(r.parse_token&&r.parse_started_at&&new Date(r.parse_started_at).getTime()+180000>Date.now());
 const interrupted=Boolean(r.parse_token&&!parsing);
 // 列表查询不取 text_content，此时只有 text_length；单条记录（上传、解析、详情）仍带正文。
 const text=typeof r.text_content==='string'?r.text_content:undefined;
 return {id:r.id,tenantId:r.tenant_id,name:r.name,category:r.category,size:Number(r.size),mime:r.mime,status:r.status,...(text!==undefined?{text}:{}),textLength:text!==undefined?text.length:Number(r.text_length||0),hasBlob:Boolean(r.file_key),updatedAt:iso(r.updated_at),parseError:r.parse_error||(interrupted?'上次解析未完成，可重新解析':undefined),parsing,pageCount:r.parse_units?.length||undefined,audience:r.audience};
};
export async function getCourse(tx:Queryable,tenantId:string,id:string){const r=(await tx.query('SELECT * FROM courses WHERE tenant_id=$1 AND id=$2',[tenantId,id])).rows[0];if(!r)throw missing();return mapCourse(r);}
export async function getMember(tx:Queryable,tenantId:string,id:string){const r=(await tx.query('SELECT * FROM members WHERE tenant_id=$1 AND id=$2',[tenantId,id])).rows[0];if(!r)throw missing();return mapMember(r);}
export async function getKnowledge(tx:Queryable,tenantId:string,id:string){const r=(await tx.query('SELECT * FROM knowledge WHERE tenant_id=$1 AND id=$2',[tenantId,id])).rows[0];if(!r)throw missing();return r;}
/**
 * 分页列表：`sql` 必须是 `SELECT ... FROM ... [WHERE ...] [ORDER BY ...]` 形式的完整查询，
 * 统计总数时把它换成 `count(*)`，过滤条件与排序只写一份。参数从 $1 开始连续，limit/offset 追加在末尾。
 */
export async function paged<T>(tx:Queryable,sql:string,params:unknown[],q:{limit:number;offset:number},map:(r:Row)=>T){
  const from=sql.indexOf(' FROM ');
  if(from<0)throw new Error('paged() 需要 SELECT ... FROM 形式的查询');
  // 只保留 FROM 之后的过滤条件；ORDER BY 只对明细有意义，统计时去掉。
  const rest=sql.slice(from).replace(/\s+ORDER BY [\s\S]*$/i,'');
  const total=(await tx.query(`SELECT count(*)::int AS n${rest}`,params)).rows[0].n as number;
const rows=(await tx.query(`${sql} LIMIT ${q.limit} OFFSET ${q.offset}`,params)).rows;
  return {items:rows.map(map),total,limit:q.limit,offset:q.offset};
}
/** 任务行 + 课程项 + 分配名单的内存拼装，管理端列表与学员视图共用。 */
export const mapTasks=(tenantId:string,tasks:Row[],items:Row[],assignments:Row[]):Task[]=>tasks.map(t=>({id:t.id,tenantId,title:t.title,description:t.description,start:t.start_text,due:t.due_text,status:t.status,sequential:t.sequential,assignedAt:t.assigned_at?iso(t.assigned_at):undefined,courseIds:items.filter(i=>i.task_id===t.id).map(i=>i.course_id),memberIds:assignments.filter(a=>a.task_id===t.id).map(a=>a.member_id),completedMemberIds:assignments.filter(a=>a.task_id===t.id&&a.completed_at).map(a=>a.member_id),snapshot:items.filter(i=>i.task_id===t.id&&i.content).map(i=>({id:i.course_id,title:i.content.title,kind:i.content.kind,version:i.course_version}))}));
export async function listTasks(tx:Queryable,tenantId:string):Promise<Task[]>{
  const tasks=(await tx.query('SELECT *,start_date::text AS start_text,due_date::text AS due_text FROM tasks WHERE tenant_id=$1 ORDER BY assigned_at DESC NULLS LAST,id',[tenantId])).rows;
  const items=(await tx.query('SELECT i.*,v.content FROM task_items i LEFT JOIN course_versions v ON v.tenant_id=i.tenant_id AND v.course_id=i.course_id AND v.version=i.course_version WHERE i.tenant_id=$1 ORDER BY position',[tenantId])).rows;
  const assignments=(await tx.query('SELECT * FROM assignments WHERE tenant_id=$1 ORDER BY member_id',[tenantId])).rows;
  return mapTasks(tenantId,tasks,items,assignments);
}
export async function bootstrap(db:Database,a:Actor){return db.transaction(async tx=>{
  const current=(await tx.query('SELECT * FROM tenants WHERE id=$1 FOR SHARE',[a.tenantId])).rows[0];if(!current)throw missing();
  const tenants=(await tx.query('SELECT t.* FROM tenants t JOIN members m ON m.tenant_id=t.id WHERE m.account_id=$1 AND m.active=TRUE ORDER BY t.id',[a.accountId])).rows.map(mapTenant);
  const courses=(await tx.query('SELECT * FROM courses WHERE tenant_id=$1 ORDER BY updated_at DESC,id',[a.tenantId])).rows.map(mapCourse);
  const members=(await tx.query('SELECT m.*,a.email FROM members m LEFT JOIN accounts a ON a.id=m.account_id WHERE tenant_id=$1 ORDER BY employee_no',[a.tenantId])).rows.map(mapMember);
  const knowledge=(await tx.query(`SELECT ${knowledgeColumns} FROM knowledge WHERE tenant_id=$1 ORDER BY updated_at DESC`,[a.tenantId])).rows.map(mapKnowledge);
  const audit=(await tx.query('SELECT id,tenant_id AS "tenantId",action,target,created_at FROM audit_logs WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 100',[a.tenantId])).rows.map(r=>({id:r.id,tenantId:r.tenantId,action:r.action,target:r.target,at:iso(r.created_at)}));
  return {db:{schemaVersion:1 as const,tenants,courses,members,knowledge,tasks:await listTasks(tx,a.tenantId),audit},revision:current.revision};
});}
export async function mutate<T>(db:Database,a:Actor,expected:unknown,action:string,target:string,fn:(tx:Queryable)=>Promise<T>){
 return db.transaction(async tx=>{
  const row=(await tx.query('SELECT revision FROM tenants WHERE id=$1 FOR UPDATE',[a.tenantId])).rows[0];if(!row)throw missing();
  if(expected!==undefined&&String(expected).replaceAll('"','')!==String(row.revision))throw conflict();
  const result=await fn(tx);
  await tx.query('UPDATE tenants SET revision=revision+1 WHERE id=$1',[a.tenantId]);
  await tx.query('INSERT INTO audit_logs(id,tenant_id,actor_id,action,target) VALUES($1,$2,$3,$4,$5)',[randomUUID(),a.tenantId,a.accountId,action,target.slice(0,1000)]);
  return result;
 });
}
