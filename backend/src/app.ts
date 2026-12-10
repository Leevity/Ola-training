import {registerCourseAssets} from './course-assets.ts';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import { ZodError } from 'zod';
import type { Database } from './db.ts';
import type { Config } from './config.ts';
import { HttpError } from './errors.ts';
import { registerAuth } from './auth.ts';
import { registerAccountRoutes } from './accounts.ts';
import { registerPlatformRoutes } from './platform.ts';
import { registerOrgContent } from './org-content.ts';
import { registerOrgRoutes } from './org.ts';
import { registerOrgTasks } from './org-tasks.ts';
import { registerOrgReports } from './reports.ts';
import { registerOperations } from './operations.ts';
import { registerAdmin } from './admin.ts';
import { registerLearning } from './learning/index.ts';
import { registerIntegration } from './integration.ts';
import { registerPortal } from './portal/index.ts';
import { registerAIProvider } from './ai-provider.ts';
import { registerModelRouter } from './model-router.ts';
import { registerAIExamEval } from './ai-exam-eval.ts';
import { registerAuthoring } from './authoring.ts';
import { registerMaterialParser } from './material-parser.ts';
import { registerClassroomRuntime } from './classroom-runtime.ts';
import { registerTaskReports } from './task-reports.ts';
import { registerVoiceRoutes } from './voice/index.ts';
import { limitKey } from './limit-key.ts';
import { registerOpsRoutes } from './ops.ts';
import { registerWidgetRoutes } from './widget.ts';
import { registerGeneration } from './generation/index.ts';
import { registerStarterPack } from './starter-pack.ts';
import { cspDirectives } from './csp.ts';
export async function buildApp(db:Database,config:Config,logger=false){
 const app=Fastify({logger:logger?{redact:['req.headers.cookie','req.headers.authorization','req.headers["x-csrf-token"]','req.headers["x-ola-bridge"]','body.password','body.currentPassword','body.token','body.apiKey','body.encrypted_secret']}:false,bodyLimit:2*1024*1024,requestTimeout:120000,trustProxy:config.trustProxy,routerOptions:{maxParamLength:512}});
 await app.register(cookie);await app.register(helmet,{contentSecurityPolicy:{directives:cspDirectives(config),reportOnly:config.cspReportOnly}});await app.register(multipart,{limits:{fileSize:10*1024*1024,files:1,fields:2,parts:3}});await app.register(rateLimit,{global:true,max:config.globalRateLimitMax ?? 600,timeWindow:'1 minute',keyGenerator:limitKey});
 app.setErrorHandler((error,req,reply)=>{
  if(error instanceof HttpError)return reply.code(error.status).send({error:{code:error.code,message:error.message},requestId:req.id});
  if(error instanceof ZodError)return reply.code(400).send({error:{code:'INVALID_REQUEST',message:error.issues.map(i=>`${i.path.join('.')}: ${i.message}`).slice(0,5).join('；')},requestId:req.id});
  // 驱动与插件抛的都是普通 Error，只有这几个键有意义。写清「可能有、可能没有」比 as any 更能暴露边界：
  // as any 之后拼错键名一样静默通过，这里会直接编译不过。
  const e=error as {code?:string;constraint?:string;statusCode?:number};
  if(e.code==='23505')return reply.code(409).send({error:{code:'CONFLICT',message:e.constraint==='authoring_active_course'?'该课程已有其他未完成的制课任务，请先完成或取消该任务，再重试。':'记录或编号已存在'},requestId:req.id});
  if(e.code==='23503')return reply.code(400).send({error:{code:'INVALID_REFERENCE',message:'关联记录不存在或不可访问'},requestId:req.id});
  // 插件抛的是普通 Error（只有 statusCode=429），落进下面的通用分支会被说成「请求格式不正确」，把「稍后再试」的语义丢掉。
  if(e.statusCode===429)return reply.code(429).send({error:{code:'RATE_LIMITED',message:'请求过于频繁，请稍后重试'},requestId:req.id});
  if(e.statusCode&&e.statusCode<500)return reply.code(e.statusCode).send({error:{code:e.code||'INVALID_REQUEST',message:e.statusCode===413?'文件或请求过大':'请求格式不正确'},requestId:req.id});
  req.log.error(error,'Request failed');return reply.code(500).send({error:{code:'INTERNAL_ERROR',message:'服务处理失败，请稍后重试'},requestId:req.id});
 });
 await registerAuth(app,db,config);await registerAccountRoutes(app,db,config);await registerPlatformRoutes(app,db,config);await registerOrgRoutes(app,db,config);await registerOrgContent(app,db,config);await registerStarterPack(app,db);await registerOrgTasks(app,db);await registerOrgReports(app,db);await registerOperations(app,db);await registerOpsRoutes(app,db,config);await registerWidgetRoutes(app,db,config);
 await registerGeneration(app,db,config);await registerCourseAssets(app,db,config);await registerAdmin(app,db,config);await registerLearning(app,db,config);await registerIntegration(app,db,config);await registerPortal(app,db,config);await registerAIProvider(app,db,config);await registerModelRouter(app,db,config);await registerAIExamEval(app,db,config);await registerVoiceRoutes(app,db,config);await registerMaterialParser(app,db,config);await registerAuthoring(app,db,config);await registerClassroomRuntime(app,db);await registerTaskReports(app,db);
 return app;
}
