import {useEffect,useRef,useState} from 'react';
import {FileText,RefreshCw} from 'lucide-react';
import type {Knowledge,Member,Tenant} from './domain';
import * as api from './api';
import {Modal,displayDate} from './ui';
import {KnowledgeAudiencePanel} from './knowledge-audience-panel';

export function KnowledgeDetailDialog({knowledge:k,tenant,members,onClose,onRefresh}:{knowledge:Knowledge;tenant:Tenant;members:Member[];onClose:()=>void;onRefresh:()=>Promise<void>}){
 const[parsing,setParsing]=useState(false),[savingScope,setSavingScope]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState(''),[scopeDirty,setScopeDirty]=useState(false),[discardPrompt,setDiscardPrompt]=useState(false);
 // 列表快照不再下发正文：打开详情时按需拉取，避免把整份资料塞进 /api/bootstrap。
 const[text,setText]=useState<string|undefined>(k.text),[loadingText,setLoadingText]=useState(false),[textError,setTextError]=useState(''),[textEpoch,setTextEpoch]=useState(0);
 const hasText=(k.textLength??0)>0;
 const refreshing=useRef(false),latestRefresh=useRef(onRefresh);latestRefresh.current=onRefresh;
 const busy=parsing||savingScope;
 const continueRef=useRef<HTMLButtonElement>(null),scopeRef=useRef<HTMLDivElement>(null),hadPrompt=useRef(false);
 const close=()=>{if(busy)return;if(discardPrompt){setDiscardPrompt(false);return;}if(scopeDirty){setDiscardPrompt(true);return;}onClose();};
 useEffect(()=>{if(k.text!==undefined){setText(k.text);return;}if(!hasText){setText(undefined);setLoadingText(false);setTextError('');return;}let active=true;setLoadingText(true);setTextError('');api.knowledgeContent(k.id).then(result=>{if(active)setText(result.text);}).catch(e=>{if(active)setTextError((e as Error).message);}).finally(()=>{if(active)setLoadingText(false);});return()=>{active=false;};},[k.id,k.text,k.textLength,textEpoch]);
 useEffect(()=>{if(discardPrompt)continueRef.current?.focus();else if(hadPrompt.current)scopeRef.current?.querySelector<HTMLElement>('select,input,button')?.focus();hadPrompt.current=discardPrompt;},[discardPrompt]);
 useEffect(()=>{const warn=(event:BeforeUnloadEvent)=>{if(scopeDirty||savingScope){event.preventDefault();event.returnValue='';}};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[scopeDirty,savingScope]);
 useEffect(()=>{if(!k.parsing)return;const timer=setInterval(async()=>{if(refreshing.current)return;refreshing.current=true;try{await latestRefresh.current();}catch(e){setError((e as Error).message);}finally{refreshing.current=false;}},2500);return()=>clearInterval(timer);},[k.parsing]);
 const parse=async()=>{setParsing(true);setError('');setMessage('');try{await api.parseMaterial(k.id);setMessage('正文解析完成，已更新预览，可用于资料制课。');}catch(e){setError((e as Error).message);}finally{try{await onRefresh();setTextEpoch(value=>value+1);}catch(e){setError(`更新文件状态失败：${(e as Error).message}`);}setParsing(false);}};
 return <Modal wide title="文件详情" description={k.name} onClose={close} closeDisabled={busy} footer={discardPrompt?<><p className="footer-note" role="alert">知识范围有未保存的修改，关闭后将放弃。</p><button className="button" ref={continueRef} onClick={()=>setDiscardPrompt(false)}>继续编辑</button><button className="button" onClick={onClose}>放弃修改并关闭</button></>:<button className="button primary" disabled={busy} onClick={close}>完成</button>}>
 <div className="detail-facts"><span>所属企业<strong>{tenant.name}</strong></span><span>文件分类<strong>{k.category}</strong></span><span>处理状态<strong>{k.status==='archived'?'已归档':parsing||k.parsing?'正在解析':k.parseError?'解析失败':k.status==='ready'?'正文可用':'待解析'}</strong></span><span>更新时间<strong>{displayDate(k.updatedAt)}</strong></span><span>文本页数<strong>{k.pageCount||(hasText?'未记录页数':'尚未解析')}</strong></span></div>
 {error&&<p role="alert" className="error-message">{error}</p>}{k.parseError&&k.parseError!==error&&<p role="alert" className="error-message">{k.parseError}</p>}{message&&<p role="status" className="notice">{message}</p>}
 {k.status!=='archived'&&<div className="title-actions"><button className="button" disabled={busy||k.parsing} onClick={()=>void parse()}><FileText size={16}/>{parsing||k.parsing?'正在解析…':k.parseError?'重试解析':hasText?'重新解析正文':'解析正文'}</button><button className="button" disabled={busy} onClick={()=>void onRefresh().catch(e=>setError(e.message))}><RefreshCw size={16}/>刷新状态</button></div>}
 <h3 className="subheading">正文预览</h3>{text!==undefined?<><p className="muted">{text.length.toLocaleString('zh-CN')} 字符 · 原文件保留，生成课程时会保存资料快照。</p><pre className="document-preview">{text}</pre></>:loadingText?<p role="status" className="notice">正在读取正文…</p>:textError?<><p role="alert" className="error-message">正文读取失败：{textError}</p><button className="button" onClick={()=>setTextEpoch(value=>value+1)}>重试读取正文</button></>:<p className="notice">尚无正文。点击解析正文后可预览并用于制课；扫描件需先进行 OCR。</p>}
 {k.status!=='archived'&&<div ref={scopeRef}><KnowledgeAudiencePanel key={k.id} knowledge={k} departments={tenant.departments} members={members} onSaved={onRefresh} onBusyChange={setSavingScope} onDirtyChange={setScopeDirty} disabled={parsing||k.parsing||discardPrompt}/></div>}
 </Modal>;
}
