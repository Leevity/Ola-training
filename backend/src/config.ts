import { resolve } from 'node:path';
import { config as dotenv } from 'dotenv';
dotenv({path:resolve(process.cwd(),'.env.local')});
dotenv({path:resolve(process.cwd(),'.env')});
/** S3 兼容对象存储；任一项缺失时回退 DATA_DIR/objects。 */
export type S3Settings = {endpoint:string;region:string;bucket:string;accessKeyId:string;secretAccessKey:string;forcePathStyle:boolean};
export type PlatformTts = {baseUrl:string;model:string;voice:string;format:string;speed:number;volume:number;apiKey:string};
export type PlatformAsr = {baseUrl:string;model:string;language:string;apiKey:string};
export type PlatformLlm = {baseUrl:string;model:string;apiKey:string};
/** 通知渠道；未配置时写入 DATA_DIR/outbox，开发与测试不需要外部服务。 */
export type SmtpSettings = {host:string;port:number;secure:boolean;user?:string;pass?:string;from:string};
export type SmsSettings = {provider:'aliyun';accessKeyId:string;accessKeySecret:string;signName:string;templateCode:string;endpoint?:string};
export type Config = {production:boolean;host:string;port:number;origin:string;learnerOrigin?:string;mobileOrigin?:string;allowedOrigins?:string[];dataDir:string;databaseUrl?:string;adminEmail:string;adminPassword?:string;sessionHours:number;openmaicUrl?:string;bridgeSecret?:string;aiEncryptionKey?:string;aiRequestTimeoutMs?:number;s3?:S3Settings;platformTts?:PlatformTts;platformAsr?:PlatformAsr;platformLlm?:PlatformLlm;smtp?:SmtpSettings;sms?:SmsSettings;publicUrl?:string;
 /** 反向代理层数信任：只有确实位于 nginx/网关之后才可开启，否则伪造 X-Forwarded-For 就能绕过限流。 */
 trustProxy?:boolean;
 /** 就绪/指标接口的共享令牌；未配置时只允许私有网段直连。 */
 metricsToken?:string;
 /** /api/widget/:token 的签名密钥；未配置时用 AI 配置密钥派生，两者都缺失则拒绝签发。 */
 widgetSigningKey?:string;
 /** CSP 先以 Report-Only 上线收集违规，确认无阻断后再转强制。 */
 cspReportOnly?:boolean;
 /** 全局限流（纯 IP 桶）每分钟上限。放宽它是为了让同处 NAT 的合法用户不被误伤。
  *  readConfig 总是写入；测试里手搓的 Config 字面量可省略，省略处按 600 兜底。 */
 globalRateLimitMax?:number;
 /** authenticate() 之后的单账号每分钟上限；0 表示关闭这一层。按进程计数。
  *  手搓 Config 省略时视为关闭，避免既有测试整份文件被账号额度截断。 */
 accountRateLimitMax?:number;
 /** 首启管理员与管理员代设密码的账号是否强制首次登录改密。未设置时跟随 production。 */
 requirePasswordChange?:boolean};
export function readConfig():Config {
  const production=process.env.NODE_ENV==='production';
  const config:Config={production,trustProxy:false,host:process.env.HOST||'127.0.0.1',port:Number(process.env.PORT||4190),origin:process.env.ADMIN_ORIGIN||'http://127.0.0.1:4180',dataDir:resolve(process.env.DATA_DIR||'./data'),databaseUrl:process.env.DATABASE_URL||undefined,adminEmail:process.env.BOOTSTRAP_ADMIN_EMAIL?.trim()||'',adminPassword:process.env.BOOTSTRAP_ADMIN_PASSWORD||undefined,sessionHours:Number(process.env.SESSION_HOURS||12),openmaicUrl:process.env.OPENMAIC_URL||undefined,bridgeSecret:process.env.OLA_BRIDGE_SECRET||undefined};
  if (!Number.isInteger(config.port)||config.port<1||config.port>65535)throw new Error('Invalid PORT');
  if (!Number.isFinite(config.sessionHours)||config.sessionHours<1||config.sessionHours>168)throw new Error('SESSION_HOURS must be 1..168');
  if(production&&!config.databaseUrl)throw new Error('Production requires DATABASE_URL');
  if(production&&!config.origin.startsWith('https://'))throw new Error('Production requires HTTPS ADMIN_ORIGIN');
  config.learnerOrigin=process.env.LEARNER_ORIGIN||(!production?'http://127.0.0.1:4181':undefined);
  config.mobileOrigin=process.env.MOBILE_ORIGIN||(!production?'http://127.0.0.1:4173':undefined);
  config.allowedOrigins=[...new Set([...(process.env.EXTRA_ALLOWED_ORIGINS||'').split(',').map(value=>value.trim()).filter(Boolean),...(!production?['http://localhost:4173','http://localhost:4180','http://localhost:4181']:[])])];
  for(const origin of config.allowedOrigins){
    const parsed=new URL(origin);
    if(!['http:','https:'].includes(parsed.protocol)||parsed.origin!==origin)throw new Error('EXTRA_ALLOWED_ORIGINS requires exact HTTP(S) origins');
    if(production&&parsed.protocol!=='https:')throw new Error('Production requires HTTPS EXTRA_ALLOWED_ORIGINS');
  }
  if(production&&config.mobileOrigin&&!config.mobileOrigin.startsWith('https://'))throw new Error('Production requires HTTPS MOBILE_ORIGIN');
  config.aiEncryptionKey=process.env.AI_CONFIG_ENCRYPTION_KEY||undefined;
  config.aiRequestTimeoutMs=Number(process.env.AI_REQUEST_TIMEOUT_MS||90000);
  if(!Number.isInteger(config.aiRequestTimeoutMs)||config.aiRequestTimeoutMs<1000||config.aiRequestTimeoutMs>180000)throw new Error('AI_REQUEST_TIMEOUT_MS must be 1000..180000');
  if(config.aiEncryptionKey&&!/^[a-fA-F0-9]{64}$/.test(config.aiEncryptionKey))throw new Error('AI_CONFIG_ENCRYPTION_KEY must be 64 hex characters');
  if(production&&config.learnerOrigin&&!config.learnerOrigin.startsWith('https://'))throw new Error('Production requires HTTPS LEARNER_ORIGIN');
  config.publicUrl=(process.env.PUBLIC_URL||config.origin).replace(/\/+$/,'');
  if(!/^https?:\/\/[^\s]+$/.test(config.publicUrl))throw new Error('PUBLIC_URL must be an absolute HTTP(S) URL');
  if(production&&!config.publicUrl.startsWith('https://'))throw new Error('Production requires HTTPS PUBLIC_URL');
  if(config.adminPassword&&config.adminPassword.length<12)throw new Error('BOOTSTRAP_ADMIN_PASSWORD must contain at least 12 characters');
  if(config.openmaicUrl&&(!config.bridgeSecret||config.bridgeSecret.length<32))throw new Error('OpenMAIC requires a shared bridge secret of at least 32 characters');
  config.s3=readS3();
  config.platformTts=readPlatformTts(production);
  config.platformAsr=readPlatformAsr(production);
  config.platformLlm=readPlatformLlm(production);
  config.smtp=readSmtp();
  config.sms=readSms(production);
  config.requirePasswordChange = (process.env.REQUIRE_PASSWORD_CHANGE ? ['1','true','yes'].includes(process.env.REQUIRE_PASSWORD_CHANGE.toLowerCase()) : production);
  config.trustProxy = ['1','true','yes'].includes((process.env.TRUST_PROXY||'').toLowerCase());
  config.metricsToken = process.env.METRICS_TOKEN?.trim()||undefined;
  config.widgetSigningKey = process.env.WIDGET_SIGNING_KEY?.trim()||undefined;
  // 默认 Report-Only：先在真实页面收集违规，`CSP_ENFORCE=1` 才真正拦截。
  config.cspReportOnly = !['1','true','yes'].includes((process.env.CSP_ENFORCE||'').toLowerCase());
  // 全局限流按纯 IP 记账，账号级额度另见 account-quota.ts；两层数值都必须显式可调。
  config.globalRateLimitMax = Number(process.env.GLOBAL_RATE_LIMIT_MAX||1200);
  if(!Number.isInteger(config.globalRateLimitMax)||config.globalRateLimitMax<10||config.globalRateLimitMax>100000)
    throw new Error('GLOBAL_RATE_LIMIT_MAX must be 10..100000');
  config.accountRateLimitMax = Number(process.env.ACCOUNT_RATE_LIMIT_MAX||600);
  if(!Number.isInteger(config.accountRateLimitMax)||config.accountRateLimitMax<0||config.accountRateLimitMax>100000)
    throw new Error('ACCOUNT_RATE_LIMIT_MAX must be 0..100000');
  if(config.widgetSigningKey&&!/^[a-fA-F0-9]{64}$/.test(config.widgetSigningKey))throw new Error('WIDGET_SIGNING_KEY must be 64 hex characters');
  // 直连部署下伪造 X-Forwarded-For 即可换一个新的 IP 桶，因此不能默认开启。
  if(production&&!config.trustProxy)console.warn('warning: TRUST_PROXY is off; rate limiting keys on the proxy IP. Set TRUST_PROXY=1 only when every request arrives through your own reverse proxy.');
  return config;
}
/** S3 五项配置缺一即视为未启用对象存储，全部走本地目录。 */
function readS3():S3Settings|undefined {
  const values=[process.env.S3_ENDPOINT,process.env.S3_REGION,process.env.S3_BUCKET,process.env.S3_ACCESS_KEY_ID,process.env.S3_SECRET_ACCESS_KEY].map(v=>v?.trim());
  const provided=values.filter(Boolean).length;
  if(!provided)return undefined;
  if(provided<5)throw new Error('S3 requires S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY');
  return {endpoint:values[0]!,region:values[1]!,bucket:values[2]!,accessKeyId:values[3]!,secretAccessKey:values[4]!,forcePathStyle:['1','true','yes'].includes((process.env.S3_FORCE_PATH_STYLE||'1').toLowerCase())};
}
function readPlatformTts(production:boolean):PlatformTts|undefined {
  const baseUrl=process.env.PLATFORM_TTS_BASE_URL?.trim(),model=process.env.PLATFORM_TTS_MODEL?.trim(),apiKey=process.env.PLATFORM_TTS_API_KEY?.trim();
  if(!baseUrl||!model||!apiKey)return undefined;
  const speed=Number(process.env.PLATFORM_TTS_SPEED||1);
  if(!Number.isFinite(speed)||speed<0.5||speed>2)throw new Error('PLATFORM_TTS_SPEED must be 0.5..2');
  const volume=Number(process.env.PLATFORM_TTS_VOLUME||1);
  if(!Number.isFinite(volume)||volume<0||volume>2)throw new Error('PLATFORM_TTS_VOLUME must be 0..2');
  if(production&&!baseUrl.startsWith('https://'))throw new Error('Production requires HTTPS PLATFORM_TTS_BASE_URL');
  return {baseUrl,model,voice:process.env.PLATFORM_TTS_VOICE?.trim()||'alloy',format:process.env.PLATFORM_TTS_FORMAT?.trim()||'mp3',speed,volume,apiKey};
}
function readPlatformAsr(production:boolean):PlatformAsr|undefined {
  const baseUrl=process.env.PLATFORM_ASR_BASE_URL?.trim(),model=process.env.PLATFORM_ASR_MODEL?.trim(),apiKey=process.env.PLATFORM_ASR_API_KEY?.trim();
  if(!baseUrl||!model||!apiKey)return undefined;
  if(production&&!baseUrl.startsWith('https://'))throw new Error('Production requires HTTPS PLATFORM_ASR_BASE_URL');
  return {baseUrl,model,language:process.env.PLATFORM_ASR_LANGUAGE?.trim()||'zh',apiKey};
}
function readPlatformLlm(production:boolean):PlatformLlm|undefined {
  const baseUrl=process.env.PLATFORM_LLM_BASE_URL?.trim(),model=process.env.PLATFORM_LLM_MODEL?.trim(),apiKey=process.env.PLATFORM_LLM_API_KEY?.trim();
  if(!baseUrl||!model||!apiKey)return undefined;
  if(production&&!baseUrl.startsWith('https://'))throw new Error('Production requires HTTPS PLATFORM_LLM_BASE_URL');
  return {baseUrl,model,apiKey};
}
function readSmtp():SmtpSettings|undefined {
  const host=process.env.SMTP_HOST?.trim(),from=process.env.SMTP_FROM?.trim();
  if(!host&&!from)return undefined;
  if(!host||!from)throw new Error('SMTP requires both SMTP_HOST and SMTP_FROM');
  const port=Number(process.env.SMTP_PORT||587);
  if(!Number.isInteger(port)||port<1||port>65535)throw new Error('SMTP_PORT must be 1..65535');
  return {host,port,secure:['1','true','yes'].includes((process.env.SMTP_SECURE||'').toLowerCase()),user:process.env.SMTP_USER?.trim()||undefined,pass:process.env.SMTP_PASS||undefined,from};
}
function readSms(production:boolean):SmsSettings|undefined {
  const accessKeyId=process.env.SMS_ACCESS_KEY_ID?.trim(),accessKeySecret=process.env.SMS_ACCESS_KEY_SECRET?.trim(),signName=process.env.SMS_SIGN_NAME?.trim(),templateCode=process.env.SMS_TEMPLATE_CODE?.trim();
  if(!accessKeyId&&!accessKeySecret&&!signName&&!templateCode)return undefined;
  if(!accessKeyId||!accessKeySecret||!signName||!templateCode)
    throw new Error('SMS requires SMS_ACCESS_KEY_ID, SMS_ACCESS_KEY_SECRET, SMS_SIGN_NAME and SMS_TEMPLATE_CODE');
  const endpoint=process.env.SMS_ENDPOINT?.trim()||undefined;
  if(production&&endpoint&&!endpoint.startsWith('https://'))throw new Error('Production requires HTTPS SMS_ENDPOINT');
  return {provider:'aliyun',accessKeyId,accessKeySecret,signName,templateCode,endpoint};
}
