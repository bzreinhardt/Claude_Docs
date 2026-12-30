import test from 'node:test';
import assert from 'node:assert/strict';
import { GoogleDocsAPI } from '../google-docs-claude-editor/lib/google-api.js';
import { ClaudeAPI } from '../google-docs-claude-editor/lib/claude-api.js';
import { compareReviews, validatePanel } from '../google-docs-claude-editor/lib/multi-review.js';

const models = ['anthropic/claude-opus-5.6','openai/gpt-6.3-astra','google/gemini-helium'];
const [lead, gpt, gemini] = models;
const selection = {models, lead};
const review = model => ({
  overall:{summary:'Review from ' + model,strengths:[],improvements:['Check output']},
  comments:[{kind:'question',quote:'capacity',comment:'How many units?'}]
});
const comparison = {
  agreement:[{point:'Clarify capacity',reviewers:[1,2]}], disagreement:[],
  unique:[{point:'Give context',reviewers:[2]}]
};

test('requires two or three distinct eligible models including the comparison model', () => {
  const alias = '~anthropic/claude-opus-latest';
  const catalog = {models:[{id:alias,target:lead}]};
  for (const group of [[lead], [lead,lead], [lead,alias], [lead,'bad'], [gpt,gemini],
    [lead,gpt,gemini,'x-ai/grok-4.7'], [lead,'x-ai/grok-4.7']]) {
    assert.throws(() => validatePanel(group,lead,'subscription',catalog));
  }
  validatePanel([lead,'x-ai/grok-4.7'],lead,'openrouter',catalog);
  validatePanel([alias,gpt],alias,'subscription',catalog);
});

async function worker(t, {billingMode = 'subscription', quota = false} = {}) {
  const local = {
    billingMode,
    'attachments:draft': {version:'a',files:[{name:'Sample',text:'Private notes',enabled:true}]}
  };
  const sync = {claudeModel:lead, openrouterApiKey:'test'};
  const native = [], paid = [], prompts = [], calls = [];
  let listener, active = 0, maxActive = 0;
  globalThis.chrome = {
    storage: {
      sync:{async get() {return sync;}},
      local:{async get() {return local;}}
    },
    runtime: {
      onMessage:{addListener(fn){listener=fn;}}, onInstalled:{addListener(){}},
      async sendMessage(message) {
        if (message.type !== 'confirmOpenRouter') return;
        prompts.push(message);
        maxActive = Math.max(++active, maxActive);
        await new Promise(resolve => setImmediate(resolve));
        active--;
        return {approved:message.model !== gemini};
      },
      connectNative() {
        let reply;
        return {
          onMessage:{addListener(fn){reply=fn;}},onDisconnect:{addListener(){}},disconnect(){},
          postMessage(input) {
            native.push(input);
            if (quota) reply({code:'quota',error:'Limit'});
            else reply({ok:true,text:JSON.stringify(input.system.startsWith('Compare the independent') ?
              comparison : review(input.model))});
          }
        };
      }
    }
  };
  t.after(()=>{delete globalThis.chrome;});
  t.mock.method(globalThis, 'fetch', async (url,opts) => {
    assert.match(url,/openrouter.ai/);
    const data = JSON.parse(opts.body);
    paid.push(data);
    const output = data.messages[0].content.startsWith('Compare the independent') ? comparison : review(data.model);
    return Response.json({choices:[{message:{content:JSON.stringify(output)}}]});
  });
  t.mock.method(GoogleDocsAPI.prototype, 'authenticate',async()=>{});
  t.mock.method(GoogleDocsAPI.prototype, 'apiRequest',async (url, opts) => {
    calls.push({url,opts});
    return {title:'Sample',revisionId:'rev',body:{content:[{paragraph:{elements:[
      {startIndex:1,textRun:{content:'Draft about capacity.'}}
    ]}}]}};
  });
  await import('../google-docs-claude-editor/background/service-worker.js?panel=' + t.name);
  const send = (extra={}) => new Promise(resolve=>listener({
    type:'multiReview',requestId:'req',model:lead,docId:'draft',billingMode,attachmentVersion:'a',
    persona:'tough',instructions:'Read as a funder.',postComments:true,...selection,...extra
  },{},resolve));
  return {send,native,paid,prompts,calls,maxActive:()=>maxActive};
}

test('one read, independent reviewers, no document writes, review-only synthesis', async t=>{
  const {send,native,paid,calls} = await worker(t);
  const result = await send({lead:gpt});
  assert.deepEqual(result.comparison,comparison,result.error);
  assert.equal(calls.length,1);
  assert.match(calls[0].url,/documents\/draft/);
  assert.deepEqual(native.map(call=>call.model),[...models,gpt]);
  for(const {system,messages} of native.slice(0,3)) {
    assert.match(system,/demanding/);
    assert.match(system,/Read as a funder/);
    assert.match(system,/Do not draft/);
    assert.match(messages[0].content,/Draft about capacity/);
    assert.match(messages[0].content,/Private notes/);
    assert.doesNotMatch(messages[0].content,/Review from/);
  }
  assert.doesNotMatch(JSON.stringify(native.at(-1)),/Draft about capacity|Private notes/);
  assert.match(native.at(-1).messages[0].content,/Review from/);
  assert.equal(paid.length,0);
});

test('concurrent quotas require separate sequential approval for each review and comparison',async t=>{
  const {send,native,paid,prompts,maxActive} = await worker(t,{billingMode:'preferred',quota:true});
  const result = await send();
  assert.deepEqual(result.comparison,comparison,result.error);
  assert.match(result.results[2].error,/No OpenRouter/);
  assert.equal(maxActive(),1);
  assert.deepEqual(native.map(call=>call.model),[...models,lead]);
  assert.deepEqual(prompts.map(p=>[p.model,p.phase]),[[lead,'review'],[gpt,'review'],[gemini,'review'],[lead,'comparison']]);
  assert.deepEqual(paid.map(call=>call.model),[lead,gpt,lead]);
  assert.doesNotMatch(JSON.stringify(paid.at(-1)),/Private notes|Draft about capacity|Review from google/);
});

test('subscription only does not fall back, even if all reviewers fail',async t=>{
  const {send,native,paid,prompts} = await worker(t,{quota:true});
  const result = await send();
  assert.match(result.notice,/two completed/);
  assert.equal(native.length,3);
  assert.equal(paid.length,0);
  assert.equal(prompts.length,0);
});

test('explicit paid choice uses the selected two reviewers plus one comparison', async t=>{
  const {send,native,paid} = await worker(t,{billingMode:'openrouter'});
  const result = await send({models:[lead,gpt]});
  assert.deepEqual(result.comparison,comparison);
  assert.deepEqual(paid.map(call=>call.model),[lead,gpt,lead]);
  assert.equal(native.length,0);
});

test('unavailable lead, broken comparison and invalid attributions preserve successful reviews', async t=>{
  const base = new ClaudeAPI('',lead);
  let failure = lead, answer;
  t.mock.method(ClaudeAPI.prototype,'getDocumentReview',async function() {
    if (this.model === failure) throw Error('Offline');
    return review(this.model);
  });
  const compare = t.mock.method(ClaudeAPI.prototype,'sendChatMessage',async()=>answer);
  const run = () => compareReviews(base,selection,'Draft',{});
  const first = await run();
  assert.equal(compare.mock.callCount(),0);
  assert.match(first.notice,/unavailable/);
  assert.equal(first.results[1].review.overall.summary,'Review from ' + gpt);
  failure = gemini;
  for (answer of ['Bad JSON', JSON.stringify({...comparison,agreement:[{point:'Missing',reviewers:[1,3]}]}),
    JSON.stringify({...comparison,agreement:[{point:'Duplicate',reviewers:[1,1]}]})]) {
    const report = await run();
    assert.equal(report.comparison,undefined);
    assert.match(report.notice,/unavailable/);
    assert.equal(report.results[2].error,'Offline');
    assert.equal(report.results[0].review.comments.length,1);
  }
});
