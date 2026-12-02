'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('iexaNoticeHost', {
  onNotice(callback) {
    if (typeof callback !== 'function') return;
    ipcRenderer.on('iexa:notice', (_event, notice) => callback(notice));
    ipcRenderer.send('iexa:notice-ready');
  },
  hide(seq) { if (Number.isSafeInteger(seq)) ipcRenderer.send('iexa:notice-hide', seq); },
});
