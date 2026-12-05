'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const root = path.join(__dirname, '../src/renderer');

test('selector stays session-scoped through modes, blank chats and delayed selection responses', async t => {
  const dom = new JSDOM(`<body><button id="modelSelector"></button><span id="modelSelectorLabel"></span><div id="modelSelectorMenu"><div id="modelSelectorList"></div></div><span id="modelBarHint"></span></body>`, { url: 'http://localhost', runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const w = dom.window;
  w.eval(`var currentSessionId='a', visibleSessionId='a', isProcessing=false, currentThinkingLevel='off';
    var API_BASE='', modelSelectorProfiles=[];
    var sessionsCache=[{id:'a', modelBinding:{profileId:'one'}}, {id:'b',modelBinding:{profileId:'two'}},
      {id:'n',natural:true,messageCount:20,modelBinding:{profileId:'two'}}, {id:'blank',modelSelectionRequired:true}];
    var IexaI18n={t:k=>k==='model.choose'?'请选择模型':k};
    function escapeHtml(s){return String(s)}
    function addError(s){throw Error(s)}
    function renderSessionList(){} function syncConversationMetadata(){} async function markRead(){}
    async function switchSession(id){currentSessionId=visibleSessionId=id; await refreshModelSelector()}
  `);
  const profiles = [{id:'one',name:'Model One',provider:'custom',model:'one'}, {id:'two',name:'Model Two',provider:'custom',model:'two'}, {id:'astra',name:'Astra',provider:'custom',model:'astra'}];
  let release;
  w.fetch = async (url, opts) => {
    if (url === '/api/profiles') return {json:async()=>({profiles,activeProfileId:'astra'})};
    assert.equal(url, '/api/sessions/a/model');
    assert.equal(JSON.parse(opts.body).profileId, 'two');
    await new Promise(resolve => { release = resolve; });
    return {ok:true,json:async()=>({session:{id:'a',modelSelectionRequired:false,modelBinding:{profileId:'two'}}})};
  };
  w.eval(fs.readFileSync(path.join(root,'services/ModelProfiles.js'),'utf8'));
  w.eval('applyThinkingLevelUI=()=>{}; applyContextCompactionUI=()=>{}');
  w.eval(fs.readFileSync(path.join(root,'services/NaturalChatUI.js'),'utf8'));
  const label = () => w.document.getElementById('modelSelectorLabel').textContent;
  await w.refreshModelSelector();
  assert.equal(label(),'Model One');
  for (let i=0;i<3;i++) {
    await w.IexaNaturalChat.applyMode('natural'); assert.equal(label(),'Model Two');
    await w.IexaNaturalChat.applyMode('standard'); assert.equal(label(),'Model One');
    await w.switchSession('b'); assert.equal(label(),'Model Two');
    await w.switchSession('a'); assert.equal(label(),'Model One');
  }
  await w.switchSession('blank');
  assert.equal(label(),'请选择模型');
  assert.equal(w.activeSessionProfile(),null);
  assert.equal(w.document.querySelectorAll('.is-active').length,0);
  await w.IexaNaturalChat.applyMode('natural'); assert.equal(label(),'Model Two');
  await w.IexaNaturalChat.applyMode('standard'); assert.equal(label(),'请选择模型');
  await w.switchSession('a');
  const selection = w.selectModelProfile('two');
  await w.switchSession('blank');
  release(); await selection;
  assert.equal(label(),'请选择模型');
  assert.equal(w.eval('sessionsCache.find(s=>s.id==="a").modelBinding.profileId'),'two');
  await w.switchSession('a'); assert.equal(label(),'Model Two');

  // Delayed profile-list completion must paint the latest visible session.
  let resolveProfiles;
  w.fetch=()=>new Promise(resolve=>{resolveProfiles=resolve});
  const refresh=w.refreshModelSelector();
  w.eval('currentSessionId=visibleSessionId="blank"');
  resolveProfiles({json:async()=>({profiles,activeProfileId:'astra'})}); await refresh;
  assert.equal(label(),'请选择模型');
});
