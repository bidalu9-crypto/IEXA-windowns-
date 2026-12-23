/* Task-plan dock above the composer.
 *
 * Mirrors DeepSeek Harness's TodoPanel: collapsed by default, a single header
 * line with the per-status counts joined by a wide middle dot, and a capped
 * scrolling list.
 *
 * A plan is a progress map for a turn that is running, not an artifact. So:
 *   - it disappears when the turn ends (finish());
 *   - it folds itself away a beat after every row completes;
 *   - a reload does not resurrect it, because history restore would otherwise
 *     replay the first todo_write of a finished turn forever;
 *   - a manual dismissal survives reloads for that same plan.
 */
(function () {
  'use strict';

  const WIDE_DOT = '\u2002·\u2002';
  const COLLAPSE_KEY = 'iexa.dock.plan.collapsed';
  const DISMISS_KEY = 'iexa.dock.plan.dismissed';
  const ALL_DONE_LINGER_MS = 2600;

  const livePlans = new Map();
  let sessionId = '';
  let todos = [];
  let dismissedSignature = '';
  let collapsed = true;
  let autoHideTimer = 0;
  let ui = null;

  function t(key, fallback, params) {
    try {
      const value = window.IexaI18n ? window.IexaI18n.t(key, params) : key;
      return value === key ? fallback : value;
    } catch {
      return fallback;
    }
  }

  function icon(name) {
    return typeof window.uiIcon === 'function' ? window.uiIcon(name) : '';
  }

  function signature() {
    return sessionId + '|' + todos.map((item) => item.status + ':' + item.content).join('|');
  }

  function readStore(key) {
    try { return sessionStorage.getItem(key) || ''; } catch { return ''; }
  }

  function writeStore(key, value) {
    try { sessionStorage.setItem(key, value); } catch { /* storage is optional */ }
  }

  /** Remember the dismissal so a reload of the same plan stays hidden. */
  function persistDismissal() {
    writeStore(DISMISS_KEY, dismissedSignature ? sessionId + '\n' + dismissedSignature : '');
  }

  function restoreDismissal() {
    const stored = readStore(DISMISS_KEY);
    if (!stored) return;
    const split = stored.indexOf('\n');
    if (split < 0) return;
    if (stored.slice(0, split) !== sessionId) return;
    dismissedSignature = stored.slice(split + 1);
  }

  function counts() {
    let done = 0;
    let active = 0;
    for (const item of todos) {
      if (item.status === 'completed') done += 1;
      else if (item.status === 'in_progress') active += 1;
    }
    return { done, active, pending: todos.length - done - active };
  }

  function progressLabel({ done, active, pending }) {
    const parts = [];
    if (done) parts.push(t('dock.done', done + ' done', { count: done }));
    if (active) parts.push(t('dock.active', active + ' in progress', { count: active }));
    if (pending) parts.push(t('dock.pending', pending + ' pending', { count: pending }));
    return parts.join(WIDE_DOT);
  }

  function statusClass(status) {
    if (status === 'completed') return 'is-done';
    if (status === 'in_progress') return 'is-active';
    return 'is-pending';
  }

  function statusLabel(status) {
    if (status === 'completed') return t('dock.status.done', 'Completed');
    if (status === 'in_progress') return t('dock.status.active', 'In progress');
    return t('dock.status.pending', 'Pending');
  }

  function clearAutoHide() {
    if (autoHideTimer) window.clearTimeout(autoHideTimer);
    autoHideTimer = 0;
  }

  function build() {
    const host = window.IexaComposerDock && window.IexaComposerDock.root
      ? window.IexaComposerDock.root()
      : document.getElementById('composerDock');
    if (!host) return null;

    const section = document.createElement('section');
    section.className = 'dock-panel dock-plan';
    section.id = 'planDock';
    section.hidden = true;
    section.setAttribute('aria-label', t('dock.plan', 'Tasks'));
    section.innerHTML =
      '<div class="dock-head">' +
        '<button type="button" class="dock-toggle" aria-expanded="false" aria-controls="planDockList">' +
          '<span class="dock-lead" aria-hidden="true">' + icon('check') + '</span>' +
          '<span class="dock-title">' + t('dock.plan', 'Tasks') + '</span>' +
          '<span class="dock-current"></span>' +
          '<span class="dock-progress" role="status" aria-live="polite"></span>' +
          '<span class="dock-fraction" aria-hidden="true"></span>' +
          '<span class="dock-chevron" aria-hidden="true">' + icon('chevron-down') + '</span>' +
        '</button>' +
        '<button type="button" class="dock-dismiss" aria-label="' + t('dock.hide', 'Hide') + '">' + icon('close') + '</button>' +
      '</div>' +
      '<div class="dock-meter" role="progressbar" aria-valuemin="0"><span></span></div>' +
      '<ul id="planDockList" class="dock-list" role="list" hidden></ul>';

    const toggle = section.querySelector('.dock-toggle');
    const list = section.querySelector('.dock-list');
    const progress = section.querySelector('.dock-progress');
    const current = section.querySelector('.dock-current');
    const fraction = section.querySelector('.dock-fraction');
    const meter = section.querySelector('.dock-meter');
    meter.setAttribute('aria-label', t('dock.plan', 'Tasks'));
    const dismiss = section.querySelector('.dock-dismiss');

    toggle.addEventListener('click', () => {
      collapsed = !collapsed;
      render();
      writeStore(COLLAPSE_KEY, collapsed ? '1' : '0');
    });
    dismiss.addEventListener('click', () => {
      dismissedSignature = signature();
      persistDismissal();
      render();
    });

    if (window.IexaComposerDock && window.IexaComposerDock.register) {
      window.IexaComposerDock.register('plan', 0, section);
    } else {
      host.appendChild(section);
    }
    ui = { section, toggle, list, progress, current, fraction, meter, ratio: 0 };
    return ui;
  }

  function ensure() {
    if (ui && ui.section.isConnected) return ui;
    return build();
  }

  function updateMeter(el, done) {
    const target = done / todos.length;
    const meter = el.meter;
    const from = el.ratio;
    const animate = window.IexaMotion && el.owner === sessionId;
    el.owner = sessionId;
    meter.setAttribute('aria-valuenow', String(done));
    meter.setAttribute('aria-valuemax', String(todos.length));
    const paint = value => {
      el.ratio = value;
      meter.firstElementChild.style.transform = 'scaleX(' + value + ')';
    };
    if (!animate) {
      window.IexaMotion?.cancel(meter, 'progress');
      paint(target);
    } else if (el.target !== target) {
      window.IexaMotion.tween(meter, 'progress', 520, progress => {
        paint(window.IexaMotion.lerp(from, target, progress));
      });
    }
    el.target = target;
  }

  function resetMeter(el) {
    window.IexaMotion?.cancel(el.meter, 'progress');
    el.owner = null;
  }

  // Keep the existing list and row nodes. Updating one step must not reset
  // the list's scroll position or replay the other steps' feedback.
  function updateRows(list) {
    while (list.children.length > todos.length) list.lastElementChild.remove();
    todos.forEach((item, index) => {
      let row = list.children[index];
      if (!row) {
        row = document.createElement('li');
        row.innerHTML = '<span class="dock-dot" role="img"></span><span class="dock-item-text"></span>';
        list.appendChild(row);
      }
      row.className = 'dock-list-item ' + statusClass(item.status);
      row.firstElementChild.setAttribute('aria-label', statusLabel(item.status));
      if (row.lastElementChild.textContent !== item.content) row.lastElementChild.textContent = item.content;
    });
  }

  function render() {
    const el = ensure();
    if (!el) return;
    const visible = todos.length > 0 && signature() !== dismissedSignature;
    if (!visible) clearAutoHide();
    el.section.hidden = !visible;
    if (!visible) {
      resetMeter(el);
      if (window.IexaComposerDock) window.IexaComposerDock.refresh();
      return;
    }
    const totals = counts();
    const { done, active, pending } = totals;
    const label = progressLabel(totals);
    const current = todos.find(item => item.status === 'in_progress')?.content || '';
    el.section.dataset.complete = String(done === todos.length);
    el.toggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    el.section.dataset.collapsed = collapsed ? 'true' : 'false';
    if (el.progress.textContent !== label) el.progress.textContent = label;
    if (el.current.textContent !== current) el.current.textContent = current;
    el.toggle.title = [current, label].filter(Boolean).join(WIDE_DOT);
    el.fraction.textContent = done + '/' + todos.length;
    updateMeter(el, done);
    if (!collapsed) updateRows(el.list);
    el.list.hidden = collapsed;
    if (window.IexaComposerDock) window.IexaComposerDock.refresh();

    // Every row is settled, so the plan has nothing left to report. Leave the
    // finished state on screen long enough to read, then get out of the way.
    if (!active && !pending) {
      if (!autoHideTimer) {
        autoHideTimer = window.setTimeout(() => {
          autoHideTimer = 0;
          dismissedSignature = signature();
          persistDismissal();
          todos = [];
          render();
        }, ALL_DONE_LINGER_MS);
      }
    } else {
      clearAutoHide();
    }
  }

  /**
   * @param nextSessionId owning session
   * @param items todo_write payload
   * @param options.live false for a history replay — a finished turn's plan is
   *   not progress and must not come back on every reload or tab restore.
   */
  function setTodos(nextSessionId, items, options) {
    const live = !options || options.live !== false;
    if (!live) {
      // A finished turn's plan is not progress. Drop it unless the same plan is
      // already on screen for a turn that is still running in this session.
      if (!todos.length) return;
      if (nextSessionId !== sessionId) return;
      return;
    }

    if (nextSessionId && typeof visibleSessionId !== 'undefined' && nextSessionId !== visibleSessionId) {
      livePlans.set(nextSessionId, items);
      return;
    }
    if (nextSessionId !== sessionId) {
      sessionId = nextSessionId || '';
      dismissedSignature = '';
      clearAutoHide();
      const saved = readStore(COLLAPSE_KEY);
      if (saved === '1' || saved === '0') collapsed = saved === '1';
      restoreDismissal();
    }

    // Each snapshot replaces the plan. Identically worded steps can have
    // different statuses, so each contributes to the total.
    todos = (Array.isArray(items) ? items : []).filter((item) => {
      if (!item || typeof item.content !== 'string') return false;
      return ['completed', 'in_progress', 'pending'].includes(item.status);
    });
    // A new plan must survive an earlier dismissal; only the same plan stays
    // hidden. An identical plan arriving again during the same turn is a
    // re-report, not a new one.
    if (dismissedSignature && dismissedSignature !== signature()) dismissedSignature = '';
    render();
  }

  /**
   * The turn that owned this plan is over. Anything still marked in progress is
   * a stale snapshot — the model finished without re-reporting — so the whole
   * panel goes away instead of sitting there pretending to run.
   */
  function finish(ownerSessionId) {
    livePlans.delete(ownerSessionId || sessionId);
    if (ownerSessionId && ownerSessionId !== sessionId) return;
    clearAutoHide();
    if (!todos.length) return;
    // A stream reader also finishes on navigation. Only an explicit dismiss
    // or the all-done timer may persist a dismissal across a reload.
    todos = [];
    render();
  }

  function extractTodos(messages) {
    if (!Array.isArray(messages)) return [];
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const calls = messages[i] && messages[i].toolCalls;
      if (!Array.isArray(calls)) continue;
      for (let j = calls.length - 1; j >= 0; j -= 1) {
        const call = calls[j];
        if (!call || call.name !== 'todo_write' || !call.result || call.result.success === false) continue;
        const list = call.result.todos;
        if (Array.isArray(list) && list.length) return list;
        if (Array.isArray(call.args && call.args.todos) && call.args.todos.length) return call.args.todos;
      }
    }
    return [];
  }

  function reset() {
    clearAutoHide();
    sessionId = '';
    todos = [];
    dismissedSignature = '';
    if (ui) {
      ui.section.hidden = true;
      ui.list.hidden = true;
      ui.list.replaceChildren();
      resetMeter(ui);
    }
    if (window.IexaComposerDock) window.IexaComposerDock.refresh();
  }

  function selectSession(id) {
    if (id === sessionId) return;
    if (sessionId && todos.length) livePlans.set(sessionId, todos);
    reset();
    const saved = livePlans.get(id);
    livePlans.delete(id);
    if (saved) setTodos(id, saved);
  }
  window.IexaPlanDock = { setTodos, extractTodos, reset, selectSession, finish, getTodos: () => todos };
})();
