// =============================================================================
// Project files panel
//
// Project navigation, search and read-only previews share one modal card.
//
// Classic script, extracted verbatim from app.js. Top-level declarations land
// in the global lexical environment, so app.js and the other services keep
// calling these by bare name. index.html fixes the load order; nothing here
// touches the DOM at load time.
// =============================================================================
let projectRoot = null;
let projectName = null;
let projectRecent = [];
let filesCurrentPath = '.';
let filesSelectedPath = '';
let filesPollTimer = null;
let filesLastSig = '';
let filesListEpoch = 0;
let filePreviewEpoch = 0;
let workspaceSearchTimer = null;
let workspaceSearchEpoch = 0;
let projectOpenEpoch = 0;
let projectMutationQueue = Promise.resolve();

function formatFileSize(n) {
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / (1024 * 1024)).toFixed(1) + ' MB';
}

// Native dialogs keep focus in the active card and out of the transcript.
function bindWorkspaceDialog(dialog, onOpen, onClose) {
  const open = () => {
    if (dialog.open || document.body.dataset.mobileCapability === 'chat') return;
    dialog.showModal();
    onOpen();
  };
  document.querySelectorAll('button[aria-controls="' + dialog.id + '"]').forEach(button => {
    button.addEventListener('click', open);
  });
  dialog.querySelector('.workspace-close').addEventListener('click', () => dialog.close());
  let backdrop = false;
  dialog.addEventListener('pointerdown', event => { backdrop = event.target === dialog; });
  dialog.addEventListener('click', event => {
    if (backdrop && event.target === dialog) dialog.close();
    backdrop = false;
  });
  dialog.addEventListener('keydown', event => event.stopPropagation());
  dialog.addEventListener('close', () => { if (!dialog.open) onClose(); });
}

function updateProjectSearch(reset = false) {
  const input = document.getElementById('workspaceSearchInput');
  const results = document.getElementById('workspaceSearchResults');
  if (!input || !results) return;
  clearTimeout(workspaceSearchTimer);
  ++workspaceSearchEpoch;
  if (reset || !projectRoot) input.value = '';
  input.disabled = !projectRoot;
  const query = input.value.trim();
  document.getElementById('filesList').hidden = !!query;
  document.getElementById('filesCrumb').hidden = !!query;
  results.hidden = !query;
  results.replaceChildren();
  if (query) {
    workspaceSearchTimer = setTimeout(() => searchWorkspaceText(query), 200);
  }
}

async function searchWorkspaceText(query) {
  const resultsHost = document.getElementById('workspaceSearchResults');
  if (!resultsHost) return;
  const trimmed = String(query || '').trim();
  const epoch = ++workspaceSearchEpoch;
  if (!projectRoot) {
    resultsHost.innerHTML = '<div class="workbench-empty">' + IexaI18n.t('files.openFirst') + '</div>';
    return;
  }
  if (trimmed.length < 2) {
    resultsHost.innerHTML = '<div class="workbench-empty">' + IexaI18n.t('search.minChars') + '</div>';
    return;
  }
  resultsHost.innerHTML = '<div class="workbench-empty">' + IexaI18n.t('search.searching') + '</div>';
  try {
    const response = await fetch(`${API_BASE}/api/fs/search?q=${encodeURIComponent(trimmed)}&limit=100`);
    const data = await response.json();
    if (epoch !== workspaceSearchEpoch) return;
    if (!response.ok) throw new Error(data.error || IexaI18n.t('search.failed'));
    const results = data.results || [];
    if (!results.length) {
      resultsHost.innerHTML = '<div class="workbench-empty">' + IexaI18n.t('search.noResults') + '</div>';
      return;
    }
    resultsHost.innerHTML = results.map((result) => `<button type="button" class="workspace-search-result" data-line="${Number(result.line)}" data-path="${escapeHtml(result.path)}" title="${escapeHtml(result.path)}:${result.line}"><span class="workspace-search-path">${escapeHtml(result.path)}:${result.line}:${result.column}</span><span class="workspace-search-preview">${escapeHtml(result.preview)}</span></button>`).join('');
    resultsHost.querySelectorAll('.workspace-search-result').forEach((button) => {
      button.addEventListener('click', async () => {
        const target = button.dataset.path;
        if (!target) return;
        await openFilePreview(target, Number(button.dataset.line));
      });
    });
  } catch (error) {
    if (epoch === workspaceSearchEpoch) resultsHost.innerHTML = `<div class="workbench-empty">${escapeHtml(error.message || String(error))}</div>`;
  }
}

function fileIcon(entry) {
  if (window.IexaProjectFileIcons) {
    const asset = window.IexaProjectFileIcons.resolve(entry.name || entry.path || '', { directory: entry.type === 'dir' });
    return `<img class="project-file-icon" src="vendor/file-icons/${asset}.svg" alt="" aria-hidden="true" draggable="false" width="16" height="16">`;
  }
  const name = String(entry.name || '').toLowerCase();
  const ext = name.includes('.') ? name.split('.').pop() : '';
  const icon = (kind, label) => {
    const codeKinds = new Set(['javascript', 'typescript', 'react', 'python', 'html', 'css', 'sass', 'json', 'yaml', 'xml', 'config', 'c', 'cpp', 'java', 'go', 'rust', 'php', 'ruby']);
    const symbol = entry.type === 'dir' ? 'folder' : codeKinds.has(kind) ? 'code'
      : ['shell', 'terminal', 'powershell'].includes(kind) ? 'terminal' : kind === 'archive' ? 'box' : 'file';
    return `<span class="file-type-icon file-type-icon-${kind} ${entry.type === 'dir' ? 'is-folder' : 'is-file'}" role="img" aria-label="${label}" title="${label}"><svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><use href="#ui-${symbol}"/></svg></span>`;
  };

  if (entry.type === 'dir') {
    const folders = {
      '.git': ['git-folder', IexaI18n.t('filetype.git'), '◆'], '.github': ['github-folder', IexaI18n.t('filetype.github'), '◆'],
      'node_modules': ['node-folder', IexaI18n.t('filetype.nodeModules'), '⬡'], 'src': ['source-folder', IexaI18n.t('filetype.source'), '‹›'],
      'dist': ['build-folder', IexaI18n.t('filetype.buildOutput'), '▣'], 'build': ['build-folder', IexaI18n.t('filetype.buildDir'), '▣'],
      'out': ['build-folder', IexaI18n.t('filetype.distDir'), '▣'], 'public': ['assets-folder', IexaI18n.t('filetype.public'), '◈'],
      'assets': ['assets-folder', IexaI18n.t('filetype.assets'), '◈'], 'images': ['assets-folder', IexaI18n.t('filetype.images'), '◈'],
      'workspace': ['workspace-folder', IexaI18n.t('tool.meta.workspace'), '⌘'], 'scripts': ['scripts-folder', IexaI18n.t('filetype.scripts'), '>_'],
      'test': ['test-folder', IexaI18n.t('filetype.tests'), 'T'], 'tests': ['test-folder', IexaI18n.t('filetype.tests'), 'T'],
    };
    const found = folders[name] || ['folder', IexaI18n.t('filetype.folder'), ''];
    return icon(found[0], found[1], found[2]);
  }

  const byName = {
    '.gitignore': ['git', IexaI18n.t('filetype.gitignore'), '◆'], '.gitattributes': ['git', IexaI18n.t('filetype.gitattributes'), '◆'],
    'package.json': ['npm', IexaI18n.t('filetype.npmConfig'), 'NPM'], 'package-lock.json': ['npm', IexaI18n.t('filetype.npmLock'), 'NPM'],
    'tsconfig.json': ['typescript', IexaI18n.t('filetype.tsConfig'), 'TS'], 'readme.md': ['markdown', IexaI18n.t('filetype.markdown'), 'M↓'],
    'license': ['license', IexaI18n.t('filetype.license'), '§'], 'dockerfile': ['docker', IexaI18n.t('filetype.docker'), '▣'],
    '.env': ['env', IexaI18n.t('filetype.env'), 'E'], '.env.local': ['env', IexaI18n.t('filetype.env'), 'E'],
  };
  const byExt = {
    js: ['javascript', 'JavaScript', 'JS'], mjs: ['javascript', 'JavaScript', 'JS'], cjs: ['javascript', 'JavaScript', 'JS'],
    ts: ['typescript', 'TypeScript', 'TS'], tsx: ['react', IexaI18n.t('filetype.tsx'), 'R'], jsx: ['react', IexaI18n.t('filetype.jsx'), 'R'],
    py: ['python', 'Python', 'Py'], json: ['json', 'JSON', '{}'], md: ['markdown', 'Markdown', 'M↓'], mdx: ['markdown', 'Markdown', 'M↓'],
    html: ['html', 'HTML', '5'], htm: ['html', 'HTML', '5'], css: ['css', 'CSS', '#'], scss: ['sass', 'SCSS', 'S'], sass: ['sass', 'Sass', 'S'], less: ['sass', 'Less', 'L'],
    yml: ['yaml', 'YAML', 'Y'], yaml: ['yaml', 'YAML', 'Y'], xml: ['xml', 'XML', 'XML'], toml: ['config', 'TOML', 'CFG'], ini: ['config', 'INI', 'CFG'], conf: ['config', IexaI18n.t('filetype.config'), 'CFG'],
    sh: ['shell', IexaI18n.t('filetype.sh'), '>_'], bash: ['shell', IexaI18n.t('filetype.bash'), '>_'], zsh: ['shell', IexaI18n.t('filetype.zsh'), '>_'], bat: ['terminal', IexaI18n.t('filetype.bat'), '>_'], cmd: ['terminal', IexaI18n.t('filetype.cmd'), '>_'], ps1: ['powershell', IexaI18n.t('filetype.ps1'), 'PS'],
    png: ['image', IexaI18n.t('filetype.png'), '▧'], jpg: ['image', IexaI18n.t('filetype.jpg'), '▧'], jpeg: ['image', IexaI18n.t('filetype.jpeg'), '▧'], gif: ['image', IexaI18n.t('filetype.gif'), '▧'], webp: ['image', IexaI18n.t('filetype.webp'), '▧'], svg: ['image', IexaI18n.t('filetype.svg'), '▧'], ico: ['image', IexaI18n.t('filetype.icon'), '▧'],
    txt: ['text', IexaI18n.t('filetype.text'), '≡'], log: ['log', IexaI18n.t('filetype.log'), '≡'], csv: ['table', IexaI18n.t('filetype.csv'), '▦'], xlsx: ['table', IexaI18n.t('filetype.excel'), '▦'],
    zip: ['archive', IexaI18n.t('filetype.archive'), '▤'], rar: ['archive', IexaI18n.t('filetype.archive'), '▤'], '7z': ['archive', IexaI18n.t('filetype.archive'), '▤'],
    patch: ['diff', IexaI18n.t('filetype.patch'), '±'], diff: ['diff', IexaI18n.t('filetype.diff'), '±'],
    c: ['c', IexaI18n.t('filetype.c'), 'C'], h: ['c', IexaI18n.t('filetype.h'), 'H'], cpp: ['cpp', IexaI18n.t('filetype.cpp'), 'C+'], hpp: ['cpp', IexaI18n.t('filetype.hpp'), 'H+'],
    java: ['java', 'Java', 'J'], go: ['go', 'Go', 'Go'], rs: ['rust', 'Rust', 'R'], php: ['php', 'PHP', 'PHP'], rb: ['ruby', 'Ruby', 'Rb'],
  };
  const found = byName[name] || byExt[ext] || ['file', IexaI18n.t('filetype.file'), ''];
  return icon(found[0], found[1], found[2]);
}

function showFilesEmpty(recent) {
  const list = document.getElementById('filesList');
  const crumb = document.getElementById('filesCrumb');
  const title = document.getElementById('filesPanelTitle');
  const refreshBtn = document.getElementById('filesRefreshBtn');
  const closeProj = document.getElementById('filesCloseProjectBtn');
  closeFilePreview();
  updateProjectSearch(true);
  if (title) {
    title.dataset.i18n = 'ui.43';
    title.textContent = IexaI18n.t('ui.43');
    title.removeAttribute('title');
    title.removeAttribute('aria-label');
  }
  if (crumb) { crumb.style.display = 'none'; crumb.innerHTML = ''; }
  if (refreshBtn) refreshBtn.style.display = 'none';
  if (closeProj) closeProj.style.display = 'none';
  if (!list) return;

  let recentHtml = '';
  const items = recent || projectRecent || [];
  if (items.length) {
    recentHtml = `<div class="files-recent"><div class="files-recent-label">${IexaI18n.t('files.recent')}</div>` +
      items.map((r) => {
        const p = typeof r === 'string' ? r : r.path;
        const n = typeof r === 'string' ? (r.split(/[/\\]/).pop() || r) : (r.name || r.path);
        return `<div class="files-recent-row">` +
          `<button type="button" class="files-recent-item" data-root="${escapeHtml(p)}" title="${escapeHtml(p)}">${escapeHtml(n)}</button>` +
          `<button type="button" class="files-recent-remove" data-root="${escapeHtml(p)}" data-name="${escapeHtml(n)}" title="${IexaI18n.t('files.removeRecent')}" aria-label="${IexaI18n.t('files.removeRecent')}">${uiIcon('close')}</button>` +
          `</div>`;
      }).join('') + `</div>`;
  }

  list.innerHTML = `
    <div class="files-empty-state" id="filesEmptyState">
      <div class="files-empty-icon">${uiIcon('folder')}</div>
      <p>${IexaI18n.t('files.noProject')}</p>
      <p class="files-empty-hint">${IexaI18n.t('files.emptyHint')}</p>
      <button type="button" class="btn-primary btn-sm" id="filesOpenBtnMain">${IexaI18n.t('ui.6')}</button>
      ${recentHtml}
    </div>
  `;
  const mainOpen = document.getElementById('filesOpenBtnMain');
  if (mainOpen) mainOpen.addEventListener('click', openProjectPicker);
  list.querySelectorAll('.files-recent-item').forEach((btn) => {
    btn.addEventListener('click', () => openProjectPath(btn.dataset.root));
  });
  list.querySelectorAll('.files-recent-remove').forEach((btn) => {
    btn.addEventListener('click', async (event) => {
      event.stopPropagation();
      btn.disabled = true;
      try {
        const resp = await fetch(`${API_BASE}/api/project/recent/remove`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: btn.dataset.root }),
        });
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.error || IexaI18n.t('files.removeRecentFailed'));
        projectRecent = data.recent || [];
        showFilesEmpty(projectRecent);
      } catch (err) {
        btn.disabled = false;
        addError(IexaI18n.t('files.removeRecentFailedPrefix') + (err.message || err));
      }
    });
  });
}

function renderFilesCrumb(relPath, rootName) {
  const el = document.getElementById('filesCrumb');
  if (!el) return;
  const parts = (relPath === '.' || !relPath) ? [] : relPath.split('/').filter(Boolean);
  // At the project root the title is enough; show navigation only in a child folder.
  if (!parts.length) {
    el.style.display = 'none';
    el.innerHTML = '';
    return;
  }
  el.style.display = 'flex';
  let html = `<button type="button" data-path="." aria-label="${IexaI18n.t('files.backToRoot')}">${escapeHtml(rootName || IexaI18n.t('ui.43'))}</button>`;
  let acc = '';
  for (const p of parts) {
    acc = acc ? acc + '/' + p : p;
    html += `<span class="sep">/</span><button type="button" data-path="${escapeHtml(acc)}">${escapeHtml(p)}</button>`;
  }
  el.innerHTML = html;
  el.querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', () => loadFilesList(btn.dataset.path || '.'));
  });
}

async function loadProjectState() {
  const expectedEpoch = projectOpenEpoch;
  const expectedRoot = projectRoot;
  try {
    const resp = await fetch(`${API_BASE}/api/project`);
    const data = await resp.json();
    if (expectedEpoch !== projectOpenEpoch || expectedRoot !== projectRoot) return;
    projectRoot = data.root || null;
    projectName = data.name || null;
    projectRecent = data.recent || [];
    updateProjectSearch(true);
    if (projectRoot) {
      filesCurrentPath = '.';
      await loadFilesList('.', false);
    } else {
      showFilesEmpty(projectRecent);
    }
    renderSessionList();
  } catch {
    showFilesEmpty([]);
  }
}

async function openProjectPath(rootPath) {
  if (!rootPath) return;
  const epoch = ++projectOpenEpoch;
  try {
    const request = projectMutationQueue.then(() => fetch(`${API_BASE}/api/project`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ root: rootPath }),
    }));
    projectMutationQueue = request.catch(() => {});
    const resp = await request;
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || IexaI18n.t('files.openFailed'));
    if (epoch !== projectOpenEpoch) return;
    projectRoot = data.root || null;
    projectName = data.name || null;
    projectRecent = data.recent || [];
    updateProjectSearch(true);
    filesCurrentPath = '.';
    filesLastSig = '';
    closeFilePreview();
    await loadFilesList('.', false);
    if (epoch !== projectOpenEpoch) return;
    // Opening a project prepares the workbench only. Switching the conversation
    // here hijacked the chat the user was reading and started a fresh thread
    // under the new project, so the transcript now stays exactly where it is.
    window.syncHeroWorkspace?.();
  } catch (err) {
    if (epoch !== projectOpenEpoch) return;
    const message = IexaI18n.t('files.openFailedPrefix') + (err.message || err);
    if (document.getElementById('projectDialog')?.open) await window.IexaDialogs.alert(message);
    else addError(message);
  }
}

async function openProjectPicker() {
  // Electron native folder dialog
  if (window.iexaDesktop && typeof window.iexaDesktop.pickFolder === 'function') {
    try {
      const folder = await window.iexaDesktop.pickFolder();
      if (folder) await openProjectPath(folder);
      return;
    } catch (err) {
      console.error(err);
    }
  }
  // Fallback: prompt for path (browser / no preload)
  const p = (await window.IexaDialogs.prompt(IexaI18n.t('files.pathPrompt')));
  if (p && p.trim()) await openProjectPath(p.trim());
}

async function closeProject() {
  const epoch = ++projectOpenEpoch;
  try {
    const request = projectMutationQueue.then(() => fetch(`${API_BASE}/api/project/clear`, { method: 'POST' }));
    projectMutationQueue = request.catch(() => {});
    await request;
  } catch { /* */ }
  if (epoch !== projectOpenEpoch) return;
  projectRoot = null;
  projectName = null;
  filesCurrentPath = '.';
  filesLastSig = '';
  updateProjectSearch(true);
  closeFilePreview();
  await loadProjectState();
  // Closing the project leaves the current conversation alone for the same
  // reason opening one does: the project card is a file scope, not a chat switch.
  window.syncHeroWorkspace?.();
}

async function loadFilesList(relPath, silent) {
  const list = document.getElementById('filesList');
  const title = document.getElementById('filesPanelTitle');
  const refreshBtn = document.getElementById('filesRefreshBtn');
  const closeProj = document.getElementById('filesCloseProjectBtn');
  if (!list) return;

  if (!projectRoot) {
    showFilesEmpty(projectRecent);
    return;
  }

  const listEpoch = silent ? filesListEpoch : ++filesListEpoch;
  if (silent && (list.getAttribute('aria-busy') === 'true' || filesCurrentPath !== relPath)) return;
  const target = relPath == null ? filesCurrentPath : relPath;
  const expectedRoot = projectRoot;
  const expectedEpoch = projectOpenEpoch;
  list.setAttribute('aria-busy', 'true');
  try {
    if (!silent) list.innerHTML = '<div class="files-empty">' + IexaI18n.t('files.loading') + '</div>';
    const resp = await fetch(`${API_BASE}/api/fs/list?path=${encodeURIComponent(target)}`);
    const data = await resp.json();
    if (listEpoch !== filesListEpoch || expectedEpoch !== projectOpenEpoch || projectRoot !== expectedRoot) return;
    if (!resp.ok) throw new Error(data.error || IexaI18n.t('files.loadFailed'));

    if (data.empty || !data.root) {
      projectRoot = null;
      showFilesEmpty(projectRecent);
      return;
    }

    const rootChanged = String(projectRoot || '').toLowerCase() !== String(data.root).toLowerCase();
    projectRoot = data.root;
    if (rootChanged) { closeFilePreview(); updateProjectSearch(true); }
    projectName = data.name || projectName;
    filesCurrentPath = data.path || '.';

    if (title) {
      title.removeAttribute('data-i18n');
      title.textContent = projectName || IexaI18n.t('ui.43');
      title.title = data.root || projectRoot || projectName || IexaI18n.t('ui.43');
      title.setAttribute('aria-label', `${projectName || IexaI18n.t('ui.43')}：${data.root || projectRoot || ''}`);
    }
    if (refreshBtn) refreshBtn.style.display = 'flex';
    if (closeProj) closeProj.style.display = 'flex';
    renderFilesCrumb(filesCurrentPath, projectName);

    const entries = data.entries || [];
    const sig = entries.map((e) => e.name + e.type + e.size + e.mtime).join('|') + '@' + filesCurrentPath + '@' + projectRoot;
    if (silent && sig === filesLastSig) return;
    filesLastSig = sig;

    if (entries.length === 0) {
      list.innerHTML = '<div class="files-empty">' + IexaI18n.t('files.emptyDir') + '</div>';
      return;
    }

    const showUp = filesCurrentPath && filesCurrentPath !== '.';
    let html = '';
    if (showUp) {
      const parent = filesCurrentPath.split('/').slice(0, -1).join('/') || '.';
      html += `<button type="button" class="files-item" data-nav="${escapeHtml(parent)}">
        <span class="files-item-icon">${uiIcon('arrow-up')}</span>
        <span class="files-item-name">..</span>
      </button>`;
    }
    html += entries.map((e) => `
      <button type="button" class="files-item${filesSelectedPath === e.path ? ' active' : ''}"
        data-type="${e.type}" data-path="${escapeHtml(e.path)}" title="${escapeHtml(e.path)}">
        <span class="files-item-icon">${fileIcon(e)}</span>
        <span class="files-item-name">${escapeHtml(e.name)}</span>
        <span class="files-item-meta">${e.type === 'dir' ? '' : formatFileSize(e.size || 0)}</span>
      </button>
    `).join('');
    list.innerHTML = html;

    list.querySelectorAll('.files-item').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (btn.dataset.nav != null) {
          loadFilesList(btn.dataset.nav);
          return;
        }
        const p = btn.dataset.path;
        const t = btn.dataset.type;
        if (t === 'dir') {
          loadFilesList(p);
        } else {
          await openFilePreview(p);
        }
      });
    });
  } catch (err) {
    if (listEpoch === filesListEpoch && expectedEpoch === projectOpenEpoch && expectedRoot === projectRoot && !silent) list.innerHTML = `<div class="files-empty">${IexaI18n.t('files.loadFailedPrefix')}${escapeHtml(err.message || String(err))}</div>`;
  } finally {
    if (listEpoch === filesListEpoch) list.removeAttribute('aria-busy');
  }
}

async function openFilePreview(relPath, lineNumber) {
  const dialog = document.getElementById('projectDialog');
  if (isHtmlFilePath(relPath) && openHtmlPreview(relPath)) {
    // The live HTML viewer has its own full-window overlay, outside the modal.
    if (dialog?.open) dialog.close();
    return;
  }
  const box = document.getElementById('filesPreview');
  if (!box || !projectRoot || !dialog) return;
  if (!dialog.open) document.getElementById('shellOpenProject').click();
  if (!dialog.open) return;
  const epoch = ++filePreviewEpoch;
  const root = projectRoot;
  const current = () => dialog.open && epoch === filePreviewEpoch && root === projectRoot;
  filesSelectedPath = relPath;
  document.querySelectorAll('#filesList .files-item').forEach(item => {
    item.classList.toggle('active', item.dataset.path === relPath);
  });
  // CodePreview replaces its frame. Recreate the simple frame for the next
  // image, loading state or read error, including after closing a code file.
  box.replaceChildren(document.getElementById('filePreviewTemplate').content.cloneNode(true));
  box.onkeydown = null;
  box.dataset.open = 'true';
  box.style.display = 'flex';
  const name = relPath.split('/').pop() || relPath;
  const body = box.querySelector('#filesPreviewBody');
  box.querySelector('#filesPreviewName').textContent = name;
  box.querySelector('#filesPreviewClose').addEventListener('click', closeFilePreview);
  if (/\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(relPath)) {
    const image = new Image();
    image.className = 'files-preview-image';
    image.alt = relPath;
    image.src = API_BASE + '/api/fs/raw?path=' + encodeURIComponent(relPath);
    body.append(image);
    return;
  }
  body.textContent = IexaI18n.t('files.loading');
  try {
    const resp = await fetch(API_BASE + '/api/fs/read?path=' + encodeURIComponent(relPath));
    const data = await resp.json();
    if (!current()) return;
    if (!resp.ok) throw new Error(data.error || IexaI18n.t('files.readFailed'));
    if (window.IexaCodePreview) {
      window.IexaCodePreview.open({
        path: relPath, absolute: (root + '/' + relPath).replace(/\/+/g, '/'),
        name: data.name || name, content: data.content || '',
      });
      if (Number.isInteger(lineNumber) && lineNumber > 0) {
        const row = box.querySelector('.code-preview-body')?.children[lineNumber - 1];
        row?.classList.add('search-match');
        row?.scrollIntoView({ block: 'center', inline: 'nearest' });
      }
    } else body.textContent = data.content || '';
  } catch (err) {
    if (current()) body.textContent = IexaI18n.t('files.previewFailedPrefix') + (err.message || err);
  }
}

function closeFilePreview() {
  ++filePreviewEpoch;
  const box = document.getElementById('filesPreview');
  if (box) {
    box.dataset.open = 'false';
    box.style.display = 'none';
    box.replaceChildren();
  }
  filesSelectedPath = '';
  document.querySelectorAll('#filesList .files-item.active').forEach(item => item.classList.remove('active'));
}

function initFilesPanel() {
  installPluginWorkspaceBridge();
  const dialog = document.getElementById('projectDialog');
  const searchInput = document.getElementById('workspaceSearchInput');
  searchInput.addEventListener('input', () => {
    closeFilePreview();
    updateProjectSearch();
  });
  bindWorkspaceDialog(dialog, () => {
    refreshFilesPanelSoft();
    if (!matchMedia('(max-width: 760px)').matches && projectRoot) searchInput.focus();
    clearInterval(filesPollTimer);
    filesPollTimer = setInterval(refreshFilesPanelSoft, 4000);
  }, () => {
    clearInterval(filesPollTimer);
    closeFilePreview();
    updateProjectSearch(true);
    dismissFilesMenu();
  });
  dialog.addEventListener('cancel', event => {
    if (contextTarget) { event.preventDefault(); dismissFilesMenu(); }
    else if (filesSelectedPath) { event.preventDefault(); closeFilePreview(); }
  });
  const openBtn = document.getElementById('filesOpenBtn');
  if (openBtn) openBtn.addEventListener('click', openProjectPicker);
  const refreshBtn = document.getElementById('filesRefreshBtn');
  if (refreshBtn) refreshBtn.addEventListener('click', () => {
    if (searchInput.value.trim()) updateProjectSearch();
    else if (projectRoot) loadFilesList(filesCurrentPath);
  });
  const closeProj = document.getElementById('filesCloseProjectBtn');
  if (closeProj) closeProj.addEventListener('click', closeProject);
  // Context menu: right-click on files list items
  const filesList = document.getElementById('filesList');
  const contextMenu = document.getElementById('filesContextMenu');
  let contextTarget = null;
  function dismissFilesMenu() {
    contextMenu.style.display = 'none';
    contextTarget = null;
  }
  filesList.addEventListener('scroll', dismissFilesMenu);
  window.addEventListener('resize', dismissFilesMenu);

  if (filesList) {
    filesList.addEventListener('contextmenu', (e) => {
      const btn = e.target.closest('.files-item');
      if (!btn || btn.dataset.nav != null) return; // ignore ".." button
      e.preventDefault();
      contextTarget = btn;
      contextMenu.style.display = 'flex';
      const rect = dialog.getBoundingClientRect();
      contextMenu.style.left = Math.max(4, Math.min(e.clientX - rect.left, dialog.clientWidth - contextMenu.offsetWidth - 4)) + 'px';
      contextMenu.style.top = Math.max(4, Math.min(e.clientY - rect.top, dialog.clientHeight - contextMenu.offsetHeight - 4)) + 'px';
    });
  }

  if (contextMenu) {
    contextMenu.addEventListener('click', async (e) => {
      const item = e.target.closest('.files-context-item');
      if (!item || !contextTarget) return;
      contextMenu.style.display = 'none';
      const action = item.dataset.action;
      const path = contextTarget.dataset.path;
      const name = contextTarget.querySelector('.files-item-name')?.textContent || '';
      const type = contextTarget.dataset.type;

      if (action === 'delete') {
        const label = type === 'dir' ? IexaI18n.t('files.dir') : IexaI18n.t('filetype.file');
        if (!(await window.IexaDialogs.confirm(IexaI18n.t('files.confirmDelete', { label, name })))) return;
        try {
          const resp = await fetch(`${API_BASE}/api/fs/delete`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path }),
          });
          const data = await resp.json();
          if (!resp.ok) throw new Error(data.error || IexaI18n.t('files.deleteFailed'));
          loadFilesList(filesCurrentPath);
        } catch (err) {
          (await window.IexaDialogs.alert(IexaI18n.t('files.deleteFailedPrefix') + (err.message || err)));
        }
      } else if (action === 'copy') {
        try {
          await navigator.clipboard.writeText(path);
        } catch {
          const ta = document.createElement('textarea');
          ta.value = path;
          dialog.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          ta.remove();
        }
      } else if (action === 'copy-path') {
        const fullPath = projectRoot ? projectRoot.replace(/\\/g, '/') + '/' + path : path;
        try {
          await navigator.clipboard.writeText(fullPath);
        } catch {
          const ta = document.createElement('textarea');
          ta.value = fullPath;
          dialog.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          ta.remove();
        }
      }
      contextTarget = null;
    });

    dialog.addEventListener('click', event => {
      if (!event.target.closest('.files-context-menu')) dismissFilesMenu();
    });
  }
}

function refreshFilesPanelSoft() {
  if (projectRoot && document.getElementById('projectDialog')?.open && !document.getElementById('filesList').hidden) {
    loadFilesList(filesCurrentPath, true).catch(() => {});
  }
}

// Other surfaces (the transcript's file cards, the tool rows) open a file by
// asking the panel that owns the project root, so the relative path stays in
// one place instead of being re-derived by every caller. Wrapped so this file
// still only contains declarations and IIFEs at the top level.
(function () {
  window.IexaFilePreview = {
    open: (relPath) => openFilePreview(relPath),
    root: () => projectRoot,
  };
})();

