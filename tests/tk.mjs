import test from 'node:test';
import assert from 'node:assert/strict';
import { findMarkers, reconcileMarkers, selectMarkers, suggestMarkers } from '../google-docs-claude-editor/lib/tk.js';
import { GoogleDocsAPI } from '../google-docs-claude-editor/lib/google-api.js';
import { ClaudeAPI } from '../google-docs-claude-editor/lib/claude-api.js';

const model = 'openai/gpt-6.3-astra';
const wording = {kind:'wording',fill:'a shorter wait',note:'Explains the benefit.',id:1};
const supported = {kind:'supported',fill:'42',note:'The report has the total.',evidence:'There were 42 visitors.',id:2};
const draft = 'The goal is {tk}. We counted {TK: visitors} people.';
const markers = findMarkers(draft);

test('find bare and annotated TKs separately with paragraph and neighboring context',()=>{
  const items = findMarkers('TK {tkt} {tk1} {no}\n{tk}\nNext {TK: example} {tk source?} { Tk }\n{tk\nnot closed}');
  assert.deepEqual(items.map(m=>[m.marker,m.paragraph]),[['{tk}',2],['{TK: example}',3],['{tk source?}',3],['{ Tk }',3]]);
  assert.match(items[0].after,/Next/);
  assert.equal(items[1].before,'Next ');
  assert.equal(items[2].after,' { Tk }');
  assert.deepEqual(findMarkers(''),[]);
});

test('reconcile moves, changed sentences, filled markers and ambiguous duplicates',()=>{
  const saved = findMarkers('Goal {tk}.\nPrice {tk}.').map((item,i)=>({...item,answer:i+1}));
  const shifted = reconcileMarkers(saved, findMarkers('Added.\nGoal {tk}.\nNew price {tk}.'));
  assert.equal(shifted[0].answer,1);
  assert.equal(shifted[1].answer,undefined);
  assert.equal(shifted[1].seen,undefined);
  assert.equal(reconcileMarkers(shifted,findMarkers('Added.\nGoal {tk}.\nNew price {tk}.'))[1].seen,true);
  assert.deepEqual(reconcileMarkers(saved,[]),[]);
  const same = findMarkers('Goal {tk}.\nGoal {tk}.').map((item,i)=>({...item,answer:i+1}));
  assert.equal(reconcileMarkers(same,findMarkers('Goal {tk}.'))[0].answer,undefined);
  assert.deepEqual(reconcileMarkers(same,findMarkers('Goal {tk}.\nGoal {tk}.')).map(i=>i.answer),[1,2]);
  assert.throws(()=>selectMarkers(shifted,saved),/changed/);
  assert.throws(()=>selectMarkers(markers,[markers[0],markers[0]]),/distinct/);
  assert.throws(()=>selectMarkers(markers,[]),/distinct/);
});

function client(results,attachments=[]) {
  const api = new ClaudeAPI('',model,{},attachments);
  api.createMessage = async ()=>({content:[{text:JSON.stringify({results})}]});
  return api;
}

test('restore source order, keep only fill text, and identify exact evidence from an attachment', async()=>{
  const api = client([supported,wording],[{name:'Counts',text:'In April. There were 42 visitors.'}]);
  const items = await suggestMarkers(api,draft,markers,'coach');
  assert.equal(items[0].answer.fill,wording.fill);
  assert.equal(items[1].answer.source,'Counts');
  assert.equal(items[1].answer.evidence,supported.evidence);
  assert.equal(items[1].answer.id,undefined);
  const fromDraft = await suggestMarkers(client([supported]),draft + ' ' + supported.evidence,[markers[1]],'editor');
  assert.equal(fromDraft[0].answer.source,'Current draft');
});

test('unverified numbers, missing evidence and questions never expose invented fills',async()=>{
  for (const item of [supported,{...supported,kind:'wording'},{...supported,kind:'question'},{...supported,kind:'research'}]) {
    const [result] = await suggestMarkers(client([item]),draft,[markers[1]],'coach');
    assert.equal(result.answer.fill,undefined);
  }
  const [wrong] = await suggestMarkers(client([{...supported,fill:'4'}]),draft + ' ' + supported.evidence,[markers[1]],'coach');
  assert.equal(wrong.answer.kind,'research');
  const [hint] = await suggestMarkers(client([supported]),'{tk: There were 42 visitors.}',[markers[1]],'coach');
  assert.equal(hint.answer.kind,'research');
  await assert.rejects(suggestMarkers(client([wording]),draft,[markers[0]],'critic'), /Critic/);
  await assert.rejects(suggestMarkers(client([wording,wording]),draft,markers,'coach'),/match/);
  await assert.rejects(suggestMarkers(client([wording]),draft,markers,'coach'),/missed/);
});

async function setup(t) {
  const store = {
    billingMode:'subscription',
    'attachments:doc':{version:'v',files:[
      {name:'Report',text:supported.evidence,enabled:true},
      {name:'Private',text:'Do not send',enabled:false}
    ]}
  };
  let listener;
  const native=[], requests=[], paid=[], approvals=[];
  const env = {native,requests,paid,approvals,store, draft};
  globalThis.chrome = {
    storage:{
      sync:{get:async()=>({claudeModel:model,writingMode:'coach',openrouterApiKey:'test'})},
      local:{get:async()=>store}
    },
    runtime:{
      onMessage:{addListener(fn){listener=fn;}}, onInstalled:{addListener(){}},
      sendMessage:async msg=>{approvals.push(msg);return {approved:true};},
      connectNative() {
        let send;
        return {
          onMessage:{addListener(fn){send=fn;}},onDisconnect:{addListener(){}},disconnect(){},
          postMessage(req) {
            native.push(req);
            send(env.quota?{code:'quota',error:'Subscription limit'}:{ok:true,text:JSON.stringify({results:[wording,supported]})});
          }
        };
      }
    }
  };
  t.after(()=>{delete globalThis.chrome;});
  t.mock.method(GoogleDocsAPI.prototype,'authenticate',async()=>{});
  t.mock.method(GoogleDocsAPI.prototype,'apiRequest',async function(url, opts) {
    requests.push({url,opts,interactive:this.interactive});
    return {body:{content:[{paragraph:{elements:[{textRun:{content:env.draft},startIndex:1}]}}]}};
  });
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    paid.push(JSON.parse(opts.body));
    return Response.json({choices:[{message:{content:JSON.stringify({results:[wording,supported]})}}]});
  });
  await import('../google-docs-claude-editor/background/service-worker.js?tk='+t.name);
  env.send=(extra={})=>new Promise(resolve=>listener({
    docId:'doc', type:'suggestTK', automatic:true, requestId:'test', attachmentVersion:'v',
    billingMode:store.billingMode, writingMode:'coach',model,targets:markers,...extra
  },{},resolve));
  return env;
}

test('scanning reads only the active draft, no generator or writes, and new text blocks stale requests',async t=>{
  const env = await setup(t);
  const scan = await env.send({type:'scanTK',quotes:['The goal','removed text','visitors']});
  assert.deepEqual(scan.items,markers);
  assert.deepEqual(scan.present,['The goal']);
  assert.equal(env.native.length,0);
  env.draft = 'Edited ' + draft;
  assert.match((await env.send()).error,/changed/);
  env.draft = draft;
  assert.match((await env.send({attachmentVersion:'old'})).error,/changed/);
  assert.equal(env.native.length,0);
  const result = await env.send();
  assert.equal(result.answers[1].answer.source,'Report');
  assert.equal(env.native.length,1);
  assert.doesNotMatch(JSON.stringify(env.native), /Do not send/);
  assert.equal(env.paid.length,0);
  for (const {url,opts,interactive} of env.requests) {
    assert.match(url,/PREVIEW_WITHOUT_SUGGESTIONS/);
    assert.equal(opts?.method,undefined);
    assert.equal(interactive,false);
  }
});

test('automatic suggestions never use paid billing or offer retries, manual actions retain billing controls',async t=>{
  const env = await setup(t);
  env.store.billingMode='openrouter';
  assert.match((await env.send()).error,/subscription billing/);
  env.store.billingMode='preferred';
  env.quota=true;
  assert.match((await env.send()).error,/limit/);
  assert.equal(env.paid.length,0);
  assert.equal(env.approvals.length,0);
  assert.ok((await env.send({automatic:false})).answers);
  assert.equal(env.approvals.length,1);
  assert.equal(env.paid.length,1);
});

test('expired tokens on a scheduled scan cannot trigger an interactive sign-in',async t=>{
  const api = new GoogleDocsAPI({interactive:false});
  api.accessToken='old';
  api._clearCachedToken=async()=>{api.accessToken=null;};
  api._getCachedToken=async()=>null;
  const attempts=[];
  api._launchAuthFlow=async interactive=>{attempts.push(interactive);throw Error('offline');};
  t.mock.method(globalThis,'fetch',async()=>Response.json({},{status:401}));
  await assert.rejects(api.getDocument('doc'), /interactive mode disabled/);
  assert.deepEqual(attempts,[false]);
});
