import {useDiscardConfirmation} from './discard-confirmation';
import { randomId } from '../../shared/random-id.ts';
import { useEffect, useRef, useState } from 'react';
import { RefreshCw, Sparkles } from 'lucide-react';
import type { Course, Knowledge } from './domain';
import { Field } from './ui';
import * as api from './api';

const stateLabels:Record<string,string>={queued_outline:'等待生成大纲',running_outline:'正在生成大纲',awaiting_outline:'待审阅大纲',queued_scenes:'等待生成场景',running_scenes:'正在生成场景',ready:'待应用课程草稿',paused:'已暂停',cancelled:'已取消',applied:'已应用草稿'};
export function LocalAuthoringPanel({courses,knowledge,onDataChange,onBusyChange,onDirtyChange,canConfigure}:{canConfigure:boolean;courses:Course[];knowledge:Knowledge[];onDataChange:()=>Promise<void>;onBusyChange:(busy:boolean)=>void;onDirtyChange:(dirty:boolean)=>void}){
 const discard=useDiscardConfirmation();
 const [courseId,setCourseId]=useState(courses.find(c=>c.status==='draft'&&c.kind==='learn')?.id||'');
 const [requirement,setRequirement]=useState('');const [knowledgeIds,setKnowledgeIds]=useState<string[]>([]);
 const [showForm,setShowForm]=useState(true);const initialCourseId=useRef(courseId);const [submittedId,setSubmittedId]=useState<string|null>(null);
 const formDirty=showForm&&(requirement!==''||knowledgeIds.length>0||courseId!==initialCourseId.current);const unsaved=useRef(false);
 const [jobs,setJobs]=useState<any[]>([]);const [job,setJob]=useState<any>(null);const [outlines,setOutlines]=useState<any[]>([]);
 const [busy,setBusy]=useState(false);const [error,setError]=useState('');const [message,setMessage]=useState('');
 const panelRef=useRef<HTMLElement>(null),errorRef=useRef<HTMLDivElement>(null);
 useEffect(()=>{if(error)errorRef.current?.focus();},[error]);
 const [configured,setConfigured]=useState<boolean|null>(null);const key=useRef(randomId());
 const working=useRef(false);const requestSequence=useRef(0);const selected=useRef<string|null>(null);const active=useRef(true);const dirty=useRef(false);const outlineRevision=useRef(0);
 const load=async()=>{const sequence=++requestSequence.current;const result=await api.localAuthoringJobs();if(!active.current||sequence!==requestSequence.current)return;setJobs(result.items);const selectedId=selected.current;if(selectedId){const detail=await api.localAuthoringJob(selectedId);if(active.current&&sequence===requestSequence.current&&selected.current===selectedId){setJob(detail);if(!dirty.current){setOutlines(detail.outline);outlineRevision.current=detail.revision;}}}};
 useEffect(()=>{active.current=true;void Promise.all([load(),api.localAuthoringStatus().then(s=>{if(active.current)setConfigured(s.configured);})]).catch(e=>{if(active.current)setError(e.message);});const timer=setInterval(()=>{if(!working.current)void load().catch(()=>{});},3000);return()=>{active.current=false;requestSequence.current++;clearInterval(timer);};},[]);
 useEffect(()=>{onBusyChange(busy);return()=>onBusyChange(false);},[busy,onBusyChange]);
 unsaved.current=dirty.current||formDirty;
 useEffect(()=>{onDirtyChange(unsaved.current);});
 useEffect(()=>{const before=(event:BeforeUnloadEvent)=>{if(unsaved.current){event.preventDefault();event.returnValue='';}};window.addEventListener('beforeunload',before);return()=>{window.removeEventListener('beforeunload',before);onDirtyChange(false);};},[onDirtyChange]);
 const work=async(action:()=>Promise<void>)=>{if(working.current)return;working.current=true;panelRef.current?.focus();requestSequence.current++;setBusy(true);setError('');setMessage('');try{await action();}catch(e){setError((e as Error).message);}finally{working.current=false;setBusy(false);}};
 const resetForm=()=>{const id=courses.find(c=>c.status==='draft'&&c.kind==='learn')?.id||'';initialCourseId.current=id;setCourseId(id);setRequirement('');setKnowledgeIds([]);};
 const show=async(id:string)=>{const sequence=++requestSequence.current;const detail=await api.localAuthoringJob(id);if(!active.current||sequence!==requestSequence.current)return;selected.current=id;dirty.current=false;resetForm();setShowForm(false);setJob(detail);setOutlines(detail.outline);outlineRevision.current=detail.revision;};
 const modelReady=()=>{if(configured===true)return true;setError(configured===false?'模型服务尚未配置，请完成配置后继续生成。':'尚未确认模型配置，请刷新状态后继续。');return false;};
 const command=async(action:'confirm'|'retry'|'cancel'|'apply')=>{if((action==='confirm'||action==='retry')&&!modelReady())return;return work(async()=>{
  requestSequence.current++;const course=courses.find(c=>c.id===job.courseId);const next=await api.localAuthoringCommand(job.id,job.revision,action,action==='apply'?course?.updatedAt:undefined);setJob(next);dirty.current=false;setOutlines(next.outline);await onDataChange();await load();setMessage(action==='apply'?'课堂已应用到课程草稿。请继续编辑并预览，确认后发布。':'操作已保存。');
 });};
 const readSubmitted=async(id:string)=>{await show(id);await onDataChange();await load();setSubmittedId(null);setMessage('制课任务已提交。可以关闭窗口，稍后回来查看进度。');};
 const create=()=>{if(!modelReady()||!courses.some(c=>c.id===courseId&&c.status==='draft'&&c.kind==='learn')||!requirement.trim()||knowledgeIds.length>20)return;void work(async()=>{
  const created=await api.startLocalAuthoring({courseId,requirement,knowledgeIds},key.current);key.current=randomId();resetForm();dirty.current=false;selected.current=created.id;setJob(null);setOutlines([]);setShowForm(false);setSubmittedId(created.id);
  try{await readSubmitted(created.id);}catch(e){throw new Error(`制课任务已提交，读取最新状态失败。${(e as Error).message}`,{cause:e});}
 });};
 return <section ref={panelRef} tabIndex={-1} aria-label="本地 AI 制课" className="authoring-panel">
  {discard.confirmation&&<div className="notice">{discard.confirmation}</div>}<fieldset disabled={discard.pending} style={{border:0,padding:0,margin:0,minWidth:0}}><div className="authoring-heading"><div><h3 className="subheading">资料制课</h3><p className="muted">选择资料、审阅大纲、生成课堂，最后应用到课程草稿。</p></div>{!showForm&&<button type="button" className="button" disabled={busy||Boolean(submittedId)} onClick={()=>discard.request(dirty.current,()=>{dirty.current=false;setOutlines(job?.outline||[]);setShowForm(true);},'当前大纲有未保存的修改，新建制课任务前将放弃。','放弃修改并新建')}>新建制课任务</button>}</div>
  {error&&<div ref={errorRef} tabIndex={-1} role="alert" className="error-message">{error}</div>}{message&&<p role="status" className="notice">{message}</p>}
  <div className="notice authoring-model-status"><p>{configured===null?'模型配置尚未确认，暂不可生成。':configured?'模型服务已配置。生成内容须经人工审阅后发布。':canConfigure?'请先在“模型设置”保存并验证服务，再返回生成课堂。':'模型服务尚未配置。请联系企业管理员完成配置，再返回生成课堂。'}</p><button className="button" type="button" disabled={busy} onClick={()=>void work(async()=>{setConfigured(null);setConfigured((await api.localAuthoringStatus()).configured);await load();})}><RefreshCw size={16}/>刷新状态</button></div>
  {submittedId&&<div className="notice"><p>制课任务已提交，无需再次生成。{busy?'正在读取任务状态…':'请重试读取任务状态。'}</p><button className="button" type="button" disabled={busy} onClick={()=>void work(()=>readSubmitted(submittedId))}>重试读取任务</button></div>}
  {showForm&&<form onSubmit={e=>{e.preventDefault();discard.request(dirty.current,create,'大纲有未保存的修改，生成新任务后将放弃。','放弃修改并生成新任务');}}>
   <fieldset disabled={busy} style={{border:0,margin:0,padding:0}}>
    <Field label="目标学习课程草稿"><select required value={courseId} onChange={e=>{setCourseId(e.target.value);key.current=randomId();}}><option value="">请选择学习课程草稿</option>{courses.filter(c=>c.status==='draft'&&c.kind==='learn').map(c=><option value={c.id} key={c.id}>{c.title}</option>)}</select></Field>
    {!courses.some(c=>c.status==='draft'&&c.kind==='learn')&&<p className="notice">当前没有学习课程草稿。请先前往“课程管理”新建草稿，再回到这里生成课堂。</p>}
    <div className="field"><span>制课资料（最多20份，总正文不超过10万字符）</span>
     {knowledge.filter(k=>k.status!=='archived').length?knowledge.filter(k=>k.status!=='archived').map(k=><div className="ordered-row" key={k.id}>
      <label className="authoring-material" style={{display:'flex',gap:10,alignItems:'center',flex:1,minWidth:0}}><input type="checkbox" disabled={k.status!=='ready'} checked={knowledgeIds.includes(k.id)} onChange={e=>{setKnowledgeIds(ids=>e.target.checked?[...ids,k.id]:ids.filter(id=>id!==k.id));key.current=randomId();}}/><span>{k.name}<small className="muted" style={{display:'block'}}>{k.parseError|| (k.status==='ready'?'已提取正文':k.parsing?'正在解析':'待解析')}{k.pageCount?` · ${k.pageCount} 页`:''}</small></span></label>
      {k.status!=='ready'&&<button className="button" type="button" disabled={k.parsing} onClick={()=>void work(async()=>{try{await api.parseMaterial(k.id);}finally{await onDataChange();}setMessage('资料已解析，可以加入制课。');})}>解析正文</button>}
     </div>):<p className="notice">暂无资料。可以先上传知识文件，也可以仅根据制课要求生成。</p>}
    </div>
    <Field label="制课要求"><textarea required rows={3} maxLength={10000} placeholder="描述受众、主题、学习目标和课时安排" value={requirement} onChange={e=>{setRequirement(e.target.value);key.current=randomId();}}/></Field>
    <button className="button primary" type="submit" disabled={!courses.some(c=>c.id===courseId&&c.status==='draft'&&c.kind==='learn')||configured!==true||knowledgeIds.length>20}><Sparkles size={16}/>生成大纲</button>
   </fieldset>
  </form>}
  <h3 className="subheading">制课任务</h3>
  {!jobs.length?<p className="muted info-line">尚无本地制课任务。</p>:jobs.map(item=><div className="ordered-row" key={item.id}><div style={{flex:1,minWidth:0}}><strong>{courses.find(c=>c.id===item.courseId)?.title||item.courseId}</strong><p className="muted">{stateLabels[item.state]||item.state}{item.totalScenes?` · ${item.completedScenes}/${item.totalScenes} 个场景`:''}</p><small className="muted">创建于 {new Date(item.createdAt).toLocaleString('zh-CN')}</small></div><button className="button" aria-label={`查看${courses.find(c=>c.id===item.courseId)?.title||'制课任务'}，${new Date(item.createdAt).toLocaleString('zh-CN')}`} disabled={busy} onClick={()=>discard.request(unsaved.current,()=>void work(async()=>{await show(item.id);setSubmittedId(null);}),'制课要求、资料选择或大纲有未保存的修改，加载任务后将放弃。','放弃修改并加载')}>查看</button></div>)}
  {job&&<section className="notice" aria-label="制课任务详情"><h3>{stateLabels[job.state]||job.state} · {job.courseTitle||'课堂'}</h3><p className="muted">模型：{job.model} · 已保存 {job.completedScenes}/{job.totalScenes} 个场景</p>{job.error&&<p role="alert" className="error-message">{job.error}</p>}
   {['awaiting_outline','paused'].includes(job.state)&&outlines.length>0&&<>
    <p>{job.state==='paused'?'当前步骤未完成。可修改未生成的场景类型或内容，保存后继续生成；已生成场景会保留。':'编辑每个场景的标题、说明和知识点；保存后再确认生成。'}{dirty.current&&<strong role="status"> 当前大纲有未保存修改。</strong>}</p>
    {job.state==='paused'&&job.completedScenes>0&&<p className="authoring-completed">已保存 {job.completedScenes} 个场景：{outlines.slice(0,job.completedScenes).map((item:any)=>item.title).join('、')}</p>}
    <fieldset disabled={busy} style={{border:0,padding:0}}>{outlines.map((outline,index)=>job.state==='paused'&&index<job.completedScenes?null:<div className="authoring-outline" key={outline.id}><strong>场景 {index+1} · {({slide:'课件',quiz:'测验',interactive:'互动',pbl:'项目训练'} as Record<string,string>)[outline.type]}</strong>
     {index>=job.completedScenes&&<Field label={`场景 ${index+1} 类型`}><select value={outline.type} onChange={e=>{dirty.current=true;setOutlines(items=>items.map((v,i)=>i===index?{...v,type:e.target.value,widgetType:undefined,widgetOutline:undefined,interactiveConfig:undefined}:v));}}><option value="slide">文本课件</option><option value="quiz">测验</option><option value="pbl">项目训练</option><option value="interactive">互动组件</option></select></Field>}
     {outline.type==='interactive'&&<Field label={`场景 ${index+1} 互动形式`}><select value={outline.widgetType||'simulation'} onChange={e=>{dirty.current=true;setOutlines(items=>items.map((v,i)=>i===index?{...v,widgetType:e.target.value,widgetOutline:{concept:v.title},interactiveConfig:undefined}:v));}}>{[['simulation','模拟练习'],['diagram','交互图解'],['animation','动画演示'],['game','知识游戏'],['visualization3d','三维图解']].map(([value,label])=><option key={value} value={value}>{label}</option>)}{outline.widgetType&&!['simulation','diagram','animation','game','visualization3d'].includes(outline.widgetType)&&<option value={outline.widgetType}>历史互动形式（请重新选择）</option>}</select><small>{outline.widgetType==='procedural-skill'?'当前版本不支持该互动形式，请在大纲中选择其他形式后保存。':outline.widgetType&&!outline.widgetOutline?'请重新选择互动形式后保存大纲。':'互动内容将使用独立沙箱运行；发布前请预览每个按钮与反馈。'}</small></Field>}
     <Field label={`场景 ${index+1} 标题`}><input disabled={index<job.completedScenes} maxLength={160} value={outline.title} onChange={e=>{dirty.current=true;setOutlines(items=>items.map((v,i)=>i===index?{...v,title:e.target.value}:v));}}/></Field>
     <Field label={`场景 ${index+1} 说明`}><textarea disabled={index<job.completedScenes} rows={2} maxLength={10000} value={outline.description} onChange={e=>{dirty.current=true;setOutlines(items=>items.map((v,i)=>i===index?{...v,description:e.target.value}:v));}}/></Field>
     <Field label={`场景 ${index+1} 知识点（每行一个）`}><textarea disabled={index<job.completedScenes} rows={2} value={outline.keyPoints.join('\n')} onChange={e=>{dirty.current=true;setOutlines(items=>items.map((v,i)=>i===index?{...v,keyPoints:e.target.value.split('\n')}:v));}}/></Field>
    </div>)}</fieldset>
    <div className="title-actions"><button className="button" disabled={busy||!dirty.current} onClick={()=>void work(async()=>{requestSequence.current++;const next=await api.saveLocalOutline(job.id,outlineRevision.current,outlines);dirty.current=false;outlineRevision.current=next.revision;setJob(next);setOutlines(next.outline);await onDataChange();setMessage('大纲修订已保存。');})}>保存大纲</button>{job.state==='awaiting_outline'&&<button className="button primary" disabled={busy||dirty.current||configured!==true} onClick={()=>void command('confirm')}>确认大纲并生成课堂</button>}</div>
   </>}
   {job.state==='paused'&&<button className="button primary" disabled={busy||dirty.current||configured!==true} onClick={()=>void command('retry')}>{dirty.current?'请先保存修改':'保留已完成内容并重试'}</button>}
   {job.state==='ready'&&<><p>应用会替换目标草稿的课堂内容和课时。发布后的课程不受影响。</p><button className="button primary" disabled={busy} onClick={()=>void command('apply')}>应用到课程草稿</button></>}
   {!['ready','applied','cancelled'].includes(job.state)&&<button className="button" style={{marginLeft:10}} disabled={busy} onClick={()=>discard.request(dirty.current,()=>void command('cancel'),'大纲有未保存的修改，取消任务后将放弃。','放弃修改并取消任务')}>取消任务</button>}
   {job.events?.length>0&&<details style={{marginTop:16}}><summary>任务记录</summary>{job.events.map((item:any)=><p className="muted" key={item.id}>{item.detail}</p>)}</details>}
  </section>}
 </fieldset></section>;
}
