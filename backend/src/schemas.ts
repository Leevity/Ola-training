import { z } from 'zod';
import type { Multipart } from '@fastify/multipart';
import { classroomSchema } from './maic-contract.ts';
export const id=z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/);
/**
 * 路径参数在 Fastify 的类型里是 unknown：路由模板写了 `:id` 也只保证「有这个键」，值是什么要靠 schema 解析。
 * 这里把它收成一个原语，`pathId` 是它的特例；以前各处 `req.params as any` 等于让整条路由的参数失去检查。
 */
export const pathValue=(params:unknown,key:string)=>(params as Record<string,unknown>|undefined|null)?.[key];
/** Reads one validated path parameter without casting the whole params object. */
export const pathId=(params:unknown,key='id')=>id.parse(pathValue(params,key));
/**
 * Reads one request-body field. Fastify 的类型里 body 是 unknown， multer 的字段与「期望值」这类附加键又不在
 * 任何 schema 上，以前各处写 `as any` 等于让整条请求体失去检查。这里只承认「它是个对象、这个键还不知道是什么」，
 * 值交给调用方已有的 zod schema 去解析——校验强度不变，但编译器不再被跳过。
 */
export const bodyValue=(body:unknown,key:string)=>(body as Record<string,unknown>|undefined|null)?.[key];
/** multipart 的字段值：重复字段取第一个，文件部件没有值就当作没填。取到的值仍由调用方的 zod 负责解析。 */
export const fieldValue=(fields:Record<string, Multipart | Multipart[] | undefined>,key:string)=>{
 const entry=fields[key];const first=Array.isArray(entry)?entry[0]:entry;
 return first&&first.type==='field'?first.value:undefined;
};
export const audienceSchema=z.object({mode:z.enum(['enterprise','departments','members']),departments:z.array(z.string().trim().min(1).max(80)).max(100).default([]),memberIds:z.array(id).max(10000).default([])});
const text=(max=500)=>z.string().trim().max(max);
const required=(max=80)=>text(max).min(1);
export const courseInput=z.object({id:id.optional(),title:required(),summary:text(),kind:z.enum(['learn','train','exam']),category:required(),cover:text(2048).refine(v=>v.startsWith('/assets/')||/^https:\/\//.test(v),'封面地址不合法'),duration:z.number().int().min(1).max(9999),lessons:z.array(z.object({id,title:text(160),format:z.enum(['文档','视频链接','AI课堂']),content:text(200000)})).max(100),knowledgeIds:z.array(id).max(100),classroom:classroomSchema.optional(),audience:audienceSchema.default({mode:'enterprise',departments:[],memberIds:[]}),trainingMode:z.enum(['人机训练','跟读训练','演讲训练']),role:text(500),objective:text(10000),rubric:text(10000),examPass:z.number().int().min(1).max(100),examMinutes:z.number().int().min(1).max(1440),examAttempts:z.number().int().min(1).max(100)});
export const taskInput=z.object({id:id.optional(),title:required(),description:text(2000),start:z.iso.date(),due:z.iso.date(),sequential:z.boolean(),courseIds:z.array(id).max(100),memberIds:z.array(id).max(10000)}).refine(t=>t.start<=t.due,'截止日期不能早于开始日期');
export const memberInput=z.object({id:id.optional(),name:required(30),employeeNo:required(40),department:required(),role:z.enum(['学员','内容作者','部门管理员','企业管理员']),active:z.boolean()});
export const tenantInput=z.object({name:required(100),shortName:required(30),description:text(2000),departments:z.array(required()).min(1).max(100)});
export const accountInput=z.object({email:z.email().max(254).transform(v=>v.toLowerCase()),password:z.string().min(12).max(128)});
export const loginInput=z.object({email:z.email().max(254).transform(v=>v.toLowerCase()),password:z.string().min(1).max(128)});
export const questionInput=z.object({active:z.boolean().default(true),id:id.optional(),courseId:id,type:z.enum(['single','multiple','boolean','fill','text']),title:required(2000),options:z.array(z.object({id:required(16),text:required(2000)})).max(12),answers:z.array(required(10000)).min(1).max(12),explanation:text(10000),points:z.number().int().min(1).max(100)});
export const progressInput=z.object({courseId:id,version:z.number().int().positive(),lessonId:id,eventId:id});
export const generationInput=z.object({courseId:id,requirement:required(10000),language:z.enum(['zh-CN','en-US']).default('zh-CN')});
