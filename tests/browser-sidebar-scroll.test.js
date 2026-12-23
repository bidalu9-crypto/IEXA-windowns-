// Pinned navigation, one conversation scroller, and inline settings shortcuts.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

const browser = process.env.IEXA_TEST_BROWSER || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find((file) => fs.existsSync(file));

const TITLES = Array.from({ length: 14 }, (_, index) => `会话 ${index + 1}`);

function seedWorkspace(dir) {
  const workspace = path.join(dir, 'workspace');
  fs.mkdirSync(workspace, { recursive: true });
  const now = Date.now();
  fs.writeFileSync(path.join(workspace, '.iexa-sessions.json'), JSON.stringify({
    activeSessionId: 'sess_1',
    sessions: TITLES.map((title, index) => ({
      id: `sess_${index + 1}`,
      title,
      titleSource: 'manual',
      created: now - index * 1000,
      updated: now - index * 1000,
      messageCount: 0,
      projectRoot: 'E:\\IEXA-WIN',
      projectName: 'IEXA-WIN',
      pinned: false,
    })),
  }));
  return workspace;
}

test('real browser: sidebar scrolls as one block, 更多 keeps its own window', { skip: !browser, timeout: 90000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iexa-sidebar-scroll-'));
  process.env.IEXA_WORKSPACE = seedWorkspace(dir);
  const backend = require('../dist/main/server');
  const server = await backend.startServer(0, false);
  const port = server.address().port;
  const code = backend.getServerCredentials(server).loginCode;

  const proc = spawn(browser, [
    '--headless=new',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=0',
    `--user-data-dir=${path.join(dir, 'profile')}`,
    'about:blank',
  ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });

  let socket;
  const exited = once(proc, 'exit');
  t.after(async () => {
    if (socket) { try { socket.close(); } catch { /* closed */ } }
    if (proc.exitCode === null) proc.kill();
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 1500))]);
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch { /* windows lock */ }
  });

  const wsUrl = await new Promise((resolve, reject) => {
    let log = '';
    const timeout = setTimeout(() => reject(new Error('browser startup timeout')), 12000);
    proc.stderr.on('data', (chunk) => {
      log += chunk;
      const match = log.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) { clearTimeout(timeout); resolve(match[1]); }
    });
    proc.once('error', reject);
  });
  const endpoint = new URL(wsUrl);
  const pages = await fetch(`http://${endpoint.host}/json`).then((response) => response.json());
  socket = new WebSocket(pages.find((page) => page.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });

  let sequence = 0;
  const waiting = new Map();
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    const entry = waiting.get(message.id);
    if (entry) { clearTimeout(entry.timer); waiting.delete(message.id); entry.resolve(message); }
  };
  function cdp(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => { waiting.delete(id); reject(new Error('CDP timeout ' + method)); }, 8000);
      waiting.set(id, { resolve, timer });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const result = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.result?.exceptionDetails) throw new Error(JSON.stringify(result.result.exceptionDetails).slice(0, 800));
    return result.result?.result?.value;
  }
  async function wait(expression) {
    for (let index = 0; index < 100; index++) {
      if (await evaluate(expression)) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('UI condition timeout: ' + expression);
  }
  const wheel = (point, deltaY) => cdp('Input.dispatchMouseEvent', {
    type: 'mouseWheel', x: point.x, y: point.y, deltaX: 0, deltaY, pointerType: 'mouse',
  });
  const centerOf = (selector) => evaluate(`(() => {
    const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`);

  await cdp('Runtime.enable');
  await cdp('Page.enable');
  // 720px tall: the shape a non-maximised window has, which is where the old
  // split scroller was worst.
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1400, height: 720, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: `http://127.0.0.1:${port}/#login=${code}` });
  await wait("document.body && document.body.dataset.mobileClient === 'desktop'");
  await wait(`document.querySelectorAll('.session-item').length === ${TITLES.length}`);

  const box = (selector) => `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    const style = getComputedStyle(el);
    return { top: el.scrollTop, height: el.scrollHeight, client: el.clientHeight, width: el.scrollWidth, clientWidth: el.clientWidth, overflowY: style.overflowY };
  })()`;

  const shell = await evaluate(box('#sidebarScroll'));
  assert.equal(shell.overflowY, 'auto', 'the whole column is the scroller');
  assert.ok(shell.height > shell.client + 8, 'fourteen sessions overflow one scroller');
  assert.ok(shell.width <= shell.clientWidth + 1, 'no sideways overflow');

  // Nav and list are ordinary flow: neither keeps a scrollbar of its own.
  for (const selector of ['.sidebar-nav', '.sessions-list']) {
    const part = await evaluate(box(selector));
    assert.equal(part.overflowY, 'visible', `${selector} is not a second scroller`);
    assert.ok(part.height <= part.client + 1, `${selector} never scrolls internally`);
  }

  // Structure: the new-chat button and the list live in the scroller; the footer
  // stays pinned outside it.
  assert.equal(await evaluate("document.getElementById('shellNewThread').parentElement.id"), 'sidebarScroll');
  assert.equal(await evaluate("document.querySelector('.sidebar-footer').parentElement.id"), 'sidebar');

  const listBefore = (await evaluate(box('.sessions-list'))).client;

  const capture = async (name) => {
    if (!process.env.IEXA_SIDEBAR_SNAPSHOTS) return;
    const shot = await cdp('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(process.env.IEXA_SIDEBAR_SNAPSHOTS, name + '.png'), Buffer.from(shot.result.data, 'base64'));
  };
  await evaluate("document.documentElement.dataset.motion='full';document.documentElement.dataset.theme='dark';true");
  assert.equal(await evaluate("document.querySelector('.sidebar-primary > :nth-child(2)').dataset.view"), 'settings');
  assert.equal(await evaluate("!!document.querySelector('.sidebar-primary [data-sidebar-view=scheduled]')"), false);
  assert.equal(await evaluate(`(() => {
    const root = document.documentElement, glass = root.dataset.glass;
    root.dataset.glass = 'on';
    const gradient = getComputedStyle(document.getElementById('sidebar'), '::after').backgroundImage;
    if (glass === undefined) delete root.dataset.glass;
    else root.dataset.glass = glass;
    return gradient;
  })()`), 'none');
  for (const id of ['sidebarMore', 'sidebarMode']) {
    await evaluate(`document.getElementById('${id}Toggle').click()`);
    await wait(`+document.getElementById('${id}').style.opacity > 0`);
    await evaluate(`document.getElementById('${id}Toggle').click();document.getElementById('${id}Toggle').click()`);
    await wait(`document.getElementById('${id}').style.opacity === '1' && !document.getElementById('${id}').inert`);
    await evaluate(`document.getElementById('${id}Toggle').click()`);
    await wait(`document.getElementById('${id}').hidden`);
  }
  await evaluate("document.getElementById('sidebarSettingsToggle').click()");
  await wait("document.getElementById('sidebarSettings').style.opacity === '1'");
  const menu = await evaluate(`(() => {
    const menu = document.getElementById('sidebarSettings'), rect = menu.getBoundingClientRect();
    return { left:rect.left, bottom:rect.bottom, top:rect.top, right:rect.right,
      sidebar:document.getElementById('sidebar').getBoundingClientRect().right,
      rail:document.querySelector('.sidebar-nav').getBoundingClientRect().right,
      routes:[...menu.querySelectorAll('button')].map(button=>button.dataset.view || button.dataset.sidebarView),
      visible:document.elementFromPoint(rect.left + 15, rect.top + 16)?.closest('.sidebar-popover')?.id };
  })()`);
  assert.equal(menu.visible, 'sidebarSettings', JSON.stringify(menu));
  assert.ok(menu.left >= menu.rail - 1 && menu.right <= menu.sidebar && menu.top >= 0 && menu.bottom < 720);
  assert.deepEqual(menu.routes.slice(0, 2), ['scheduled', 'appearance']);
  assert.ok(!menu.routes.includes('settings'));
  assert.equal(await evaluate("document.querySelector('.view.active').id"), 'view-chat');
  await capture('IEXA-settings');
  const limits = await evaluate(`(() => {
    const drawer = document.getElementById('sidebar');
    const menu = document.getElementById('sidebarSettings');
    return [460, 180].map(width => {
      IexaPanelWidths.set(width);
      const r = menu.getBoundingClientRect();
      const fits = menu.scrollWidth <= menu.clientWidth + 1 && r.right <= drawer.getBoundingClientRect().right &&
        r.left >= drawer.querySelector('.sidebar-nav').getBoundingClientRect().right - 1;
      return [drawer.offsetWidth, fits];
    });
  })()`);
  assert.deepEqual(limits, [[420, true], [315, true]], 'the menu fits at both desktop width limits');
  await cdp('Input.dispatchKeyEvent', { type:'keyDown',key:'Escape',code:'Escape' });
  await wait("document.getElementById('sidebarSettings').hidden");
  assert.equal(await evaluate("document.activeElement.id"), 'sidebarSettingsToggle');
  await evaluate("document.querySelector('.sidebar-primary [data-view=settings]').click()");
  await wait("document.querySelector('.view.active').id === 'view-settings'");
  assert.equal(await evaluate("!!document.querySelector('.sidebar-primary [data-view=settings].active') && !document.getElementById('sidebarSettingsToggle').classList.contains('is-current')"), true);
  await evaluate("document.getElementById('sidebarSettingsToggle').click();document.querySelector('#sidebarSettings [data-sidebar-view=scheduled]').click()");
  await wait("document.querySelector('.view.active').id === 'view-scheduled' && document.getElementById('sidebarSettings').hidden");
  assert.equal(await evaluate("document.getElementById('sidebarSettingsToggle').classList.contains('is-current')"), true);
  await evaluate("document.getElementById('sidebarSettingsToggle').click();document.querySelector('#sidebarSettings [data-sidebar-view=appearance]').click()");
  await wait("document.querySelector('.view.active').id === 'view-appearance' && document.getElementById('sidebarSettings').hidden");
  await evaluate("document.getElementById('settingsHomeBtn').click()");
  await wait("document.getElementById('view-settings-home').classList.contains('active')");
  assert.equal((await evaluate(box('.sessions-list'))).client, listBefore);
  assert.equal(await evaluate("document.querySelectorAll('.sidebar-nav details').length"), 0);
  assert.ok(await evaluate("document.getElementById('shellNewThread').offsetHeight >= 34"));
  const bars = await evaluate(`(() => {
    const outer = document.getElementById('sidebarScroll'), row = document.querySelector('.session-item');
    const width = outer.offsetWidth - outer.clientWidth;
    return {width, gap: outer.getBoundingClientRect().right - width - row.getBoundingClientRect().right};
  })()`);
  assert.ok(bars.width >= 9 && bars.gap >= 5);
  const routes = await evaluate("Array.from(document.querySelectorAll('#view-settings-home .nav-btn'), b => b.dataset.view)");
  assert.equal(routes.length, 12);
  for (const route of routes) {
    await evaluate(`document.querySelector('#view-settings-home [data-view="${route}"]').click()`);
    await wait(`document.querySelector('.view.active').id === 'view-${route}'`);
    await evaluate("document.getElementById('settingsHomeBtn').click()");
    await wait("document.querySelector('.view.active').id === 'view-settings-home'");
  }
  await wheel(await centerOf('.sidebar-primary'), 240);
  await wait("document.getElementById('sidebarScroll').scrollTop > 0");
  await evaluate(`document.querySelector('.nav-btn[data-view=chat]').click();document.getElementById('sidebarScroll').scrollTop=0;
    clearChat();addMessage('user','检查一下项目结构和测试结果');setProcessing(true);
    handleToolStart('ex1','shell_execute');handleToolComplete('ex1','shell_execute',{command:'Get-Location; Get-ChildItem -Name'});
    handleToolResult('ex1','E:/IEXA',true,null,null,null,null,null,'completed',620);
    IexaPlanDock.setTodos(currentSessionId,[{content:'读取项目结构',status:'completed'},{content:'检查组件测试',status:'in_progress'},{content:'整理检查结果',status:'pending'}]);
    showWaitingIndicator('analyzing');true`);
  await wait("!document.querySelector('.tool-heading.is-revealing')");
  await evaluate(`sessionsCache = ['优化对话交互体验','小尺寸窗口适配','梳理消息渲染流程','配置开发环境','整理项目文档']
      .map((title,index)=>({...sessionsCache[index],title,projectRoot:index===2||index===3?'E:/IEXA':'',projectName:'IEXA'}));
    renderSessionList();true`);
  await capture('IEXA-chat');
  assert.ok(await evaluate("document.getElementById('stopBtn').offsetWidth > 0"));
  await evaluate("document.querySelector('.recent-group button').click()");
  await wait("document.querySelector('.recent-group .group-fold').offsetHeight === 0");
  assert.equal(await evaluate("document.querySelector('.recent-group .group-fold').inert"), true);
  await evaluate("document.querySelector('.recent-group button').click();document.getElementById('leftPanelToggle').click();true");
  await wait("document.getElementById('sidebar').getBoundingClientRect().right <= 1");
  await evaluate("document.getElementById('leftPanelToggle').click()");
  await wait("document.getElementById('sidebar').getBoundingClientRect().left >= -1");
  await evaluate("document.documentElement.dataset.motion='reduced';document.documentElement.dataset.theme='light';true");
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 720, deviceScaleFactor: 1, mobile: true });
  await evaluate("document.getElementById('mobileMenuBtn').click();document.getElementById('sidebarSettingsToggle').click()");
  const narrow = await evaluate(`(() => {
    const menu = document.getElementById('sidebarSettings');
    const r = menu.getBoundingClientRect();
    return { visible: !!r.width && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight,
      opacity: menu.style.opacity, scroll:menu.scrollWidth, width:menu.clientWidth };
  })()`);
  assert.equal(narrow.opacity, '1');
  assert.ok(narrow.visible && narrow.scroll <= narrow.width + 1, JSON.stringify(narrow));
  await capture('IEXA-mobile');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 320, height: 720, deviceScaleFactor: 1, mobile: true });
  assert.equal(await evaluate("document.getElementById('sidebar').offsetWidth"), 282, 'the drawer keeps its 88vw width below the desktop minimum');
});
