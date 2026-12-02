'use strict';
const { BrowserWindow, ipcMain, screen } = require('electron');
const path = require('node:path');
const page = path.join(__dirname, '../src/renderer/notice.html');
const queue = [];
let win = null, ready = false, latestSeq = null;

ipcMain.on('iexa:notice-ready', event => {
  if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return;
  ready = true; deliver();
});
ipcMain.on('iexa:notice-hide', (event, seq) => {
  if (win && event.sender === win.webContents && latestSeq === seq && !queue.length) {
    win.hide(); latestSeq = null;
  }
});
function deliver() {
  if (!ready || !queue.length || !win) return;
  const box = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const width = Math.min(404, box.width), height = Math.min(560, box.height);
  win.setBounds({ x: box.x + box.width - width, y: box.y, width, height });
  while (queue.length) {
    const { notice, onShown } = queue[0];
    win.webContents.send('iexa:notice', notice);
    queue.shift(); onShown?.(notice.seq);
  }
  win.showInactive();
}
function show(notice, onShown, onFailure) {
  if (queue.length === 5) { const old = queue.shift(); old.onShown?.(old.notice.seq); } // superseded, no page retry
  queue.push({ notice, onShown, onFailure }); latestSeq = notice.seq;
  if (win) { deliver(); return; }
  ready = false;
  const w = new BrowserWindow({ title: 'iExA', width: 404, height: 560, show: false, frame: false,
    transparent: true, backgroundColor: '#00000000', hasShadow: false, skipTaskbar: true,
    resizable: false, movable: false, focusable: false, alwaysOnTop: true,
    webPreferences: { preload: path.join(__dirname, 'notice-preload.cjs'), sandbox: true,
      contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, partition: 'iexa-notice' } });
  win = w;
  w.setIgnoreMouseEvents(true);
  w.setAlwaysOnTop(true, 'pop-up-menu');
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', event => event.preventDefault());
  w.on('closed', () => {
    if (win !== w) return;
    win = latestSeq = null; ready = false;
    for (const item of queue.splice(0)) item.onFailure?.();
  });
  const dispose = () => { if (!w.isDestroyed()) w.destroy(); };
  w.webContents.once('render-process-gone', dispose);
  w.loadFile(page).catch(dispose);
}
module.exports = { show };
