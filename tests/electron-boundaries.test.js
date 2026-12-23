const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require('node:path').join(__dirname,'../electron-entry.js'),'utf8');
const preload=fs.readFileSync(require('node:path').join(__dirname,'../preload.js'),'utf8');

test('preload keeps the desktop bridge without an editor or Git IPC surface', () => {
  const { EventEmitter } = require('node:events');
  const ipcRenderer = new EventEmitter();
  const exposed = {}, calls = [];
  ipcRenderer.sendSync = channel => channel;
  ipcRenderer.invoke = (...args) => calls.push(args);
  const contextBridge = { exposeInMainWorld(name, api) { exposed[name] = api; } };
  vm.runInNewContext(preload, { require(name) {
    assert.equal(name, 'electron');
    return { contextBridge, ipcRenderer };
  } });
  assert.deepEqual(Object.keys(exposed), ['iexaDesktop']);
  const bridge = exposed.iexaDesktop;
  assert.equal(bridge.isDesktop, true);
  assert.equal('ide' in bridge, false);
  assert.equal('git' in bridge, false);
  assert.doesNotMatch(source + preload, /iexa:(?:ide|git):|ide-host\.cjs|installIDEHost|\bideHost\b/);
  assert.equal(bridge.initialAppearance, 'iexa:get-initial-appearance');
  assert.equal(bridge.initialWindowState, 'iexa:get-window-state');
  bridge.pickFolder(); bridge.pickPluginFolder(); bridge.pickSkillFile();
  bridge.openFile('note.txt'); bridge.windowCommand('maximize'); bridge.openDesktopLiveWindow();
  assert.deepEqual(calls, [
    ['iexa:pick-folder'], ['iexa:pick-plugin-folder'], ['iexa:pick-skill-file'],
    ['iexa:open-file', 'note.txt'], ['iexa:window-command', 'maximize'], ['iexa:desktop-live-open'],
  ]);
  const states = [];
  const unsubscribe = bridge.onWindowState(state => states.push(state));
  ipcRenderer.emit('iexa:window-state', {}, { expanded: true });
  unsubscribe();
  ipcRenderer.emit('iexa:window-state', {}, { expanded: false });
  assert.deepEqual(states, [{ expanded: true }]);
});

test('closing the main window saves state and releases owned services without a renderer handshake', () => {
  const { EventEmitter } = require('node:events');
  const app = new EventEmitter(), mainWindow = new EventEmitter(), events = [];
  app.quit = () => { events.push('quit'); app.emit('before-quit'); };
  const context = vm.createContext({
    mainWindow, app, isQuitting: false, windowStateSaveTimer: null,
    saveWindowState: () => events.push('save'),
    require(name) {
      assert.match(name, /DesktopHelperLifetime$/);
      return { closeDesktopHelpers: () => events.push('helpers') };
    },
    tray: { destroy: () => events.push('tray') },
    server: { close: () => events.push('server') },
  });
  const start = source.indexOf("  mainWindow.on('close',");
  const end = source.indexOf("  mainWindow.on('closed',", start);
  const quit = source.indexOf("app.on('before-quit',");
  assert.ok(start >= 0 && end > start && quit > end);
  vm.runInContext(source.slice(start, end) + source.slice(quit, source.indexOf('\n});', quit) + 4), context);
  mainWindow.emit('close');
  assert.deepEqual(events, ['save', 'quit', 'helpers', 'tray', 'server']);
  assert.equal(context.tray, null);
  assert.equal(context.server, null);
});
test('Electron IPC accepts only the exact privileged top-level UI frame',()=>{
  const frame={url:'http://127.0.0.1:12345/'};const contents={mainFrame:frame};const context={URL,PORT:12345,LOOPBACK_HOST:'127.0.0.1',mainWindow:{isDestroyed:()=>false,webContents:contents},desktopLiveWindow:null,petWindow:null};vm.createContext(context);
  const a=source.indexOf('function trustedSender('),b=source.indexOf('const registerHandle',a);vm.runInContext(source.slice(a,b),context);
  assert.equal(context.trustedSender({sender:contents,senderFrame:frame}),true);
  for(const url of ['http://127.0.0.1:12345/api/fs/preview/workspace/x.html','http://127.0.0.1:12345.evil.invalid/','https://example.invalid/','file:///C:/fixture.html']){frame.url=url;assert.equal(context.trustedSender({sender:contents,senderFrame:frame}),false,url);}
  frame.url='http://127.0.0.1:12345/';assert.equal(context.trustedSender({sender:contents,senderFrame:{url:frame.url}}),false,'subframe');assert.equal(context.trustedSender({sender:{mainFrame:frame},senderFrame:frame}),false,'other webContents');
});
test('Electron navigation restricts documents, new windows and external protocols',()=>{
  let navigation;const context={URL,PORT:12345,LOOPBACK_HOST:'127.0.0.1'};vm.createContext(context);const a=source.indexOf('function secureNavigation('),b=source.indexOf("ipcMain.on('iexa:get-initial-appearance'",a);vm.runInContext(source.slice(a,b),context);
  context.secureNavigation({webContents:{on:(_,handler)=>navigation=handler}},['/']);let prevented=false;navigation({preventDefault:()=>prevented=true},'http://127.0.0.1:12345/');assert.equal(prevented,false);navigation({preventDefault:()=>prevented=true},'http://127.0.0.1:12345/api/fs/raw?path=x.html');assert.equal(prevented,true);
  let handler;const opened=[];context.mainWindow={webContents:{setWindowOpenHandler:fn=>handler=fn}};context.shell={openExternal:url=>{opened.push(url);return Promise.resolve();}};
  const start=source.indexOf('mainWindow.webContents.setWindowOpenHandler('),end=source.indexOf('\n  });',start)+7;vm.runInContext(source.slice(start,end),context);
  for(const url of ['file:///C:/x.exe','javascript:alert(1)','ms-settings:','data:text/html,hi','https://user:pass@example.invalid/']) assert.equal(handler({url}).action,'deny');
  assert.equal(opened.length,0);handler({url:'https://example.invalid/'});assert.deepEqual(opened,['https://example.invalid/']);
  const child=handler({url:'http://127.0.0.1:12345/api/fs/raw?path=preview.html'});assert.equal(child.action,'allow');assert.equal(child.overrideBrowserWindowOptions.webPreferences.nodeIntegration,false);assert.equal(child.overrideBrowserWindowOptions.webPreferences.preload,undefined);assert.equal(child.overrideBrowserWindowOptions.webPreferences.sandbox,true);
});
