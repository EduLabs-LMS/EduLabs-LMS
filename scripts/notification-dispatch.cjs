// Trusted server process only. Never imported by the application/browser.
// --in-app-only runs due-session reminders without claiming push deliveries.
// Track G1 (A7-04, A7-05, A7-08, A7-09, A7-16): the loop drains at once while there is more to do, sends in batches of 200 with 20 in parallel, stops and
// hands the unsent jobs back when the push provider refuses the keys (401/403), runs the weekly retention and the daily Storage list through
// public.worker_task, and writes a small status file for the host monitor (infra/monitor.sh). This one file is what the worker image carries
// (the Dockerfile copies it and infra/worker.cjs): nothing here may require another file of the repository.
const {createClient}=require('@supabase/supabase-js');
const assert=require('node:assert/strict');
// Every call of the worker to the database API is bounded (A0-06): a call that does not answer in 15 s is abandoned, so the loop never waits for ever
// on a held lock. The database side gives up earlier (lock_timeout 3 s on every function the worker calls); this is the bound for what that cannot
// cover, such as a connection that stops answering. An abandoned call is an error of that loop run; the next run starts clean.
const callLimitMs=15000;
const batchSize=200,sendParallel=20,sleepMs=30000;
function boundedFetch(ms=callLimitMs,base=(...a)=>fetch(...a)){
 return (input,init={})=>{const own=AbortSignal.timeout(ms);return base(input,{...init,signal:init&&init.signal?AbortSignal.any([init.signal,own]):own});};
}
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

// One claim of up to `limit` push jobs, sent `sendParallel` at a time. A 401 or 403 from the provider means the keys are refused (A7-08): the unsent jobs are
// handed back with `release` (due again after options.releaseSeconds) and the result says `halted`, so the loop stops pushing and a person is told.
async function dispatch(client,webpush,inAppOnly=false,options={}){
 const limit=Math.min(Math.max(Number(options.limit)||batchSize,1),batchSize);
 if(inAppOnly){
  const {data,error}=await client.rpc('notification_worker',options.again?{p_action:'sweep',p_data:{again:true}}:{p_action:'sweep'});
  if(error)throw Error('Notification queue unavailable; no successful dispatch claimed.');
  return {swept:true,...(data&&data.more===true?{more:true}:{})};
 }
 const {data,error}=await client.rpc('notification_worker',{p_action:'claim',p_data:options.again?{limit,again:true}:{limit}});
 if(error)throw Error('Notification queue unavailable; no successful dispatch claimed.');
 assert.ok(Array.isArray(data),'Invalid delivery queue response');let sent=0,failed=0,invalidated=0,halted=0;const unsent=[];let next=0;
 const runner=async()=>{for(;;){
  const i=next++;if(i>=data.length)return;const d=data[i];
  if(halted){unsent.push(d);continue;}
  let status=0;
  const checked=await client.rpc('notification_worker',{p_action:'check',p_data:{id:d.id,lease:d.lease}});
  if(checked.error)throw Error('Delivery authorization recheck failed; no successful dispatch claimed.');
  if(checked.data?.valid!==true){invalidated++;continue;}
  if(halted){unsent.push(d);continue;}
  try{const r=await webpush.sendNotification({endpoint:d.endpoint,keys:{p256dh:d.p256dh,auth:d.auth}},JSON.stringify({type:'edulabs-update'}),{TTL:300,timeout:10000});status=r.statusCode;}
  catch(e){status=Number(e.statusCode)||0;}
  // 401/403: the provider refuses OUR keys, not this one device. Nothing is written as a failure; this job and every unsent one is handed back.
  if(status===401||status===403){halted=status;unsent.push(d);continue;}
  // A provider 2xx means accepted, not proven delivery to the device.
  const ack=await client.rpc('notification_worker',{p_action:'finish',p_data:{id:d.id,lease:d.lease,status}});
  // Cancellation/expiry can revoke the lease even after the provider accepted
  // the generic update. Do not record it as a successfully acknowledged job.
  if(ack.error?.code==='PT409'){invalidated++;continue;}
  if(ack.error)throw Error('Delivery lease acknowledgement failed; preserve queue evidence.');
  if(status>=200&&status<300)sent++;else failed++;
 }};
 await Promise.all(Array.from({length:Math.min(sendParallel,data.length)},runner));
 let released=0,releaseFailed=false;
 if(halted&&unsent.length){
  const seconds=Math.min(Math.max(Math.round(Number(options.releaseSeconds)||900),60),3600);
  for(let i=0;i<unsent.length;i+=batchSize){
   const items=unsent.slice(i,i+batchSize).map(d=>({id:d.id,lease:d.lease}));
   const r=await client.rpc('notification_worker',{p_action:'release',p_data:{items,seconds}});
   if(r.error)releaseFailed=true;else released+=Number(r.data?.released)||0;
  }
 }
 return {providerAccepted:sent,notAccepted:failed,...(invalidated?{invalidated}:{}),...(halted?{halted,released,...(releaseFailed?{releaseFailed:true}:{})}:{}),...(data.length>=limit?{full:true}:{})};
}

// ---- the weekly retention and the daily Storage list (the database says when they are due; asking is cheap) ----
async function task(client,name,data={}){
 const {data:out,error}=await client.rpc('worker_task',{p_task:name,p_data:data});
 if(error)throw Error('Worker task '+name+' failed.');
 return out;
}
const storageBuckets={media:null,homework:'lms-homework',exams:'lms-exams'};
// apply mode only: remove the listed files in chunks of 100 through the Storage API. A failed chunk stays in Storage, so tomorrow's list has it again.
// R2 copies of files removed here (docs/ai/R2-STORAGE.md). null while R2_STORAGE_MODE is unset or off. Inline on purpose: this
// file is the whole worker image. A plain signed DELETE, then the database forgets the file.
function r2Remover(env,fetcher=(...a)=>fetch(...a),now=()=>new Date()){
 if(!['dual','r2'].includes(env.R2_STORAGE_MODE||''))return null;
 const {R2_ENDPOINT:endpoint,R2_BUCKET:store,R2_ACCESS_KEY_ID:id,R2_SECRET_ACCESS_KEY:secret}=env;
 if(!endpoint||!store||!id||!secret)throw Error('R2 storage needs R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY.');
 const crypto=require('node:crypto'),base=new URL(endpoint);
 const hash=v=>crypto.createHash('sha256').update(v).digest('hex'),mac=(k,v)=>crypto.createHmac('sha256',k).update(v).digest();
 const encode=s=>encodeURIComponent(s).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
 return async(client,bucket,paths)=>{
  for(const path of paths){
   const at=now().toISOString().replace(/[-:]|\.\d{3}/g,''),day=at.slice(0,8),empty=hash('');
   const uri=base.pathname.replace(/\/$/,'')+'/'+encode(store)+'/'+(bucket+'/'+path).split('/').map(encode).join('/');
   const signed='host;x-amz-content-sha256;x-amz-date';
   const canonical=['DELETE',uri,'','host:'+base.host,'x-amz-content-sha256:'+empty,'x-amz-date:'+at,'',signed,empty].join('\n');
   const scope=day+'/auto/s3/aws4_request',key=mac(mac(mac(mac('AWS4'+secret,day),'auto'),'s3'),'aws4_request');
   const signature=mac(key,['AWS4-HMAC-SHA256',at,scope,hash(canonical)].join('\n')).toString('hex');
   const res=await fetcher(base.origin+uri,{method:'DELETE',headers:{'x-amz-content-sha256':empty,'x-amz-date':at,authorization:'AWS4-HMAC-SHA256 Credential='+id+'/'+scope+', SignedHeaders='+signed+', Signature='+signature},signal:AbortSignal.timeout(callLimitMs)});
   if(!res.ok&&res.status!==404)throw Error('R2 delete failed.');
  }
  // Fails before the draft migration is applied; the files are gone from R2 either way.
  const forgot=await client.rpc('storage_forget_service',{p_bucket:bucket,p_names:paths});
  if(forgot.error&&env.R2_STORAGE_MODE==='r2')throw Error('R2 record not dropped.');
 };
}
async function removeListed(client,remove,r2=r2Remover(process.env)){
 let removed=0,failed=0;const groups=new Map();
 const add=(bucket,path)=>{if(typeof bucket!=='string'||typeof path!=='string')return;if(!groups.has(bucket))groups.set(bucket,[]);groups.get(bucket).push(path);};
 for(const m of remove?.media||[])add(m.bucket,m.path);
 for(const p of remove?.homework||[])add(storageBuckets.homework,p);
 for(const p of remove?.exams||[])add(storageBuckets.exams,p);
 for(const [bucket,paths] of groups)for(let i=0;i<paths.length;i+=100){
  const chunk=paths.slice(i,i+100);
  // With R2 on, a file may exist only there: Supabase then removes nothing and R2 removes it.
  try{const r=await client.storage.from(bucket).remove(chunk);if(r.error)failed+=chunk.length;else{if(r2)await r2(client,bucket,chunk);removed+=r2?chunk.length:Array.isArray(r.data)?r.data.length:chunk.length;}}
  catch{failed+=chunk.length;}
 }
 return {removed,failed};
}
async function storageTask(client,mode){
 const r=await task(client,'storage',{mode});
 if(!r||r.ran!==true)return {task:'storage',ran:false,reason:r&&r.reason};
 const out={task:'storage',ran:true,mode:r.mode,counts:r.counts,orphans:r.orphans};
 if(mode==='apply')Object.assign(out,await removeListed(client,r.remove));
 return out;
}

// ---- the status file for the host monitor: one name=value per line (a shell can read it without a JSON parser) ----
function statusLines(s,now=Date.now()){
 const n=v=>Number.isFinite(Number(v))?Number(v):0;const d=s.stats?.deliveries||{},f=s.stats?.fanout||{},orphans=s.storageResult?.orphans||{};
 const lines={updated_at:Math.floor(now/1000),mode:s.push?'push':'in-app',push_halted:s.haltedUntil>now?1:0,push_halt_status:s.haltStatus||0,push_halt_until:Math.floor((s.haltedUntil||0)/1000),
  consecutive_failures:s.failures||0,stats_at:s.statsAt?Math.floor(s.statsAt/1000):0,deliveries_pending:n(d.pending),deliveries_leased:n(d.leased),deliveries_failed:n(d.failed),
  deliveries_pending_old:n(d.pendingOlderThanHour),fanout_pending:n(f.pending),fanout_oldest_seconds:n(f.oldestPendingSeconds),
  retention:s.retention,retention_last_finished:s.stats?.retention?.lastFinishedAt||'never',retention_failures:s.retentionFailures||0,
  storage_mode:s.storageMode,storage_last_finished:s.stats?.storage?.lastFinishedAt||'never',storage_failures:s.storageFailures||0,
  storage_orphans:Object.values(orphans).reduce((a,b)=>a+n(b),0)};
 return Object.entries(lines).map(([k,v])=>k+'='+String(v).replace(/[\r\n]/g,' ')).join('\n')+'\n';
}
function writeStatus(fs,file,s,now){
 try{fs.writeFileSync(file+'.tmp',statusLines(s,now));fs.renameSync(file+'.tmp',file);}catch{/* the monitor then sees a stale status; the loop never stops for it */}
}

// One pass of the loop. `state` carries the clock of the slow jobs between passes. Returns {again:true} when there is more to do right now.
async function tick(state,deps){
 const {client,webpush,now=()=>Date.now(),log=line=>console.log(JSON.stringify(line))}=deps;const out={swept:true};let again=false;
 const pushing=Boolean(state.push&&webpush&&now()>=state.haltedUntil);
 // 1. the sweep: reminders, the fan-out drain, push release, closing finished sessions, expired leases (once a pass; claims after it skip it)
 const sw=await dispatch(client,null,true);
 if(sw.more){again=true;out.more=true;}
 // 2. push: claim 200 at a time and go on at once while the claim is full
 if(pushing){
  const r=await dispatch(client,webpush,false,{limit:batchSize,again:true,releaseSeconds:Math.round((state.haltMs||900000)/1000)});
  Object.assign(out,{providerAccepted:r.providerAccepted,notAccepted:r.notAccepted},r.invalidated?{invalidated:r.invalidated}:{});
  if(r.full)again=true;
  if(r.halted){again=false;state.haltStatus=r.halted;state.haltedUntil=now()+(state.haltMs||900000);out.halted=r.halted;out.released=r.released;
   if(r.releaseFailed)out.releaseFailed=true;
   log({event:'push-halted',status:r.halted,released:r.released||0,until:new Date(state.haltedUntil).toISOString(),note:'the push provider refused the keys; push is paused and a person must check the VAPID keys and subject'});}
  else if(state.haltStatus){log({event:'push-resumed'});state.haltStatus=0;}
 }else if(state.push&&state.haltedUntil>now())out.pushPaused=true;
 state.failures=0;
 // 3. the slow jobs, each at most once an hour in the loop (the database decides whether a pass is due)
 if(state.retention==='on'&&now()>=state.nextRetention){
  try{const r=await task(client,'retention');
   if(r&&r.ran===true){log({task:'retention',finished:r.finished,deleted:r.deleted,passTotal:r.passTotal,...(r.due&&{due:r.due})});state.nextRetention=r.finished?now()+3600000:now()+1000;if(!r.finished)again=true;}
   else state.nextRetention=now()+3600000;
   state.retentionFailures=0;
  }catch(e){state.retentionFailures=(state.retentionFailures||0)+1;state.nextRetention=now()+3600000;log({task:'retention',error:e.message});}
 }
 if(state.storageMode!=='off'&&now()>=state.nextStorage){
  try{const r=await storageTask(client,state.storageMode);
   if(r.ran){state.storageResult=r;log(r);}
   state.nextStorage=now()+3600000;state.storageFailures=r.failed?(state.storageFailures||0)+1:0;
  }catch(e){state.storageFailures=(state.storageFailures||0)+1;state.nextStorage=now()+3600000;log({task:'storage',error:e.message});}
 }
 // 4. the counts for the monitor, every 5 minutes
 if(now()>=state.nextStats){
  try{state.stats=await task(client,'stats');state.statsAt=now();}catch(e){log({task:'stats',error:e.message});}
  state.nextStats=now()+300000;
 }
 return {out,again};
}

function freshState(env,now=Date.now()){
 const mode=String(env.WORKER_STORAGE_MODE||'report').toLowerCase();
 const haltMinutes=Number(env.WORKER_PUSH_HALT_MINUTES);
 return {push:false,haltedUntil:0,haltStatus:0,haltMs:(Number.isFinite(haltMinutes)&&haltMinutes>=1&&haltMinutes<=60?haltMinutes:15)*60000,failures:0,
  retention:String(env.WORKER_RETENTION||'on').toLowerCase()==='off'?'off':'on',storageMode:['off','report','apply'].includes(mode)?mode:'report',
  nextRetention:now+60000,nextStorage:now+90000,nextStats:now,retentionFailures:0,storageFailures:0,stats:null,statsAt:0};
}

async function main(){
 const url=new URL(process.env.SUPABASE_URL||'');
 const project=process.env.NOTIFICATION_WORKER_PROJECT_ID;
 if(!project||url.protocol!=='https:'||url.hostname!==project+'.supabase.co'||url.username||url.password)throw Error('Set the explicit worker project ID and matching HTTPS Supabase URL.');
 const key=process.env.SUPABASE_SERVICE_ROLE_KEY;if(!key||key.length<30)throw Error('Server-only Supabase worker credential is missing.');
 const inAppOnly=process.argv.includes('--in-app-only');let webpush;
 if(!inAppOnly){webpush=require('web-push');const {PUSH_VAPID_SUBJECT:subject,PUSH_VAPID_PUBLIC_KEY:publicKey,PUSH_VAPID_PRIVATE_KEY:privateKey}=process.env;
  if(!subject||!publicKey||!privateKey)throw Error('VAPID configuration is missing; no push delivery will be claimed.');
  webpush.setVapidDetails(subject,publicKey,privateKey);
 }
 const client=createClient(url.href,key,{auth:{persistSession:false,autoRefreshToken:false},global:{fetch:boundedFetch()}});let stopping=false;
 process.once('SIGINT',()=>{stopping=true;});process.once('SIGTERM',()=>{stopping=true;});
 const fs=require('node:fs'),statusFile=process.env.WORKER_STATUS_FILE||'/tmp/worker-status.txt',once=process.argv.includes('--once');
 const state=freshState(process.env);state.push=!inAppOnly;let burst=0;
 do{
  let again=false;
  try{const r=await tick(state,{client,webpush});console.log(JSON.stringify(r.out));again=r.again;}
  catch(e){state.failures++;console.log(JSON.stringify({error:e.message,consecutiveFailures:state.failures}));if(once)throw e;}
  writeStatus(fs,statusFile,state,Date.now());
  if(once)break;
  // More to do right now: go on at once (at most 100 passes in a row, then one normal wait, so a very large job never starves the other work).
  if(again&&++burst<100)continue;
  burst=0;
  for(let i=0;i<30&&!stopping;i++)await sleep(sleepMs/30);
 }while(!stopping);
}
module.exports={dispatch,boundedFetch,callLimitMs,tick,task,storageTask,removeListed,r2Remover,statusLines,freshState,batchSize,sendParallel};
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1;});
