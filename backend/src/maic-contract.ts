import { DSL_VERSION, validateScene, validateStage, type SceneType } from '@openmaic/dsl';
import { z } from 'zod';
import { numberOf } from './json-value.ts';
import type { ClassroomDocument } from '../../shared/classroom.ts';

/**
 * validateScene 通过后确实成立的字段：id/stageId 是字符串、type 是四种之一、slide 的 content.canvas 是对象。
 * canvas 里的 elements/viewport* 由 DSL 之外的本函数继续判，所以只声明成「按键取值的对象」，不用 as any。
 */
type ValidatedScene={id:string;stageId:string;type:SceneType;content:{canvas:Record<string,unknown>}};

export function validClassroom(value:unknown):value is ClassroomDocument{
 if(!value||typeof value!=='object')return false;
 const document=value as ClassroomDocument;
 if(document.dslVersion!==DSL_VERSION||!validateStage(document.stage).valid||!Array.isArray(document.scenes)||document.scenes.length<1||document.scenes.length>100)return false;
 const ids=new Set<string>();
 for(const unknownScene of document.scenes){
  if(!validateScene(unknownScene).valid)return false;
  const scene=unknownScene as ValidatedScene;
  if(!/^[\w-]{1,128}$/.test(scene.id)||ids.has(scene.id)||scene.stageId!==document.stage.id)return false;
  ids.add(scene.id);
  if(scene.type==='slide'){
   const canvas=scene.content.canvas;
   const viewportSize=numberOf(canvas.viewportSize),viewportRatio=numberOf(canvas.viewportRatio);
   if(!Array.isArray(canvas.elements)||canvas.elements.length>1000||viewportSize===undefined||viewportSize<=0||viewportRatio===undefined||viewportRatio<=0)return false;
  }
 }
 return Buffer.byteLength(JSON.stringify(value))<=1500000;
}
export const classroomSchema=z.custom<ClassroomDocument>(validClassroom,'课堂文档不符合当前 OpenMAIC DSL，或超过大小限制');
