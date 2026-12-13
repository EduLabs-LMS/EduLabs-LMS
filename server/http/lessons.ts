import 'server-only';
import { NextRequest,NextResponse } from 'next/server';
import { z } from 'zod';
import { isFirebaseStaging } from '@/shared/auth-config';
import { validFirebaseOrigin } from '@/server/http/firebase/route';
import { learningService,lessonFailure } from '@/server/services/lessons';
import { lessonId,lessonUploadIntent } from '@/shared/contracts/lessons';

// A9-06: an upload is held in memory (up to 50 MB) while sharp checks it, so at most UPLOAD_SLOTS run at once in this process; the next one is
// told to try again. Per process, like the limiters (A9-10). The slot is freed in finally, whatever happens.
const UPLOAD_SLOTS=3;let uploadsRunning=0;
// A9-04: a malformed request gets one fixed sentence; the detail is logged (field paths and codes only, never the request body).
export const badInputSentence='Check the entered details.';
export function badInput(e:unknown):e is Error{return e instanceof z.ZodError||e instanceof SyntaxError||e instanceof URIError;}
export function logBadInput(route:string,e:Error){console.warn(route+': rejected input',{kind:e.name,issues:e instanceof z.ZodError?e.issues.map(i=>({path:i.path.join('.'),code:i.code})):undefined});}

export async function lessonsPOST(request:NextRequest,context:{params:Promise<{courseId:string;action:string}>}) {
 if(!isFirebaseStaging()||process.env.LMS_DATA_BACKEND!=='supabase-staging')return NextResponse.json({error:'Not found'},{status:404});
 if(!validFirebaseOrigin(request))return NextResponse.json({error:'Invalid origin'},{status:403});
 let slot=false;
 try {
  const {courseId,action}=await context.params;lessonId.parse(courseId);
  if(!['edit','progress','upload','media','cleanup','upload-intent','finish-upload'].includes(action))throw lessonFailure('Not found',404);
  const service=await learningService(courseId,['edit','upload','cleanup','upload-intent','finish-upload'].includes(action));
  if(action==='upload'){
   if(uploadsRunning>=UPLOAD_SLOTS)return NextResponse.json({error:'Uploads are busy right now. Try again in a moment.'},{status:503,headers:{'Cache-Control':'no-store','Retry-After':'10'}});
   uploadsRunning++;slot=true;
  }
  const limit=action==='upload'?50_000_000:600000;
  const reader=request.body?.getReader();if(!reader)throw lessonFailure('Body required');
  let size=0;const chunks:Uint8Array[]=[];
  while(true){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>limit){await reader.cancel();throw lessonFailure('Request too large',413);}chunks.push(value);}
  let result;
  if(action==='upload')result=await service.upload(Buffer.concat(chunks),request.headers.get('content-type')??'',decodeURIComponent(request.headers.get('x-file-name')??'resource'));
  else {
   if(!request.headers.get('content-type')?.startsWith('application/json'))throw lessonFailure('JSON required',415);
   const input=JSON.parse(Buffer.concat(chunks).toString('utf8'));
   if(action==='edit')result={id:await service.edit(input)};
   else if(action==='upload-intent'){const v=lessonUploadIntent.parse(input);result=await service.registerUpload(v.mime,v.name);}
   else if(action==='finish-upload'){const v=z.object({id:lessonId}).strict().parse(input);result=await service.finishUpload(v.id);}
   else if(action==='cleanup'){const v=z.object({id:lessonId}).strict().parse(input);result=await service.cleanup(v.id);}
   else if(action==='media'){const v=z.object({id:lessonId}).strict().parse(input);result={url:await service.media(v.id)};}
   else {const v=z.object({offeringId:lessonId,segmentId:lessonId,position:z.number().int().min(0).max(604800),complete:z.boolean(),revision:z.number().int().nonnegative()}).strict().parse(input);result=await service.saveProgress(v.offeringId,v.segmentId,v.position,v.complete,v.revision);}
  }
  return NextResponse.json(result,{headers:{'Cache-Control':'no-store'}});
 }catch(e){
  if(badInput(e)){logBadInput('Lessons',e);return NextResponse.json({error:badInputSentence},{status:400,headers:{'Cache-Control':'no-store'}});}
  const status=(e as {status?:number}).status??503;
  return NextResponse.json({error:status===503?'Lessons is unavailable. Retry or contact your teacher.':(e as Error).message},{status,headers:{'Cache-Control':'no-store'}});
 }finally{if(slot)uploadsRunning--;}
}
