const fs=require('fs'),{spawn}=require('child_process');
if(process.env.NOTIFICATION_WORKER_ENABLED!=='true')throw Error('Worker disabled; explicitly authorize project, credential and scheduling first');
process.env.SUPABASE_SERVICE_ROLE_KEY=fs.readFileSync(process.env.SUPABASE_SERVICE_ROLE_KEY_FILE||'','utf8').trim();
if(process.env.PUSH_VAPID_PRIVATE_KEY_FILE)process.env.PUSH_VAPID_PRIVATE_KEY=fs.readFileSync(process.env.PUSH_VAPID_PRIVATE_KEY_FILE,'utf8').trim();
const args=['--require','./infra/buffer-compat.cjs','scripts/notification-dispatch.cjs'];
if(process.env.NOTIFICATION_WORKER_PUSH!=='true')args.push('--in-app-only');
const child=spawn(process.execPath,args,{stdio:['ignore','pipe','pipe'],env:process.env});
const heartbeatFile='/tmp/worker-heartbeat';let lastBeat=Date.now();
child.stdout.on('data',data=>{process.stdout.write(data);for(const line of data.toString().split('\n')){try{const result=JSON.parse(line);if(result.swept===true||typeof result.providerAccepted==='number'){lastBeat=Date.now();fs.writeFileSync(heartbeatFile,String(lastBeat));}}catch{}}});
child.stderr.on('data',data=>process.stderr.write(data));
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>child.kill(signal));
let stuck=false;
child.on('exit',code=>{process.exitCode=stuck?1:(code??1);});child.on('error',()=>{process.exitCode=1;});
// The worker watches itself (A7-05): a loop that has not finished a pass for five minutes is stuck (a call that never answers, a lock, a lost connection). The container
// then ends with a failure code and its restart policy (restart: unless-stopped) starts it again; the host monitor restarts it too when Docker marks it unhealthy.
const stuckMs=Number(process.env.WORKER_STUCK_SECONDS)>=60?Number(process.env.WORKER_STUCK_SECONDS)*1000:300000;
const watchdog=setInterval(()=>{
 if(Date.now()-lastBeat<stuckMs)return;
 console.error(JSON.stringify({event:'worker-stuck',seconds:Math.round((Date.now()-lastBeat)/1000),action:'restart'}));
 stuck=true;process.exitCode=1;child.kill('SIGTERM');
 setTimeout(()=>{try{child.kill('SIGKILL');}catch{}process.exit(1);},20000).unref();
},30000);
child.on('exit',()=>clearInterval(watchdog));
