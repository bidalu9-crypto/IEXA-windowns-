// One interactive PowerShell surface. The PTY owns input editing, line history,
// prompts and echo; route the terminal stream verbatim in both directions.
function initTerminalPanel() {
  const dialog = document.getElementById('terminalDialog');
  const host = document.getElementById('terminalOutput');
  const status = document.getElementById('terminalStatus');
  const endpoint = `${API_BASE}/api/terminal/sessions`;
  let term, fit;
  let connection = null;
  const sessions = new Map();
  const starting = new Map();
  let renderedId = '';
  let lastSeq = 0;
  let painted = Promise.resolve();
  let writes = Promise.resolve();

  function message(text = '') {
    status.textContent = text;
    status.hidden = !text;
  }

  async function request(path, body, signal) {
    const options = body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {};
    const response = await fetch(endpoint + path, { ...options, signal });
    const data = await response.json();
    if (!response.ok) {
      throw Object.assign(new Error(data.error || response.statusText), { status: response.status });
    }
    return data;
  }

  function disconnect() {
    connection?.reader.abort();
    connection = null;
  }

  function stopped(view, error) {
    if (connection !== view) return;
    disconnect();
    const detail = error ? IexaI18n.t('term.connectionError', { error: error.message || error }) + ' · ' : '';
    message(detail + IexaI18n.t('term.retry'));
  }

  // Serialize key bursts and resizes. Once accepted, bytes belong to their
  // original process, even if the user closes the card or changes projects.
  function send(view, action, body) {
    writes = writes.then(async () => {
      if (view.failed) return;
      try {
        if (action === 'resize' && view.session.cols === body.cols && view.session.rows === body.rows) return;
        await request(`/${encodeURIComponent(view.id)}/${action}`, body);
        if (action === 'resize') Object.assign(view.session, body);
      } catch (error) {
        view.failed = true;
        stopped(view, error);
      }
    });
  }

  function input(bytes) {
    if (!dialog.open) return;
    const view = connection;
    if (!view) {
      if (bytes === '\r') connect();
      return;
    }
    if (!view.ready) { view.pending.push(bytes); return; }
    send(view, 'input', { input: bytes });
  }

  function forget(view) {
    if (sessions.get(view.project)?.id === view.id) sessions.delete(view.project);
  }

  function startSession(project) {
    let pending = starting.get(project);
    if (!pending) {
      pending = request('', { shell: 'powershell', reuse: true, cols: term.cols, rows: term.rows })
        .then(({ session }) => { sessions.set(project, session); return session; })
        .finally(() => starting.delete(project));
      starting.set(project, pending);
    }
    return pending;
  }

  function resize(view, cols, rows) {
    // Compare with the last acknowledged size when this write reaches the queue.
    // A resize back to the old size must still follow any pending resize.
    send(view, 'resize', { cols, rows });
  }

  function receive(data) {
    const text = data.chunks.map(chunk => chunk.text).join('');
    lastSeq = data.lastSeq;
    // An accepted batch must finish painting before the next connection can
    // reset the screen, including when the user closes mid-write.
    if (text) painted = new Promise(resolve => term.write(text, resolve));
    return painted;
  }

  async function readOutput(view, data) {
    const { signal } = view.reader;
    while (!signal.aborted) {
      await receive(data);
      if (!data.running) {
        forget(view);
        stopped(view);
        return;
      }
      if (signal.aborted) return;
      if (!view.ready) {
        view.ready = true;
        resize(view, term.cols, term.rows);
        message();
        for (const bytes of view.pending.splice(0)) send(view, 'input', { input: bytes });
      } else if (!data.chunks.length) {
        // Older servers can return empty reads immediately during an upgrade.
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      if (signal.aborted) return;
      data = await request(`/${encodeURIComponent(view.id)}?after=${lastSeq}&wait=1`, null, signal);
    }
  }

  async function connect() {
    disconnect();
    const project = projectRoot || '';
    const view = { project, reader: new AbortController(), id: '', pending: [], failed: false, ready: false };
    connection = view;
    const active = () => connection === view && dialog.open;
    const attach = async session => {
      if (!active()) return;
      view.session = session;
      view.id = session.id;
      if (renderedId !== session.id) {
        term.reset();
        renderedId = session.id;
        lastSeq = 0;
      }
      return request(`/${encodeURIComponent(view.id)}?after=${lastSeq}`, null, view.reader.signal);
    };
    try {
      await painted;
      if (!active()) return;
      const saved = sessions.get(project);
      if (!saved || renderedId !== saved.id) {
        if (renderedId) { term.reset(); renderedId = ''; }
        message(IexaI18n.t('term.connecting'));
      } else {
        message();
      }
      let data;
      if (saved) {
        try {
          data = await attach(saved);
        } catch (error) {
          if (!active()) return;
          // A server restart invalidates the saved id. Older backends return 400.
          if (error.status !== 404 && !(error.status === 400 && error.message === '未找到终端会话。')) throw error;
          forget(view);
        }
      }
      if (!active()) return;
      if (!data) {
        message(IexaI18n.t('term.connecting'));
        data = await attach(await startSession(project));
      }
      if (active()) await readOutput(view, data);
    } catch (error) {
      if (error.status === 404) forget(view);
      stopped(view, error);
    }
  }

  function layout() {
    if (!dialog.open || !host.clientWidth || !host.clientHeight) return;
    const fontSize = Math.round(parseFloat(getComputedStyle(host).fontSize));
    if (fontSize !== term.options.fontSize) term.options.fontSize = fontSize;
    fit.fit();
  }

  function mount() {
    term = new window.Terminal({
      fontFamily: '"Cascadia Mono", Consolas, "Microsoft YaHei UI", monospace',
      fontSize: Math.round(parseFloat(getComputedStyle(host).fontSize)),
      cursorStyle: 'bar', cursorWidth: 2, cursorBlink: true,
      lineHeight: 1.25, scrollback: 5000, windowsPty: { backend: 'conpty' },
      theme: {
        background: getComputedStyle(host).getPropertyValue('--terminal-bg').trim(),
        foreground: '#d4deea', cursor: '#f2f6ff', selectionBackground: '#405873',
      },
    });
    fit = new window.FitAddon.FitAddon();
    term.loadAddon(fit);
    term.open(host);
    term.textarea.setAttribute('aria-label', 'PowerShell');
    term.onData(input);
    term.onResize(({ cols, rows }) => {
      if (connection?.id) send(connection, 'resize', { cols, rows });
    });
    term.attachCustomKeyEventHandler(event => {
      // Escape dismisses the native dialog. Let browser paste events reach
      // xterm, including multi-line paste and the system clipboard shortcut.
      if (event.key === 'Escape' && !event.isComposing) return false;
      if (event.ctrlKey && !event.altKey && event.code === 'KeyV') return false;
      if (event.type !== 'keydown' || !event.ctrlKey || event.altKey || event.code !== 'KeyC') return true;
      event.preventDefault();
      if (term.hasSelection()) {
        const selection = term.getSelection();
        writeClipboardText(selection).then(() => term.clearSelection()).catch(() => document.execCommand('copy'));
      } else if (!event.shiftKey) {
        input('\x03');
      }
      return false;
    });
    host.addEventListener('contextmenu', event => event.stopPropagation());
    host.parentElement.addEventListener('mousedown', event => {
      if (event.target === host.parentElement || event.target === host) term.focus();
    });
    new ResizeObserver(layout).observe(host);
  }

  bindWorkspaceDialog(dialog, () => {
    if (!term) mount();
    layout();
    term.focus();
    connect();
  }, disconnect);
}
