import test from 'node:test';
import assert from 'node:assert/strict';
import { GoogleDocsAPI } from '../google-docs-claude-editor/lib/google-api.js';
import { draftChanges } from '../google-docs-claude-editor/lib/review-rounds.js';
import { StyleManager } from '../google-docs-claude-editor/lib/style-manager.js';

const model = 'openai/gpt-6.3-astra';
const reading = {
  claim:'Longer hours.', audience:'A library board.', stakes:'Access.',
  argument:'Patrons get out late.', ask:'Approve.', unclear:'How to test it?'
};
const comparison = {landed:['Hours'], missed:['Timing'], unexpected:[]};

async function fixture(t) {
  const local = {
    'attachments:doc': {version:'v',files:[{enabled:true,name:'Instructions',text:'secret attachment'}]},
    'chat:doc:t.child': [{role:'user',content:'secret chat'}],
    instructions_doc:'secret instructions'
  };
  const inputs = [], calls = [];
  const env = {text:'The library closes early.', response:reading, local, inputs, calls};
  let handler;
  globalThis.chrome = {
    storage: {
      sync: {async get() {return {claudeModel:model,writingMode:'critic'};}},
      local: {
        async get() {return structuredClone(local);},
        async set(obj) { Object.assign(local,structuredClone(obj)); },
        async remove(key) {delete local[key];}
      }
    },
    runtime: {
      onMessage: {addListener(fn){handler=fn;}}, onInstalled:{addListener(){}},
      connectNative() {
        let reply;
        return {
          onMessage:{addListener(fn){reply=fn;}}, onDisconnect:{addListener(){}}, disconnect(){},
          async postMessage(req) {
            inputs.push(req);
            reply({ok:true,text:JSON.stringify(await env.response)});
          }
        };
      }
    }
  };
  t.after(()=>{delete globalThis.chrome;});
  t.mock.method(StyleManager.prototype,'buildStyleContext',async()=> 'secret writing sample');
  t.mock.method(GoogleDocsAPI.prototype,'authenticate',async()=>{});
  const tab = (tabId,content,childTabs=[])=>({
    childTabs,tabProperties:{tabId,title:'secret tab name'},
    documentTab:{body:{content:[{paragraph:{elements:[{startIndex:1,textRun:{content}}]}}]}}
  });
  t.mock.method(GoogleDocsAPI.prototype,'getDocument',async (...args)=>{
    calls.push(args);
    return {title:'secret title',tabs:[tab('t.0','secret other tab',[tab('t.child',env.text)])]};
  });
  env.writes = t.mock.method(GoogleDocsAPI.prototype,'apiRequest',async()=>{throw Error('no writes');});
  await import('../google-docs-claude-editor/background/service-worker.js?tools=' + t.name);
  env.send = (type,version=null,extra={})=>new Promise(resolve=>handler({
    type,version,model,billingMode:'subscription',docId:'doc',tabId:'t.child',
    persona:'tough',instructions:'secret instructions',intent:'secret intent',attachmentVersion:'v',...extra
  },{},resolve));
  return env;
}

test('a cold reader receives only active tab text, even on retest with previous intent',async t=>{
  const env = await fixture(t);
  const first = await env.send('blindRead');
  assert.deepEqual(first.record?.current.reading,reading,first.error);
  assert.deepEqual(env.calls,[['doc',true,'PREVIEW_WITHOUT_SUGGESTIONS']]);
  assert.deepEqual(JSON.parse(env.inputs[0].messages[0].content),{draft:env.text});
  assert.doesNotMatch(JSON.stringify(env.inputs),/secret|demanding/);
  assert.doesNotMatch(JSON.stringify(first.record),/secret|library closes/);
  env.response = comparison;
  const next = await env.send('compareIntent',first.record.version);
  assert.deepEqual(next.record.current.comparison,comparison);
  assert.deepEqual(JSON.parse(env.inputs[1].messages[0].content),{intent:'secret intent',reading});
  assert.equal(env.calls.length,1);
  env.response = {...reading,claim:'New reading'};
  env.text = 'Edited document';
  const again = await env.send('blindRead',next.record.version,{attachmentVersion:'stale'});
  assert.deepEqual(again.record.previous,next.record.current);
  assert.equal(again.record.current.comparison,undefined);
  assert.doesNotMatch(JSON.stringify(env.inputs[2]),/secret|Longer hours|library closes|Timing/);
  assert.equal(env.writes.mock.callCount(),0);
  await env.send('clearReadings',again.record.version);
  assert.equal(env.local['reader:doc:t.child'],undefined);
  assert.ok(env.local['chat:doc:t.child']);
});

test('missing readings, tabs and blank intents do not use credits or spill into other tabs',async t=>{
  const env = await fixture(t);
  const {record} = await env.send('blindRead');
  assert.match((await env.send('compareIntent',null,{tabId:'t.0'})).error,/first/);
  assert.match((await env.send('compareIntent',record.version,{intent:'  '})).error,/intent/);
  assert.match((await env.send('blindRead',null,{tabId:'t.removed'})).error,/requested Docs tab/);
  assert.match((await env.send('blindRead',record.version,{model:'google/gemini-helium'})).error,/choice changed/);
  assert.equal(env.inputs.length,1);
});

test('duplicate requests, stale clears and malformed outputs cannot overwrite a good reading',async t=>{
  const env = await fixture(t);
  const [success,duplicate] = await Promise.all([env.send('blindRead'),env.send('blindRead')]);
  assert.match(duplicate.error,/Another window/);
  assert.equal(env.inputs.length,1);
  env.response = {claim:'Incomplete'};
  assert.match((await env.send('blindRead',success.record.version)).error,/incomplete/);
  assert.match((await env.send('compareIntent',success.record.version)).error,/incomplete/);
  assert.match((await env.send('clearReadings')).error,/Another window/);
  assert.deepEqual(env.local['reader:doc:t.child'],success.record);
});

const baseline = {
  summary:'Give context.',
  updates:[],
  newIssues:[
    {point:'When does it close?',quote:'closes early'},
    {point:'Who is this for?',quote:'invented quote'}
  ]
};

test('reviews keep stable issue IDs, separate regressions and preserve declined decisions',async t=>{
  const env = await fixture(t);
  env.response = baseline;
  const initial = await env.send('reviewRound');
  const first = initial.record;
  assert.equal(first?.round,1,initial.error);
  assert.equal(first.issues[0].quote,'closes early');
  assert.equal(first.issues[1].quote,'');
  assert.match(env.inputs[0].system,/demanding/);
  assert.match(env.inputs[0].system,/secret instructions/);
  assert.match(env.inputs[0].messages[0].content,/secret attachment/);
  assert.doesNotMatch(JSON.stringify(env.inputs[0]),/secret intent|secret chat|secret title/);
  assert.match((await env.send('reviewRound',first.version)).error,/hasn’t changed/);
  const {record:choice} = await env.send('reviewDecision',first.version,{issueId:first.issues[1].id,dismissed:true});
  assert.equal(env.inputs.length,1);
  env.text = 'The library closes at 5.';
  env.response = {
    summary:'Closing time is clear.',
    updates:[{id:1,status:'addressed',reason:'A time is given.',quote:'closes at 5'}],
    newIssues:[{point:'Who is this for!'},{point:'Where is it?'}]
  };
  const {record:second} = await env.send('reviewRound',choice.version);
  assert.deepEqual(second.issues.map(i=>i.status),['addressed','new','new']);
  assert.equal(second.issues[2].dismissed,true);
  assert.equal(second.issues[0].id,first.issues[0].id);
  assert.equal(second.issues[0].priorQuote,'closes early');
  assert.equal(second.changes.excerpts[0].before,first.draft);
  assert.equal(second.changes.excerpts[0].after,env.text);
  assert.equal(second.history[0].draft,undefined);
  assert.match(env.inputs[1].messages[0].content,/"declined":\["Who is this for\?"\]/);
  env.text = 'The library closes early downtown.';
  env.response = {summary:'Regressed.',newIssues:[],updates:[
    {id:2,status:'partial',reason:'Downtown, but no street.'},
    {id:1,status:'open',reason:'The closing time disappeared.'}
  ]};
  const {record:third} = await env.send('reviewRound',second.version);
  assert.equal(third.issues[0].regression,true);
  assert.equal(third.issues[1].status,'partial');
  assert.equal(third.issues[2].dismissed,true);
  const {record:restored} = await env.send('reviewDecision',third.version,{issueId:third.issues[2].id,dismissed:false});
  assert.equal(restored.issues[2].status,'tracked');
  assert.equal(env.inputs.length,3);
  assert.equal(env.writes.mock.callCount(),0);
  await env.send('clearRounds',restored.version);
  assert.equal(env.local['rounds:doc:t.child'],undefined);
  assert.ok(env.local['chat:doc:t.child']);
});

test('track a comment before the first review without an API call and reject duplicates',async t=>{
  const env = await fixture(t);
  const {record} = await env.send('trackIssue',null,{point:'Is this urgent?',quote:'closes early'});
  assert.equal(env.inputs.length,0);
  assert.equal(env.calls.length,0);
  assert.match((await env.send('trackIssue',record.version,{point:'IS this urgent'})).error,/Already tracked/);
  env.response = {summary:'Unclear.',updates:[{id:1,status:'open',reason:'No deadline.'}],newIssues:[]};
  const next = await env.send('reviewRound',record.version);
  assert.equal(next.record.round,1);
  assert.equal(next.record.issues[0].id,record.issues[0].id);
  assert.match(env.inputs[0].messages[0].content,/Is this urgent/);
});

test('missing, repeated, foreign or invalid assessments never silently retire issues',async t=>{
  const env = await fixture(t);
  env.response = baseline;
  const {record} = await env.send('reviewRound');
  env.text = 'Different text';
  const update = {id:1,status:'addressed',reason:'Done'};
  for (const updates of [[update],[update,update],[update,{...update,id:4}],[update,{...update,id:2,status:'dismissed'}]]) {
    env.response = {summary:'Oops',updates,newIssues:[]};
    assert.match((await env.send('reviewRound',record.version)).error,/match/);
    assert.deepEqual(env.local['rounds:doc:t.child'],record);
  }
  assert.equal(env.writes.mock.callCount(),0);
});

test('paragraph comparisons keep separate edits, insertions, deletions and repeated text',()=>{
  assert.deepEqual(draftChanges('one\ntwo','one\ntwo'),[]);
  const hunks = draftChanges('one\ntwo\nthree\nfour\nfive','two\nnew\nthree\nfour\nlast');
  assert.deepEqual(hunks.map(h=>[h.before,h.after]),[['one',''],['','new'],['five','last']]);
  assert.equal(draftChanges('one\nend','end\none\nend')[0].after,'end');
});

test('review history rolls over and remains separate from readings and other tabs',async t=>{
  const env = await fixture(t);
  await env.send('blindRead');
  env.response = {summary:'Nothing new.',updates:[],newIssues:[]};
  let version = null;
  for (let round=1;round<=7;round++) {
    env.text = 'Version ' + round;
    const {record} = await env.send('reviewRound',version);
    version = record.version;
    assert.equal(record.round,round);
  }
  assert.deepEqual(env.local['rounds:doc:t.child'].history.map(old=>old.round),[6,5,4,3]);
  assert.equal((await env.send('reviewRound',null,{tabId:'t.0'})).record.round,1);
  await env.send('clearRounds',version);
  assert.ok(env.local['reader:doc:t.child']);
  assert.ok(env.local['rounds:doc:t.0']);
});
