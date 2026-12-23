const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launchPage, client } = require('../tests/helpers/browser-page');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iexa-startup-debug-'));
  process.env.IEXA_WORKSPACE = path.join(dir, 'workspace');
  const backend = require('../dist/main/server');
  const server = await backend.startServer(0, false);
  const credentials = backend.getServerCredentials(server);
  const page = await launchPage();
  const cdp = client(page.socket);
  const logs = [];
  for (const method of ['Runtime.exceptionThrown', 'Log.entryAdded']) {
    page.socket.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      if (message.method === method) logs.push({ method, value: message.params });
    });
  }
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Page.enable');
  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/#login=${credentials.loginCode}` });
  await new Promise(resolve => setTimeout(resolve, 9000));
  const result = await cdp.send('Runtime.evaluate', {
    expression: `JSON.stringify({
      body: document.body?.className,
      boot: typeof appBootState !== 'undefined' ? appBootState : 'unavailable',
      currentSessionId: typeof currentSessionId !== 'undefined' ? currentSessionId : 'unavailable',
      visibleSessionId: typeof visibleSessionId !== 'undefined' ? visibleSessionId : 'unavailable',
      sessions: typeof sessionsCache !== 'undefined' ? sessionsCache.length : -1,
      chatView: (() => { const e=document.getElementById('view-chat'); const r=e?.getBoundingClientRect(); return {active:e?.className, width:r?.width, height:r?.height}; })(),
      chatMessages: document.getElementById('chatMessages')?.innerText?.slice(0,120),
      modelSelectorMenu: (() => { const e=document.getElementById('modelSelectorMenu'); const r=e?.getBoundingClientRect(); return {display:e?.style.display, width:r?.width, height:r?.height}; })(),
      dragShield: (() => { const e=document.querySelector('.panel-drag-shield'); return e && {hidden:e.hidden, display:getComputedStyle(e).display}; })(),
    })`, returnByValue: true,
  });
  console.log('STATE', result.result?.result?.value);
  console.log('LOGS', JSON.stringify(logs, null, 2));
  await page.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
})().catch(error => { console.error(error); process.exitCode = 1; });
