// Delivery 1 (Exams foundation) tests. The legacy listing repository, listing contract and read-only legacy views were deleted with the legacy exam system (Track 10); the page and route-list tests stay. Run: node --test scripts/exams-foundation.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function load(file, requires = {}) {
  const mod = { exports: {} };
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  vm.runInNewContext(out, { module: mod, exports: mod.exports, require:n=>{if(n==='@/frontend/components/language-provider')return require('./localization-test-loader.cjs').language(); if (n in requires) return requires[n]; throw new Error('unexpected import ' + n); } });
  return mod.exports;
}

test('Firebase middleware allowlist exposes only /exams and /exams/<uuid>', () => {
  const { isPhaseOneRoute } = load('shared/website-routes.ts');
  const id = '20000000-0000-0000-0000-000000000001';
  assert.equal(isPhaseOneRoute('/exams'), true);
  assert.equal(isPhaseOneRoute(`/exams/${id}`), true);
  for (const p of ['/exams/x', '/exams/' + '-'.repeat(36), `/exams/${id}/extra`, '/exams/', '/api/exams', '/courses/id/chapters/lesson']) {
    assert.equal(isPhaseOneRoute(p), false, p);
  }
  assert.equal(isPhaseOneRoute('/home'), true); // pre-existing behaviour intact
});

test('missing identity redirects, staff go to the teacher screens, load failures render a safe error (not an empty list), a student gets the exam screen', async () => {
  const React=require('react'),{renderToStaticMarkup}=require('react-dom/server');
  const page=(service,student={})=>load('app/(dashboard)/_components/website-exams.tsx',{
    'react/jsx-runtime':require('react/jsx-runtime'),'next/navigation':{redirect:p=>{throw Error('redirect '+p)},notFound:()=>{throw Error('not found')}},
    '@/frontend/features/student-exams/exam-list':{StudentExamsList:({load})=>React.createElement('p',null,load.state==='error'?'Safe error':'Listing '+load.data.rows.length)},
    '@/frontend/features/student-exams/exam-screen':{StudentExamScreen:({examId})=>React.createElement('p',null,'Screen '+examId)},
    '@/server/services/exams':service,'@/server/services/exams-student':student});
  const id='00000000-0000-4000-8000-000000000001', student={isStaff:false};
  await assert.rejects(page({loadExamAccess:async()=>null}).WebsiteExams(),/redirect \/sign-in/);
  await assert.rejects(page({loadExamAccess:async()=>({isStaff:true})}).WebsiteExams(),/redirect \/teacher\/exams/);
  await assert.rejects(page({loadExamAccess:async()=>null}).WebsiteExam({examId:id}),/redirect \/sign-in/);
  await assert.rejects(page({loadExamAccess:async()=>({isStaff:true})}).WebsiteExam({examId:id}),/redirect \/teacher\/exams/);
  await assert.rejects(page({loadExamAccess:async()=>student}).WebsiteExam({examId:'x'}),/not found/);
  assert.match(renderToStaticMarkup(await page({loadExamAccess:async()=>student}).WebsiteExam({examId:id})),/Screen 0000/);
  assert.match(renderToStaticMarkup(await page({loadExamAccess:async()=>student},{readStudentExams:async()=>({status:200,body:{rows:[{}]}})}).WebsiteExams()),/Listing 1/);
  for (const readStudentExams of [async()=>{throw Error('private error')},async()=>({status:503,body:{kind:'failed'}}),async()=>({status:403,body:{kind:'denied'}})]) {
    const html=renderToStaticMarkup(await page({loadExamAccess:async()=>student},{readStudentExams}).WebsiteExams());
    assert.match(html,/Safe error/);assert.doesNotMatch(html,/private error|Listing/);
  }
  // The staff check itself failing never falls back to the student view: the list shows the safe error without reading any student exam, the exam page throws.
  let studentReads=0;
  const failing=page({loadExamAccess:async()=>{throw Error('lookup failed')}},{readStudentExams:async()=>{studentReads++;return {status:200,body:{rows:[{}]}};}});
  const failedHtml=renderToStaticMarkup(await failing.WebsiteExams());
  assert.match(failedHtml,/Safe error/);assert.equal(studentReads,0,'a failed staff check does not read the student list');
  await assert.rejects(failing.WebsiteExam({examId:id}),/Unable to check access/);
});
