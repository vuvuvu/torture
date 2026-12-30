// Offline CLI controls. Synthetic review fixtures only; no provider calls and
// no historical packet is regenerated. The stub is not evidence of native resume.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runGit } from "../src/prepare-subject.ts";
import { createClaudeRuntime } from "../src/adapters/reviewer/claude.ts";
import { ASSESSMENT_PREMISE_PROMPT, ASSESSMENT_SCOPE_PROMPT, JUDGMENT_HANDOFF_PROMPT, JUDGMENT_RESULT_PROMPT, runCycle } from "../src/run.ts";
import { createGitSnapshotReader } from "../src/adapters/git-snapshot-reader.ts";
import { verifyReceipt } from "../src/verify.ts";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const work = mkdtempSync(path.join(tmpdir(), "torture-staged-tests-"));
const source = path.join(work, "source"), bin = path.join(work, "bin"), out = path.join(work, "out"), log = path.join(work, "calls");
for (const dir of [source, bin, out]) mkdirSync(dir);
const git = (...args: string[]) => runGit(source, args).toString().trim();
git("init", "-q");
const commit = () => { git("add", "-A"); git("-c", "user.name=Test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", "commit", "-qm", "fixture"); return git("rev-parse", "HEAD"); };
writeFileSync(path.join(source, "a"), "base\n"); const base = commit();
writeFileSync(path.join(source, "a"), "candidate\n"); const candidate = commit();
const input = { mission: "Change a to candidate", acceptanceCriteria: ["a holds candidate"], intentSource: "harness", workerClaims: ["a changed"], checks: [{ command: "true" }] };
const intent = path.join(work, "intent.json"), semantic = path.join(work, "input.json");
writeFileSync(intent, JSON.stringify({ ...input, intentVersion: "2", repo: source, base, candidate }));
writeFileSync(semantic, JSON.stringify(input));
const fake = `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path');
const args = process.argv.slice(2), mode = process.env.STAGED_CASE || 'ok';
const directories = root => [root,...fs.readdirSync(root,{withFileTypes:true}).filter(e=>e.isDirectory()).flatMap(e=>directories(path.join(root,e.name)))];
if(args[0] === '--version') { console.log('2.1.358 (offline stub)'); process.exit(0); }
if(args[0] === 'auth') { console.log('{"loggedIn":true}'); process.exit(0); }
if(args[0] === '--help') { console.log('--resume <id> --session-id <id> --restricted --json-schema <schema> --max-budget-usd <amount> --model <model> --effort <level> (low, medium, high, xhigh, max)'); process.exit(0); }
if(args[0] === 'purge' && args[1] === '--help') { console.log('--yes'); process.exit(0); }
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({args,cwd:process.cwd()})+'\\n');
if(args[0] === 'purge') { process.exit(mode.endsWith('cleanup-failure') ? 1 : 0); }
const staged = args.includes('--session-id') || args.includes('--resume');
const second = args.includes('--resume'), phase = second ? 'judgment' : 'assessment';
const id = args[args.indexOf(second ? '--resume' : '--session-id')+1];
const packet = JSON.parse(fs.readFileSync('packet.json','utf8'));
const schema = JSON.parse(args[args.indexOf('--json-schema')+1]);
if(schema.type !== 'object' || schema.anyOf || schema.$schema) throw Error('unsupported schema root');
const required = JSON.parse(fs.readFileSync('required-verdicts.json','utf8'));
const judgment = { packageType:'torture-judgment', version:'1.0',packetSha256:packet.packetSha256,status:'APPROVED',findings:[],evidenceChecked:packet.checkEvidence.map(e=>({label:e.command,result:'PASS',notes:'exit 0'})),unsupportedOrAmbiguousClaims:[],obligationVerdicts:required.map(({obligation,index})=>({obligation,index,result:'PASS',evidence:'diff'})),criticRouting:{returnTo:'Landing',reason:'offline fixture'} };
let value = judgment;
if(staged && !second) {
 value = {phase:'assessment',version:'1',sessionId:id,packetSha256:packet.packetSha256,obligations:required.map(({obligation,index})=>({obligation,index,scopeQualification:'Declared candidate content only',supportingEvidence:[{citation:'diff',observation:'a changed to candidate',applicability:'Exact candidate'}],adverseEvidence:[],missingProof:[],inference:{summary:'Evidence covers this content change',evidence:['diff']},selfCheck:{action:'affirm',summary:'Checked the declared scope against diff'}}))};
 if(mode.startsWith('missing-obligation')) value.obligations.pop();
 if(mode==='bad-obligation') value.obligations[0].index=900;
 if(mode==='duplicate-obligation') value.obligations[1]=value.obligations[0];
 if(mode==='missing-self-check') delete value.obligations[0].selfCheck;
 for(const [modeName,field] of [['missing-scope','scopeQualification'],['missing-support','supportingEvidence'],['missing-adverse','adverseEvidence'],['missing-proof','missingProof'],['missing-inference','inference']]) if(mode===modeName) delete value.obligations[0][field];
 if(mode==='open-premise') value.obligations[0].missingProof=['Premise not shown to hold for every input'];
 if(mode==='contradiction-shown' || mode==='contradiction-suggested') { value.obligations[0].adverseEvidence=[{citation:'diff',observation:'Evidence against it',applicability:'Within the wording'}]; value.obligations[0].missingProof=['Something not shown']; }
 if(mode==='missing-applicability') delete value.obligations[0].supportingEvidence[0].applicability;
 if(mode==='empty-inference-links') value.obligations[0].inference.evidence=[];
 if(mode==='missing-phase') delete value.phase;
 if(mode==='assessment-verdict') value.status='APPROVED';
 if(mode==='assessment-substitution') value.packetSha256='0'.repeat(64);
 if(mode==='scratch-mutation') fs.appendFileSync('packet/index.json',' ');
 if(mode==='source-mutation') fs.appendFileSync(${JSON.stringify(path.join(source,'a'))},'mutated');
 const dirs = directories(${JSON.stringify(out)});
 if(mode==='persistence-failure') { const run=dirs.find(d=>fs.existsSync(path.join(d,'packet.json')));fs.writeFileSync(path.join(run,'assessment.json'),'existing accepted bytes'); }
 if(mode==='capture-failure') { const capture=dirs.find(d=>fs.existsSync(path.join(d,'capture.json'))); fs.mkdirSync(path.join(capture,'assessment')); }
}
if(staged && second) {
 const previous = JSON.parse(fs.readFileSync('assessment.json','utf8'));
 if(previous.sessionId !== id) throw Error('resume session differs');
 const hash = require('node:crypto').createHash('sha256').update(fs.readFileSync('assessment.json')).digest('hex');
 const dirs=directories(${JSON.stringify(out)});
 const run=dirs.find(d=>fs.existsSync(path.join(d,'assessment-seal.json')));
 if(!run || fs.readFileSync(path.join(run,'assessment.json'),'utf8')!==fs.readFileSync('assessment.json','utf8')) throw Error('assessment not persisted before judgment');
 const seal=JSON.parse(fs.readFileSync(path.join(run,'assessment-seal.json'),'utf8'));
 if(seal.assessmentSha256!==hash) throw Error('seal differs');
 value={phase:'judgment',sessionId:id,packetSha256:packet.packetSha256,assessmentSha256:hash,assessmentConsistent:true,diagnostic:'',judgment};
 if(mode==='missing-final-phase') delete value.phase;
 if(mode==='final-substitution') value.assessmentSha256='0'.repeat(64);
 if(mode==='inconsistent') {value.assessmentConsistent=false;value.diagnostic='material counterexample was missed';}
 if(mode==='assessment-mutation') fs.appendFileSync('assessment.json',' ');
 if(mode==='final-source-mutation') fs.appendFileSync(${JSON.stringify(path.join(source,'a'))},'mutated');
 if(mode==='contradiction-shown' || mode==='contradiction-suggested') {
  const shown=mode==='contradiction-shown', first=value.judgment.obligationVerdicts[0], action=shown?'Correct it':'Show the missing code';
  first.result=shown?'FAIL':'UNSUPPORTED'; value.judgment.status='LOOP'; value.judgment.criticRouting={returnTo:'Worker',reason:'offline fixture'};
  value.judgment.findings=[{severity:'major',faultDomain:shown?'UNCLASSIFIED':'EVIDENCE_GAP',confidence:'HIGH',issue:first.obligation+':'+first.index+' offline fixture',evidence:'diff',requiredAction:action,requiredEvidence:'diff',suggestedResolution:action}];
  if(!shown) value.judgment.unsupportedOrAmbiguousClaims=[{claim:first.obligation+':'+first.index,status:'UNSUPPORTED',requiredResolution:action}];
 }
 if(mode==='invalid-final') value.judgment.obligationVerdicts=[];
}
if(mode==='malformed') { console.log('{bad');process.exit(0); }
if(mode==='timeout' || (mode==='judgment-timeout' && second)) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,5000); }
if(mode==='unknown-return') { console.log('unknown dispatch result');process.exit(9); }
console.log(JSON.stringify({type:'result',is_error:false,session_id:mode==='session-substitution'?'other':id,result:JSON.stringify(value),structured_output:value,total_cost_usd:mode==='unknown-cost'?undefined:mode==='budget-exhausted'?10:mode==='final-overspend'&&second?1.2:second?0.2:0.1,usage:{input_tokens:3,output_tokens:2},modelUsage:{'fixture-model':{}}}));
`;
for (const name of ["claude", "codex"]) { writeFileSync(path.join(bin, name), fake); chmodSync(path.join(bin, name), 0o755); }
const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}` };
for (const k of ["CLAUDE_CODE_EFFORT_LEVEL", "CLAUDE_CODE_SKIP_PROMPT_HISTORY", "CLAUDE_CODE_DISABLE_NESTED_SESSION_ID", "CLAUDE_CODE_RESUME_INTERRUPTED_TURN", "CLAUDE_CODE_PROJECT_DIR_NAME", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_REMOTE_SESSION_ID", "CLAUDE_CODE_BRIDGE_SESSION_ID", "CLAUDECODE"]) { delete env[k]; delete process.env[k]; }
const flags = ["--staged-judgment", "--reviewer-model", "fixture-model", "--reviewer-effort", "high", "--reviewer-timeout-ms", "20000", "--reviewer-max-budget-usd", "1"];
const call = (args: string[], mode="ok", extra: Record<string,string>={}) => {
 const result=spawnSync(process.execPath,[path.join(root,"src/cli.ts"),...args],{env:{...env,STAGED_CASE:mode,...extra},encoding:"utf8"});
 let value:any;try{value=JSON.parse(result.stdout);}catch{throw Error(`CLI did not return JSON: ${result.stderr} ${result.stdout}`);}return {code:result.status,value};
};
const calls = () => existsSync(log) ? readFileSync(log,"utf8").trim().split("\n").filter(Boolean).map(l=>JSON.parse(l)) : [];
const dispatches = () => calls().filter(c=>c.args.includes("--print"));
const reset=()=>{rmSync(log,{force:true});rmSync(out,{recursive:true,force:true});mkdirSync(out);git("restore","a");};
const run=(mode="ok", options=flags)=>call(["run","--intent",intent,"--out",out,"--reviewer","claude",...options],mode);
let count=0;
const test=(name:string,body:()=>void)=>{reset();body();console.log(`ok ${++count} - ${name}`);};
try {
 test("default remains one call, receipt 1.6, no phase provenance",()=>{const r=run("ok",[]);assert.equal(r.code,0,JSON.stringify(r.value));assert.equal(dispatches().length,1);assert.equal(r.value.receipt.version,"1.6");assert.equal(r.value.receipt.reviewerBoundary.phases,undefined);});
 test("each phase carries its own handoff instruction and the default prompt carries neither",()=>{
  run("ok",[]);const single=dispatches()[0].args.at(-1);reset();run();const [first,second]=dispatches().map(c=>c.args.at(-1));
  assert.deepEqual([single,first,second].map(p=>[p.includes(ASSESSMENT_SCOPE_PROMPT),p.includes(ASSESSMENT_PREMISE_PROMPT),p.includes(JUDGMENT_HANDOFF_PROMPT),p.includes(JUDGMENT_RESULT_PROMPT)]),[[false,false,false,false],[true,true,false,false],[false,false,true,true]]);
  assert(second.indexOf(JUDGMENT_HANDOFF_PROMPT)<second.indexOf("- `PASS`:"),"the full judgment contract still follows");
 });
 test("an open premise is kept verbatim and the kernel does not choose the label for it",()=>{
  const r=run("open-premise");assert.equal(r.code,0,JSON.stringify(r.value));const saved=JSON.parse(readFileSync(path.join(path.dirname(r.value.receiptPath),"assessment.json"),"utf8"));
  assert.deepEqual(saved.obligations[0].missingProof,["Premise not shown to hold for every input"]);assert.deepEqual(r.value.receipt.reviewerBoundary.phases.assessment.obligations[0].missingProof,saved.obligations[0].missingProof);assert.equal(r.value.receipt.judgment.obligationVerdicts[0].result,"PASS");
 });
 test("the same adverse evidence and missing proof admit FAIL or UNSUPPORTED exactly as the critic returns it",()=>{
  const seen=["contradiction-shown","contradiction-suggested"].map(mode=>{reset();const r=run(mode);const receipt=r.value.receipt;assert.equal(r.value.route,"LOOP",JSON.stringify(r.value));assert.deepEqual(verifyReceipt({receipt,packet:JSON.parse(readFileSync(r.value.packetPath,"utf8"))}),{verified:true,violations:[]});return receipt;});
  const [shown,suggested]=seen.map(r=>r.reviewerBoundary.phases.assessment.obligations[0]);assert.deepEqual([shown.adverseEvidence,shown.missingProof],[suggested.adverseEvidence,suggested.missingProof]);
  assert.deepEqual(seen.map(r=>[r.judgment.obligationVerdicts[0].result,r.judgment.findings[0].faultDomain]),[["FAIL","UNCLASSIFIED"],["UNSUPPORTED","EVIDENCE_GAP"]]);
 });
 test("two processes, persisted assessment before explicit same-session continuation, final receipt verifies",()=>{
  const r=run();assert.equal(r.code,0,JSON.stringify(r.value));const d=dispatches();assert.equal(d.length,2);assert(d[0].args.includes("--session-id"));assert(d[1].args.includes("--resume"));assert.equal(d[0].cwd,d[1].cwd);assert(!existsSync(d[0].cwd));
  assert.equal(r.value.receipt.version,"1.7");const verified=call(["verify","--receipt",r.value.receiptPath,"--packet",r.value.packetPath]);assert.equal(verified.code,0,JSON.stringify(verified.value));assert.equal(verified.value.verified,true);const packet=JSON.parse(readFileSync(r.value.packetPath,"utf8"));assert.deepEqual(verifyReceipt({receipt:r.value.receipt,packet}),{verified:true,violations:[]});
  assert.equal(r.value.evidenceCapture.entries.filter((e:any)=>["assessment","judgment"].includes(e.record)).length,2);
  assert.equal(calls().filter(c=>c.args[0]==="purge").length,1);
  const phases=r.value.receipt.reviewerBoundary.phases;assert.equal(phases.records[1].maxBudgetUsd,0.9);assert(phases.records[1].timeoutMs < phases.timeoutMs);
  for(const mutate of [(p:any)=>p.sessionId="other",(p:any)=>p.assessment.obligations.pop(),(p:any)=>p.assessmentSha256="0".repeat(64),(p:any)=>p.records[1].invocationFlags[p.records[1].invocationFlags.indexOf("--resume")+1]="other",(p:any)=>p.records.pop(),(p:any)=>p.continuation.assessmentSha256="0".repeat(64),(p:any)=>p.records[0].maxBudgetUsd=2]){const receipt=structuredClone(r.value.receipt);mutate(receipt.reviewerBoundary.phases);assert.equal(verifyReceipt({receipt,packet}).verified,false);}
 });
 for(const mode of ["missing-obligation","bad-obligation","duplicate-obligation","missing-self-check","missing-scope","missing-support","missing-adverse","missing-proof","missing-inference","missing-applicability","empty-inference-links","missing-phase","assessment-verdict","assessment-substitution","scratch-mutation","source-mutation","persistence-failure","capture-failure","malformed","unknown-return","session-substitution","unknown-cost","budget-exhausted"]) test(`${mode} stops before judgment, raw retained, no retry`,()=>{
  const r=run(mode);assert.notEqual(r.code,0);assert.equal(r.value.route,"BLOCKED");assert.equal(dispatches().length,1);assert.equal(r.value.receipt.judgment,null);assert(r.value.evidenceCapture);
  assert.equal(calls().filter(c=>c.args[0]==="purge").length,1);
  const entry=r.value.evidenceCapture.entries.find((e:any)=>e.record==="assessment");assert(entry,JSON.stringify(r.value));assert(entry.state==="persisted"||entry.temporaryPath,JSON.stringify(entry));
  if(mode==="persistence-failure"){const dir=path.dirname(r.value.packetPath);assert.equal(readFileSync(path.join(dir,"assessment.json"),"utf8"),"existing accepted bytes");}
 });
 for(const mode of ["final-overspend","missing-final-phase","final-substitution","inconsistent","assessment-mutation","final-source-mutation","invalid-final","cleanup-failure"]) test(`${mode} cannot approve and makes no extra dispatch`,()=>{const r=run(mode);assert.notEqual(r.code,0);assert.equal(r.value.route,"BLOCKED");assert.equal(dispatches().length,2);if(mode==="inconsistent")assert.equal(r.value.receipt.reviewerBoundary.phases.continuation.diagnostic,"material counterexample was missed");});
 test("cleanup failure keeps the phase failure it follows",()=>{const r=run("missing-obligation-cleanup-failure");assert.equal(r.value.route,"BLOCKED");assert.equal(dispatches().length,1);assert.equal(r.value.receipt.judgment,null);const text=r.value.receipt.reviewerBoundary.runtime.stderrBounded;assert.match(text,/assessment obligation coverage differs/);assert.match(text,/project-session cleanup failed/);});
 test("one total timeout stops after first process",()=>{const r=run("timeout",flags.map(v=>v==="20000"?"300":v));assert.notEqual(r.code,0);assert.equal(dispatches().length,1);assert.equal(r.value.receipt.judgment,null);});
 test("judgment timeout receives only the remaining total deadline",()=>{const r=run("judgment-timeout",flags.map(v=>v==="20000"?"2000":v));assert.notEqual(r.code,0);assert.equal(dispatches().length,2);assert.equal(r.value.receipt.judgment,null);const p=r.value.receipt.reviewerBoundary.phases;assert(p.records[1].timeoutMs<p.timeoutMs);});
 test("unsupported Codex opt-in refuses without dispatch",()=>{const r=call(["run","--intent",intent,"--out",out,"--reviewer","codex",...flags]);assert.notEqual(r.code,0);assert.equal(dispatches().length,0);});
 test("prepare-only invokes no critic",()=>{const r=call(["run","--intent",intent,"--out",out,"--prepare-only"]);assert.equal(r.code,0);assert.equal(dispatches().length,0);});
 test("prepare-only staged flags are usage errors before any critic",()=>{const r=spawnSync(process.execPath,[path.join(root,"src/cli.ts"),"run","--intent",intent,"--out",out,"--prepare-only","--staged-judgment"],{env,encoding:"utf8"});assert.equal(r.status,64);assert.equal(calls().length,0);});
 test("inherited session controls refuse before dispatch",()=>{const r=call(["run","--intent",intent,"--out",out,"--reviewer","claude",...flags],"ok",{CLAUDE_CODE_SKIP_PROMPT_HISTORY:"1"});assert.notEqual(r.code,0);assert.equal(dispatches().length,0);});
 test("scope token binds mode and total timeout/cost budget",()=>{
  const args=["review","--source",source,"--base",base,"--reviewer","claude","--input",semantic,"--out",out,"--json"];
  const plain=call(args),staged=call([...args,...flags]);assert.equal(plain.code,23);assert.equal(staged.code,23);assert.notEqual(plain.value.scope.token,staged.value.scope.token);assert.equal(dispatches().length,0);
  const changed=call([...args,...flags.map(v=>v==="1"?"2":v),"--accept-scope",staged.value.scope.token]);assert.equal(changed.value.problem,"scope-token-mismatch");assert.equal(dispatches().length,0);
  const timeout=call([...args,...flags.map(v=>v==="20000"?"19999":v),"--accept-scope",staged.value.scope.token]);assert.equal(timeout.value.problem,"scope-token-mismatch");assert.equal(dispatches().length,0);
  const mode=call([...args,...flags,"--accept-scope",plain.value.scope.token]);assert.equal(mode.value.problem,"scope-token-mismatch");assert.equal(dispatches().length,0);
 });
 test("high-level accepted scope completes staged lifecycle and verifies handoff",()=>{
  const args=["review","--source",source,"--base",base,"--reviewer","claude","--input",semantic,"--out",out,"--json",...flags];
  const scope=call(args);assert.equal(scope.code,23);const reviewed=call([...args,"--accept-scope",scope.value.scope.token]);assert.equal(reviewed.code,0,JSON.stringify(reviewed.value));assert.equal(dispatches().length,2);assert.equal(reviewed.value.route,"APPROVED");
 });
 test("adapter throw after dispatch boundary preserves indeterminate state and never dispatches again",()=>{
  const runtime=createClaudeRuntime({pathEnv:env.PATH,effortOverride:""});const probe=runtime.probe();let invocations=0,cleanups=0;
  runtime.invoke=()=>{invocations++;throw new Error("execution state unknown after dispatch");};
  runtime.cleanupSession=()=>{cleanups++;return null;};
  const result=runCycle({intent:JSON.parse(readFileSync(intent,"utf8")),reviewerName:"claude",reviewerModel:"fixture-model",reviewerEffort:"high",reviewerTimeoutMs:20000,reviewerMaxBudgetUsd:1,stagedJudgment:true,outDir:out,resolveRuntime:()=>({ok:true,runtime,probes:[probe]})});
  assert.equal(result.reviewerInvocation,"indeterminate");assert.equal(result.route,"BLOCKED");assert.equal(invocations,1);assert.equal(cleanups,1);assert.equal(result.receipt?.judgment,null);
 });
 test("incomplete capture stops before the assessment is dispatched",()=>{
  const runtime=createClaudeRuntime({pathEnv:env.PATH,effortOverride:""});const probe=runtime.probe();const git=createGitSnapshotReader();
  const result=runCycle({intent:JSON.parse(readFileSync(intent,"utf8")),reviewerName:"claude",reviewerModel:"fixture-model",reviewerEffort:"high",reviewerTimeoutMs:20000,reviewerMaxBudgetUsd:1,stagedJudgment:true,outDir:out,resolveRuntime:()=>({ok:true,runtime,probes:[probe]}),
   snapshotReader:{...git,readEvidence:(request)=>git.readEvidence({...request,capture:undefined})}});
  assert.equal(calls().length,0);assert.equal(result.reviewerInvocation,"not-invoked");assert.equal(result.route,"BLOCKED");assert.equal(result.receipt?.judgment,null);
  assert.match(result.receipt!.reviewerBoundary.runtime!.stderrBounded,/capture is incomplete before assessment; no dispatch/);
  assert.deepEqual(verifyReceipt({receipt:result.receipt,packet:JSON.parse(readFileSync(result.packetPath!,"utf8"))}),{verified:true,violations:[]});
 });
 console.log(`${count} staged judgment controls passed`);
} finally { rmSync(work,{recursive:true,force:true}); }
