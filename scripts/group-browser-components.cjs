// Explicit component/transport fixtures. This does NOT establish Firebase or RLS E2E.
// Optional tooling: LMS_BROWSER_RUNTIME contains playwright and esbuild; application
// dependencies remain unchanged. Build Firebase first for the real application CSS.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const root=process.cwd(),out=path.resolve('.local/m3-browser'),tools=process.env.LMS_BROWSER_RUNTIME;
if(!tools)throw Error('Set LMS_BROWSER_RUNTIME to the optional Playwright/esbuild runtime');
const {chromium}=require(path.join(tools,'playwright')),esbuild=require(path.join(tools,'esbuild'));
fs.mkdirSync(out,{recursive:true});
const gid='e3000000-0000-0000-0000-000000000010',oid='60000000-0000-0000-0000-000000000001',uid='10000000-0000-0000-0000-000000000005',sid='e3000000-0000-0000-0000-000000000020';
let group={id:gid,offering_id:oid,offering_name:'Physics weekly offering',name:'Saturday Physics',description:'Fictional local component fixture',mode:'online',location:'Room 4',join_url:'https://meet.jit.si/component-fixture',instructions:'Bring your notes',capacity:20,status:'active',version:1,stream_label:'Live discussion',stream_icon:'radio'},mark='not_marked',sessionVersion=0,attendanceState='draft',failNext=false,failSummary=false;
const now=Date.now(),future={id:'e3000000-0000-0000-0000-000000000021',group_id:gid,title:'Next Physics session',starts_at:new Date(now+86400000).toISOString(),ends_at:new Date(now+90000000).toISOString(),mode:'online',location:'',join_url:group.join_url,instructions:'Bring your notes',cancelled:false,version:0,attendance_state:'draft',state:'upcoming'},past={...future,id:sid,title:'Past Physics session',starts_at:new Date(now-172800000).toISOString(),ends_at:new Date(now-165600000).toISOString(),state:'completed'};
const entry=`import React from 'react';import{createRoot}from'react-dom/client';import{GroupWorkspace}from'./frontend/features/groups/group-workspace';import StudentHome from'./frontend/features/dashboard/student-home';
const role=new URLSearchParams(location.search).get('role')||'student',empty=new URLSearchParams(location.search).has('empty'),view=new URLSearchParams(location.search).get('view');
const group=${JSON.stringify(group)};group.staff=role!=='student';group.instructor=role==='teacher';
createRoot(document.getElementById('root')).render(<main className="mx-auto max-w-6xl p-4">{view==='dashboard'?<StudentHome phase1 lessons={[]} groupName={group.name}/>:<GroupWorkspace initial={{rows:empty?[]:[group],page:0}} initialOfferings={{rows:role==='teacher'?[{id:group.offering_id,name:group.offering_name}]:[],page:0}}/>}</main>);`;
const stubs={
 'next/link':`import React from'react';export default function Link(p){return <a {...p}/>}`,
 'next/image':`import React from'react';export default function Image({fill,priority,unoptimized,...p}){return <img {...p}/>}`,
 '@/frontend/components/providers/v2-identity':`export const useUser=()=>({user:{firstName:'Component learner',fullName:'Component learner'}});`,
 'next/navigation':`export const useRouter=()=>({refresh(){}});export const usePathname=()=>'/group';`,
};
(async()=>{
 await esbuild.build({stdin:{contents:entry,resolveDir:root,loader:'tsx'},bundle:true,outfile:path.join(out,'app.js'),platform:'browser',format:'iife',jsx:'automatic',define:{'process.env.NODE_ENV':'"development"'},plugins:[{name:'component-only',setup(build){build.onResolve({filter:/.*/},args=>{if(args.path in stubs)return{path:args.path,namespace:'fixture'};if(args.path.startsWith('@/')){const base=path.join(root,args.path.slice(2));return{path:fs.existsSync(base+'.tsx')?base+'.tsx':base+'.ts'};}});build.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:stubs[args.path],loader:'tsx',resolveDir:root}));}}]});
 const cssDir=path.join(path.resolve(process.env.LMS_COMPONENT_FONT_BUILD||'.next'),'static/css'),css=fs.readdirSync(cssDir).filter(n=>n.endsWith('.css')).map(n=>fs.readFileSync(path.join(cssDir,n),'utf8')).join('\n')+'\n'+require('./harness-css.cjs')(),events=[];
 const server=http.createServer((req,res)=>{
  if(req.url.startsWith('/_next/static/media/')){const file=path.join(cssDir,'../media',path.basename(req.url));if(fs.existsSync(file)){res.setHeader('Content-Type','font/woff2');return res.end(fs.readFileSync(file));}res.statusCode=404;return res.end();}
  if(req.url==='/app.js'){res.setHeader('Content-Type','application/javascript');return res.end(fs.readFileSync(path.join(out,'app.js')));}
  if(req.url==='/style.css'){res.setHeader('Content-Type','text/css');return res.end(css);}
  if(req.method==='POST'&&req.url==='/api/study-groups'){
   let body='';req.on('data',b=>body+=b);return req.on('end',()=>{
    const v=JSON.parse(body),role=new URL(req.headers.referer).searchParams.get('role')||'student',staff=role!=='student',instructor=role==='teacher',section=v.data?.section;events.push(v);res.setHeader('Content-Type','application/json');
    if(section==='summary'&&failSummary){res.statusCode=503;return res.end(JSON.stringify({error:'Summary temporarily unavailable'}));}
    if(failNext){failNext=false;res.statusCode=409;return res.end(JSON.stringify({error:'Stale group. Reload before saving.'}));}
    const scope={...group,staff,instructor};let result={};
    if(v.action==='view'){
     if(section==='summary')result={own:{attended:2,absent:0},staff:{attended:12,absent:3},pendingHomework:1};
     else if(section==='detail')result={group:scope,schedules:[{weekday:6,time:'16:00',durationMinutes:120}],serverNow:new Date().toISOString()};
     else if(section==='sessions'&&v.groupId)result={rows:[future,past],nextSession:future,page:0,serverNow:new Date().toISOString()};
     else if(section==='upcoming')result={rows:[{...future,group_name:group.name}],page:0,serverNow:new Date().toISOString()};
     else if(section===sid)result={rows:[{user_id:uid,display_name:'Fictional learner',status:mark}],page:0,session:{...past,version:sessionVersion,attendance_state:attendanceState},counts:{attended:mark==='attended'?1:0,absent:mark==='absent'?1:0,not_marked:mark==='not_marked'?1:0}};
     else if(section==='history')result={rows:[{user_id:uid,display_name:'Fictional learner',status:'attended',session_id:sid,title:past.title,starts_at:past.starts_at}],page:0};
     else if(section==='members')result={rows:[{user_id:uid,display_name:'Fictional learner',eligible:true}],page:0};
     else result={rows:[scope],page:0};
    }else if(v.action==='edit'){
     assert.ok(instructor);assert.equal(v.version,group.version);const d=v.data;group={...group,mode:d.mode??group.mode,location:d.location??group.location,join_url:d.joinUrl??group.join_url,stream_label:d.streamLabel??group.stream_label,stream_icon:d.streamIcon??group.stream_icon,version:group.version+1};if(d.applyMeetingDefaults){future.mode=group.mode;future.location=group.location;future.join_url=group.join_url;}result=scope;
    }else if(v.action==='attendance'){assert.ok(staff);mark=v.data.marks[0].status;sessionVersion++;result={};}
    else if(v.action==='finalize'){assert.ok(instructor);attendanceState='finalized';sessionVersion++;}
    return res.end(JSON.stringify(result));
   });
  }
  res.setHeader('Content-Type','text/html');res.end('<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/style.css"></head><body class="'+[...css.matchAll(/\.(__variable_\w+)\{--font-(?:body|display)/g)].map(m=>m[1]).join(' ')+' font-sans"><div id="root"></div><script src="/app.js"></script></body></html>');
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port,browser=await chromium.launch({headless:true}),results=[],errors=[];
 try{
  const page=await browser.newPage();page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
  for(const width of[1440,390]){await page.setViewportSize({width,height:1000});await page.goto(base+'/?role=student');await page.getByText('1 homework assignment awaiting your submission.',{exact:true}).waitFor();await page.getByRole('link',{name:'Join class',exact:true}).waitFor();await page.evaluate(()=>document.fonts.ready);assert.match(await page.evaluate(()=>getComputedStyle(document.body).fontFamily),/Figtree/);assert.equal(await page.getByRole('button',{name:'Create group',exact:true}).count(),0);assert.equal(await page.getByText('Class card & meeting link',{exact:true}).count(),0);assert.equal(await page.locator('select[aria-label^="Attendance for"]').count(),0);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.screenshot({path:path.join(out,'student-'+width+'.png'),fullPage:true,animations:'disabled'});results.push('Student Next Class/countdown, joining link, own homework/history, no staff controls or overflow at '+width);}
  group={...group,mode:'center',location:'Physics center, Room 7'};future.mode='center';future.location=group.location;
  await page.goto(base+'/?role=student');await page.getByText('Physics center, Room 7',{exact:true}).first().waitFor();assert.equal(await page.getByRole('link',{name:'Join class',exact:true}).count(),0);await page.screenshot({path:path.join(out,'student-center-390.png'),fullPage:true,animations:'disabled'});results.push('Student center mode displays location and does not expose online join action');
  failSummary=true;await page.reload();await page.getByRole('alert').filter({hasText:'Summary temporarily unavailable'}).waitFor();failSummary=false;await page.getByRole('button',{name:'Retry summary',exact:true}).click();await page.getByText('1 homework assignment awaiting your submission.',{exact:true}).waitFor();results.push('Failed summary remains an explicit error; retry restores authorized scope fixture');
  for(const role of['student']){await page.goto(base+'/?role='+role+'&view=dashboard');await page.getByText('Sessions Attended',{exact:true}).waitFor();await page.getByText('Sessions Absent',{exact:true}).waitFor();await page.screenshot({path:path.join(out,role+'-dashboard.png'),fullPage:true,animations:'disabled'});}results.push('Student dashboard shows scoped attendance summaries');
  await page.goto(base+'/?role=student&empty=1');await page.getByText('No Group yet. Your teacher will add you to one.',{exact:true}).waitFor();assert.deepEqual(errors,[]);results.push('Empty membership state; no browser JavaScript exceptions; nonlocal requests blocked');
 }finally{await browser.close();await new Promise(r=>server.close(r));fs.writeFileSync(path.join(out,'results.json'),JSON.stringify({coverage:'Chromium component fixtures, NOT authenticated Firebase/Supabase E2E',results,errors},null,2));}
 console.log(results);
})().catch(e=>{console.error(e.stack);process.exitCode=1;});
