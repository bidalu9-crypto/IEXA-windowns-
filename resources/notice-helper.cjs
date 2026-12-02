'use strict';
// HTTP mode: display-only process, no ports and no second chat server.
const { app } = require('electron');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { connect } = require('node:net');
app.setPath('userData', path.join(app.getPath('userData'), 'notice-helper'));
const pipe = connect(process.env.IEXA_NOTICE_PIPE);
pipe.on('error', () => app.quit());
pipe.once('close', () => app.quit());
let host = null;
const queue = [];
const reply = (seq, ok) => pipe.write(JSON.stringify({ seq, ok }) + '\n');
function display() {
  if (!host) return;
  for (const notice of queue.splice(0)) {
    try { host.show(notice, seq => reply(seq, true), () => reply(notice.seq, false)); }
    catch { reply(notice.seq, false); }
  }
}
createInterface({ input: pipe }).on('line', line => {
  try {
    const value = JSON.parse(line);
    if (!['agent','natural'].includes(value.kind) || typeof value.body !== 'string' || !Number.isSafeInteger(value.seq)) return;
    if (queue.length === 5) reply(queue.shift().seq, true);
    queue.push(value); display();
  } catch { /* Ignore incomplete input on server shutdown. */ }
});
app.whenReady().then(() => { host = require('./notice-window.cjs'); display(); });
