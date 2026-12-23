'use strict';
// The project card and the current chat session have independent lifetimes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { JSDOM } = require('jsdom');
const renderer = path.resolve(__dirname, '../src/renderer');
const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
function functions(file, names) { const source=fs.readFileSync(path.join(renderer,'services',file+'.js'),'utf8'),tree=ts.createSourceFile(file+'.js',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);return tree.statements.filter(node=>ts.isFunctionDeclaration(node)&&names.includes(node.name?.text)).map(node=>node.getText(tree)).join('\n'); }
function fixture(t,options={}) {
  const dom=new JSDOM(fs.readFileSync(path.join(renderer,'index.html'),'utf8'),{url:'http://localhost/',runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window,context=dom.getInternalVMContext(),run=code=>vm.runInContext(code,context);
  const projects=[{id:'project-a',root:'C:/projects/a',name:'A'},{id:'project-b',root:'C:/projects/b',name:'B'}],requests=[],errors=[],sessions=[{id:'session-a',projectRoot:projects[0].root,updated:1},{id:'session-b',projectRoot:projects[1].root,updated:2},{id:'unbound',projectRoot:null,updated:3}];
  let main=options.initial===null?null:projects[options.initial??0];
  w.ResizeObserver=class{observe(){}disconnect(){}};w.IexaI18n={t:key=>key,getLocale:()=> 'zh-CN',onLocaleChange(){}};w.IexaDialogs={confirm:async()=>true,prompt:async()=>null};w.escapeHtml=value=>String(value);w.uiIcon=()=>'';w.API_BASE='';w.sessionsCache=sessions;w.renderSessionList=()=>{};w.addError=value=>errors.push(value);w.syncHeroWorkspace=()=>{};w.loadTerminalSessions=async()=>{};w.selectTerminalSession=()=>{};
  w.console={...console,error:(...args)=>errors.push(args.join(' '))};
  const response=data=>({ok:true,json:async()=>data});
  w.fetch=async(route,init)=>{
    requests.push({route,init});
    if(route==='/api/project'&&init?.method==='POST'){const root=JSON.parse(init.body).root;if(options.post)await options.post(root);main=projects.find(project=>project.root===root)||null;return response({root:main?.root||null,name:main?.name||null,recent:projects.map(project=>({root:project.root,name:project.name}))});}
    if(route==='/api/project/clear'){main=null;return response({ok:true});}
    if(route==='/api/project')return response({root:main?.root||null,name:main?.name||null,recent:[]});
    if(route.startsWith('/api/fs/list')){const captured=main;if(options.filesList)await options.filesList(captured);return response({root:captured?.root||null,name:captured?.name||null,path:'.',entries:[],empty:!captured});}
    const activate=route.match(/^\/api\/sessions\/([^/]+)\/activate$/);if(activate)return response({project:{root:main?.root||null,name:main?.name||null,recent:[]}});
    throw Error('Unexpected fixture request '+route);
  };
  w.currentSessionId='session-a';w.visibleSessionId='session-a';w.activatedSessionId='session-a';w.sessionViewEpoch=0;w.sessionActivationQueue=Promise.resolve();w.sessionRuntimes=new Map(sessions.map(session=>[session.id,{historyReady:true,isProcessing:false,promptQueue:[]} ]));w.pendingStreamUpdates=new Map();
  for(const name of ['snapshotActiveSessionRuntime','mountSessionRuntime','scrollHistoryToLatest','syncActiveSessionUI','syncSubAgentView','setProcessing','showWelcome'])w[name]=()=>{};
  w.refreshGoalBanner=async()=>{};w.refreshModelSelector=async()=>{};w.runtimeForSession=id=>w.sessionRuntimes.get(id);w.createSession=async()=>{};
  run(fs.readFileSync(path.join(renderer,'services/FilesPanel.js'),'utf8'));
  run(functions('SessionList',['activateCachedSession','switchSession']));
  t.after(()=>{w.dispatchEvent(new w.Event('pagehide'));w.close();});
  return {w,run,projects,errors,mainRoot:()=>run('projectRoot')};
}

test('project selection and composer draft survive cached conversation activation',async t=>{
  const f=fixture(t);
  await f.run('loadProjectState()');
  const input=f.w.document.getElementById('chatInput');
  input.value='KEEP_COMPOSER_DRAFT';
  await f.run('openProjectPath("C:/projects/b")');
  for(const id of ['session-b','session-a','unbound']) {
    await f.run('switchSession('+JSON.stringify(id)+')');
    await f.run('sessionActivationQueue');
    assert.equal(f.mainRoot(),f.projects[1].root);
    assert.equal(input.value,'KEEP_COMPOSER_DRAFT');
  }
  await f.run('closeProject()');
  assert.equal(f.mainRoot(),null);
  assert.equal(input.value,'KEEP_COMPOSER_DRAFT');
  assert.deepEqual(f.errors,[]);
});

test('a late main file-list response cannot restore project A after project B becomes current',async t=>{
  const wait=deferred();let delayed=false;
  const f=fixture(t,{filesList:main=>delayed&&main?.id==='project-a'?wait.promise:undefined});
  await f.run('loadProjectState()');delayed=true;
  const older=f.run('loadFilesList(".",true)');await tick();
  await f.run('openProjectPath("C:/projects/b")');
  wait.resolve();await older;
  assert.equal(f.mainRoot(),f.projects[1].root);
  assert.equal(f.w.document.getElementById('filesPanelTitle').textContent,'B');
});
