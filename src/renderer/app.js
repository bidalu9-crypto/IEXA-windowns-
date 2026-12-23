// =============================================================================
// iExA PC - Frontend Application
// Handles chat UI, SSE streaming, tool display, and settings
// =============================================================================

const API_BASE = '';

// Shared application UI icons. The SVG symbols live in index.html; this helper
// keeps dynamic UI free from emoji fonts and consistent with static controls.
function uiIcon(name, label = '') {
  const safeName = String(name || 'info').replace(/[^a-z0-9-]/gi, '');
  const safeLabel = escapeHtml ? escapeHtml(label) : String(label || '');
  return `<svg class="ui-icon ui-icon-${safeName}" focusable="false"${label ? ` role="img" aria-label="${safeLabel}"` : ' aria-hidden="true"'}><use href="#ui-${safeName}"></use></svg>`;
}

// =============================================================================
// Markdown + code highlighting
// =============================================================================
// Every assistant bubble goes through here, so wrapping this one function is
// enough to apply the display-only phrase list to both the standard transcript
// and natural chat. See services/NonDisplay.js.
const renderSafeMarkdownRaw = window.SafeMarkdown.renderSafeMarkdown;
const renderSafeMarkdown = (source, options) => renderSafeMarkdownRaw(
  window.IexaNonDisplay ? window.IexaNonDisplay.filter(String(source || '')) : source,
  options,
);

// Trusted UI templates use data actions; SafeMarkdown strips all data-* attributes.
// Capture preserves the former stopPropagation behavior on nested cards/downloads.
const rendererActions = Object.freeze({
  sendQuick: (value) => sendQuick(value),
  refreshModelSelector: () => refreshModelSelector(),
  showProfileEditor: () => showProfileEditor(),
  fetchModels: () => fetchModels(),
  saveProfile: () => saveProfile(),
  hideProfileEditor: () => hideProfileEditor(),
  saveWebDAVConfig: () => saveWebDAVConfig(),
  testWebDAV: () => testWebDAV(),
  syncNow: () => syncNow(),
  switchSession: (value) => { closeMobileDrawers(); return switchSession(value); },
  openSearchHit: (value) => openSearchHit(value),
  startRename: (value) => startRename(value),
  deleteSession: (value) => deleteSession(value),
  archiveSession: (value) => setSessionArchived(value, true),
  toggleSessionPin: (value) => toggleSessionPin(value),
  toggleSessionLock: (value) => toggleSessionLock(value),
  openSessionMenu: (value, control) => openSessionMenu(value, control),
  moveSessionCategory: (value, control) => {
    const categoryId = control?.dataset?.categoryId || '';
    return assignSessionCategory(value, categoryId);
  },
  detachSessionProject: (value) => setSessionProject(value, ''),
  attachSessionProject: (value) => setSessionProject(value, typeof projectRoot !== 'undefined' ? projectRoot : ''),
  toggleToolBody: (value) => toggleToolBody(value),
  removeAttachment: (value) => removeAttachment(value),
  editProfile: (value) => editProfile(value),
  deleteProfile: (value) => deleteProfile(value),
  rewindCheckpoint: (value) => rewindCheckpoint(value),
  exportDiagnostics: () => exportDiagnostics(),
  stop: () => {},
});
document.addEventListener('click', (event) => {
  const control = event.target.closest?.('[data-ui-action]');
  if (!control || control.closest('.message-content')) return;
  const action = Object.hasOwn(rendererActions, control.dataset.uiAction) && rendererActions[control.dataset.uiAction];
  if (!action) return;
  event.stopPropagation();
  Promise.resolve().then(() => action(control.dataset.uiArg || '', control)).catch(console.error);
}, true);

// Transcript anchors are plain links: the sanitizer strips `target`, and the
// Electron navigation guard refuses to leave the app. Route the click to the
// system browser instead of letting it die silently.
document.addEventListener('click', (event) => {
  const anchor = event.target.closest?.('.message-content a[href]');
  if (!anchor) return;
  const href = anchor.getAttribute('href') || '';
  if (!/^(https?:|mailto:)/i.test(href)) return;
  event.preventDefault();
  const bridge = window.iexaDesktop;
  if (bridge && typeof bridge.openExternal === 'function') {
    Promise.resolve(bridge.openExternal(href)).catch(() => {});
    return;
  }
  window.open(href, '_blank', 'noopener');
}, true);

// Post-process rendered markdown: wrap code blocks with a header (lang + copy button)
function enhanceCodeBlocks(rootEl) {
  if (!rootEl) return;
  rootEl.querySelectorAll('pre code').forEach((codeEl) => {
    if (codeEl.closest('.code-block-wrapper')) return; // already enhanced

    const pre = codeEl.parentElement;
    const lang = (codeEl.className.match(/language-([\w+-]+)/) || [])[1] || 'code';

    // Build wrapper
    const wrapper = document.createElement('div');
    wrapper.className = 'code-block-wrapper';

    // Header: language label + copy button
    const header = document.createElement('div');
    header.className = 'code-block-header';
    const langLabel = document.createElement('span');
    langLabel.className = 'code-block-lang';
    langLabel.textContent = lang;
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'code-block-copy';
    copyBtn.textContent = '复制';
    copyBtn.addEventListener('click', async () => {
      const text = codeEl.innerText;
      try {
        await navigator.clipboard.writeText(text);
        copyBtn.textContent = '已复制';
      } catch (err) {
        // Fallback for older environments
        const ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        copyBtn.textContent = '已复制';
      }
      setTimeout(() => { copyBtn.textContent = '复制'; }, 1600);
    });
    header.appendChild(langLabel);
    header.appendChild(copyBtn);

    // Move pre into wrapper
    pre.parentNode.insertBefore(wrapper, pre);
    wrapper.appendChild(header);
    wrapper.appendChild(pre);
  });
}

// Post-process rendered markdown tables: keep wide tables readable inside chat.
function enhanceTables(rootEl) {
  if (!rootEl) return;
  rootEl.querySelectorAll('table').forEach((table) => {
    if (table.parentElement && table.parentElement.classList.contains('markdown-table-wrap')) return;
    const wrapper = document.createElement('div');
    wrapper.className = 'markdown-table-wrap';
    wrapper.setAttribute('role', 'region');
    wrapper.setAttribute('aria-label', '数据表格，可横向滚动');
    table.parentNode.insertBefore(wrapper, table);
    wrapper.appendChild(table);
  });
}

// State
let isProcessing = false;
let currentAssistantMsg = null;
let currentToolBlocks = {};
let eventSource = null;
// One compact task bar summarizes the active tool run; individual capsules stay folded.
let currentTaskTimer = null;
let currentTaskStartedAt = 0;
let currentTaskSummary = null;
let currentTaskToolCount = 0;

// Monotonic ID for each streaming turn. Prevents a closing, older SSE
// response from changing the state of a newly auto-started queued turn.
let activeChatTurnToken = 0;

// Thinking level (iOS-style: off / low / medium / high / xhigh / max / ultra)
const THINKING_LEVELS = {
  off: { id: 'off', labelKey: 'think.off', descKey: 'think.offDesc' },
  low: { id: 'low', labelKey: 'think.low', descKey: 'think.lowDesc' },
  medium: { id: 'medium', labelKey: 'think.medium', descKey: 'think.mediumDesc' },
  high: { id: 'high', labelKey: 'think.high', descKey: 'think.highDesc' },
  xhigh: { id: 'xhigh', labelKey: 'think.xhigh', descKey: 'think.xhighDesc' },
  max: { id: 'max', labelKey: 'think.max', descKey: 'think.maxDesc' },
  ultra: { id: 'ultra', labelKey: 'think.ultra', descKey: 'think.ultraDesc' },
};
let currentThinkingLevel = localStorage.getItem('iexa-thinking-level') || 'medium';
if (!THINKING_LEVELS[currentThinkingLevel]) currentThinkingLevel = 'medium';

// iOS-style prompt queue: keep chatting while a task runs; auto-run after it ends.
/** @type {{ id: string, sessionId: string, text: string, displayText: string, attachments: any[] }[]} */
let promptQueue = [];
let isDrainingQueue = false;
/** When true, stop current turn and do not auto-drain remaining queue. */
let suppressQueueDrain = false;

// Follow-up routing while a turn is live:
//   interrupt → send what I just typed NOW (cancel this step first). Default:
//               "插入对话" means the new message takes over, like pressing send
//               in a chat app. This is the behaviour the app always had.
//   steer     → keep the turn alive and append it at the next step boundary;
//               completed tool calls stay in context.
//   queue     → run it after the whole turn finishes.
// Ctrl/Cmd+Shift+Enter flips the single send to queue (or back).
// None of this is surfaced in the composer: like Codex, the preference lives in
// settings, the round button is send while idle and stop while a turn runs.
const FOLLOW_UP_MODES = ['interrupt', 'steer', 'queue'];
const FOLLOW_UP_MODE_META = {
  interrupt: { count: (n) => '处理中…（' + n + ' 条待发送）' },
  steer: { count: (n) => '处理中…（本轮已接入 ' + n + ' 条）' },
  queue: { count: (n) => '处理中…（' + n + ' 条待发送）' },
};
// Bumped when the meaning of the stored value changed: an old "queue" must not
// silently keep overriding the new default.
const FOLLOW_UP_MODE_KEY = 'iexa-follow-up-mode-v2';
let followUpMode = localStorage.getItem(FOLLOW_UP_MODE_KEY) || 'interrupt';
if (!FOLLOW_UP_MODES.includes(followUpMode)) followUpMode = 'interrupt';
function oppositeFollowUpMode() {
  return followUpMode === 'queue' ? 'interrupt' : 'queue';
}
function isFollowUpModifier(event) {
  return !!(event && (event.ctrlKey || event.metaKey) && event.shiftKey);
}

// Session state
let currentSessionId = '';
// The conversation mounted in the visible chat area. Background SSE work may
// temporarily load another runtime, but must never replace this DOM surface.
let visibleSessionId = '';
let sessionsCache = [];
// 每次页面加载都换一个新的客户端 id。
//
// 服务端广播流事件时会把「发起这一轮的那个客户端」排除掉，避免自己收到自己的
// 回声。这个 id 原来存在 sessionStorage 里——刷新之后还是同一个，于是服务端
// 认为你还是发起方，一个镜像帧都不发；页面只能看到磁盘上的半截检查点，进度
// 就停在那里不动了。换 id 之后刷新会被当成另一个观察者，流会接回来。
const conversationClientId = globalThis.crypto?.randomUUID?.()
  || `client_${Date.now()}_${Math.random().toString(36).slice(2)}`;
const sessionSyncSnapshot = new Map();
let conversationEventSource = null;
let conversationEventQueue = Promise.resolve();
let sessionSyncTimer = null;
let sessionSyncInFlight = false;
let queuedSessionSync = false;
let queuedSessionSyncSessionId = '';
let pendingCurrentSessionSync = false;
// Ignore late /api/sessions/:id responses after the user has selected another
// chat. Without this fence a slower earlier switch can repaint the new surface.
let sessionViewEpoch = 0;
let sessionCreateRequest = 0;
let activatedSessionId = '';
let sessionActivationQueue = Promise.resolve();

// DOM Elements
// The visible chat surface belongs only to the selected conversation. Other
// sessions render directly into their detached fragment, so streaming updates
// never move or repaint the conversation the user is reading or typing in.
const visibleChatMessages = document.getElementById('chatMessages');
let chatMessages = visibleChatMessages;
const chatInput = document.getElementById('chatInput');
const sendBtn = document.getElementById('sendBtn');
const voiceBtn = document.getElementById('voiceBtn');
const screenshotBtn = document.getElementById('screenshotBtn');
const stopBtn = document.getElementById('stopBtn');
const statusDot = document.getElementById('statusDot');
const statusText = document.getElementById('statusText');
const scrollToBottomBtn = document.getElementById('scrollToBottomBtn');
const contextProgress = document.getElementById('contextProgress');
const contextProgressValue = document.getElementById('contextProgressValue');
const contextProgressTooltip = document.getElementById('contextProgressTooltip');
let latestContextStatus = null;
let isNearChatBottom = true;

// One independent UI runtime per conversation. The server already owns one
// AgentLoop per sessionId; this cache gives each SSE stream its own DOM, tool
// steps, thinking panel and processing state instead of cancelling on switch.
const sessionRuntimes = new Map();
const LIVE_TURN_DOM_OWNERSHIP_MS = 5000;

function runtimeForSession(sessionId) {
  let runtime = sessionRuntimes.get(sessionId);
  if (!runtime) {
    runtime = { fragment: document.createDocumentFragment(), historyReady: false };
    sessionRuntimes.set(sessionId, runtime);
  }
  return runtime;
}

function protectLiveTurnDom(sessionId = currentSessionId) {
  if (!sessionId) return;
  runtimeForSession(sessionId).historyReady = true;
  runtimeForSession(sessionId).liveTurnDomOwnedUntil = Date.now() + LIVE_TURN_DOM_OWNERSHIP_MS;
}

/** Bubble reused while an unprompted natural line streams in. */
let naturalLineEl = null;

/** Characters that render as nothing but survive `trim()`. */
const INVISIBLE_ONLY = /^[\s\u200b\u200c\u200d\u2060\ufeff]*$/;

/**
 * Paint one reply as the several messages a person would have sent.
 *
 * The pauses are the point: four bubbles appearing in the same millisecond read
 * as one long paragraph with lines through it, which is exactly what natural
 * chat is trying to avoid. Use the same batch-relative deadlines as its notices;
 * a late timer or queued batch must not shift every subsequent bubble.
 */
async function appendNaturalBursts(segments, unprompted, offsetsMs, batchStart = performance.now()) {
  // A burst can be empty on screen while being non-empty as a string: zero-width
  // joiners and stray whitespace pass `trim()`. Those painted as a bubble with an
  // avatar, a control row and a timestamp but no text, so they are dropped here
  // as well as in the segmenter.
  if (!Array.isArray(segments)) return;
  const scheduled = Array.isArray(offsetsMs) && offsetsMs.length === segments.length && offsetsMs[0] === 0
    && offsetsMs.every((ms, i) => Number.isSafeInteger(ms) && (i === 0 || ms >= offsetsMs[i - 1]));
  // Pair before filtering: an invisible segment still owns its slot in the plan.
  const list = segments.map((value, i) => ({ text: String(value || '').trim(), offset: scheduled ? offsetsMs[i] : i * 5000 }))
    .filter(({ text }) => text && !INVISIBLE_ONLY.test(text));
  if (!list.length) return;
  const sessionAtStart = currentSessionId;
  // This turn never streams its text into a bubble, so the placeholder the turn
  // opened stays blank until the bursts arrive. It is tagged when created, so
  // only this turn's own placeholder is removed - a message from history, or one
  // that already holds text, is never touched.
  if (naturalLineEl && naturalLineEl.isConnected) naturalLineEl.remove();
  naturalLineEl = null;
  for (const node of [...chatMessages.querySelectorAll('.message.assistant[data-natural-placeholder="true"]')]) {
    node.remove();
  }
  hideWaitingIndicator?.();
  // 每次都从 map 里重新取，不缓存引用。
  //
  // switchSession / createSession 会用 `sessionRuntimes.set(id, {...})` 换掉整个
  // 对象。缓存下来的引用指向那个已经没人读的旧对象：循环继续往里写
  // naturalUndrawn，而界面读的是新对象，于是气泡凭空消失，刷新后才从磁盘回来。
  const rt = () => runtimeForSession(sessionAtStart);
  const opening = rt();
  const startedAt = Date.now();
  // 上一轮卡住了（抛错没走到复位）：超过三分钟就当作它已经死了。
  //
  // 没有这个兜底，一次异常会让 naturalPacing 永远停在 true，之后每一条都进
  // 队列、永远不画——通知照发，界面一片空白，只能刷新。
  const stuck = opening.naturalPacing === true
    && Number(opening.naturalPacingSince) > 0
    && startedAt - Number(opening.naturalPacingSince) > 180_000;
  if (stuck) {
    opening.naturalPacing = false;
    opening.naturalPacingSince = 0;
    opening.naturalQueue = [];
    opening.naturalUndrawn = [];
  }
  // 已经有一轮在吐气泡：排队，等它吐完再来。
  //
  // 不排的话两个循环并行，气泡交错着冒——她难过时那两条跟进还没说完，按概率
  // 来的那条就插进来了。生成是快的（几秒），投递是慢的（每句 3–7 秒），所以
  // 服务端那一层挡不住这个，必须在投递这一侧串行化。
  if (opening.naturalPacing === true) {
    if (!Array.isArray(opening.naturalQueue)) opening.naturalQueue = [];
    opening.naturalQueue.push({ segments, offsetsMs, batchStart, unprompted: unprompted === true });
    return;
  }
  // 用户中途开口时，runChatTurn 会把这个值 +1。节奏循环每画一条前都比一次，
  // 变了就收手——否则旧的独白还在每 3-7 秒吐一句，新的回复又插进来，两条流交错。
  const pacingEpoch = Number(opening.naturalPacingEpoch) || 0;
  opening.naturalPacing = true;
  opening.naturalPacingSince = startedAt;
  // She spoke on her own: the sidebar must keep breathing for as long as the
  // lines are paced out, not switch to the working ring the moment the model
  // stops. A reply to the user keeps the ring.
  opening.naturalUnprompted = unprompted === true;
  // Lines whose turn came up while another conversation was on screen. Their
  // moment has already passed, so they are painted at once when this one
  // returns rather than being replayed with fresh pauses.
  opening.naturalUndrawn = [];
  if (typeof renderSessionList === 'function') renderSessionList();
  // 这一轮的第一条之前放一个时间分隔。放在这里而不是循环前，是因为循环
  // 可能因为会话切走而 continue——那样会在错误的 DOM 上留一个孤立的分隔。
  let dividerPlaced = false;
  try {
    for (let index = 0; index < list.length; index += 1) {
      const runtime = rt();
      // 用户插话了：剩下的不再画，连等待也一起取消。
      if (Number(runtime.naturalPacingEpoch) !== pacingEpoch) return;
      const wait = batchStart + list[index].offset - performance.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      // 等待期间也可能被打断，画之前再比一次。
      if (Number(rt().naturalPacingEpoch) !== pacingEpoch) return;
      if (currentSessionId !== sessionAtStart) {
        // Still pacing while hidden: her reply finishes on its own schedule, it
        // just has nowhere to paint. Remember it instead of dropping it.
        rt().naturalUndrawn.push(list[index].text);
        continue;
      }
      // Back on screen: flush whatever came due while hidden, then this line.
      const shown = rt();
      if (shown.naturalUndrawn.length) {
        if (!dividerPlaced) { dividerPlaced = true; appendChatTimeDivider(Date.now()); }
        for (const line of shown.naturalUndrawn) {
          addMessage('assistant', line);
          shown.mountedMessageCount = (Number(shown.mountedMessageCount) || 0) + 1;
        }
        shown.naturalUndrawn = [];
      }
      if (!dividerPlaced) { dividerPlaced = true; appendChatTimeDivider(Date.now()); }
      addMessage('assistant', list[index].text);
      shown.mountedMessageCount = (Number(shown.mountedMessageCount) || 0) + 1;
      scrollToBottom();
    }
  } finally {
    // 无论正常结束、抛错还是提前 return，都必须解锁——否则下一条永远进队列。
    const done = rt();
    done.naturalPacing = false;
    done.naturalPacingSince = 0;
    done.naturalUnprompted = false;
    done.naturalUndrawn = [];
    if (typeof renderSessionList === 'function') renderSessionList();
    // 排队中的下一轮：接着吐，不并排。
    const queued = Array.isArray(done.naturalQueue) ? done.naturalQueue.shift() : null;
    if (queued) void appendNaturalBursts(queued.segments, queued.unprompted, queued.offsetsMs, queued.batchStart);
  }
}

/**
 * Paint the unprompted line while the model is still writing it. One bubble is
 * reused for the whole stream; the final `natural_segments` event replaces it.
 */
function streamNaturalLine(text) {
  const body = String(text || '');
  if (!body) return;
  if (!naturalLineEl || !naturalLineEl.isConnected || naturalLineEl.dataset.sessionId !== currentSessionId) {
    naturalLineEl = addMessage('assistant', '');
    if (naturalLineEl) {
      naturalLineEl.dataset.naturalLine = 'true';
      naturalLineEl.dataset.sessionId = currentSessionId || '';
    }
  }
  if (!naturalLineEl) return;
  const content = naturalLineEl.querySelector('.message-content');
  if (content) content.textContent = body;
  scrollToBottom();
}

/**
 * Append one assistant line that arrived without a user turn (natural chat).
 * The line is already persisted on the server; this only paints it and keeps the
 * mounted-count baseline in step so the next metadata poll does not rebuild a
 * transcript that already contains it.
 */
function appendNaturalLine(text) {
  const body = String(text || '').trim();
  if (!body) return;
  if (naturalLineEl && naturalLineEl.isConnected) {
    const content = naturalLineEl.querySelector('.message-content');
    if (content) content.textContent = body;
    naturalLineEl = null;
  } else {
    addMessage('assistant', body);
  }
  if (currentSessionId) {
    const runtime = runtimeForSession(currentSessionId);
    runtime.mountedMessageCount = (Number(runtime.mountedMessageCount) || 0) + 1;
  }
  scrollToBottom();
}

/** Number of transcript bubbles currently mounted for a session. */
function countRenderedMessages(sessionId) {  if (!sessionId) return 0;
  if (sessionId === visibleSessionId) return visibleChatMessages.querySelectorAll('.message').length;
  const runtime = sessionRuntimes.get(sessionId);
  return runtime ? runtime.fragment.querySelectorAll('.message').length : 0;
}

function applySessionRuntime(sessionId) {
  const runtime = runtimeForSession(sessionId);
  isProcessing = !!runtime.isProcessing;
  currentAssistantMsg = runtime.currentAssistantMsg || null;
  currentToolBlocks = runtime.currentToolBlocks || {};
  currentTaskTimer = runtime.currentTaskTimer || null;
  currentTaskStartedAt = runtime.currentTaskStartedAt || 0;
  currentTaskSummary = runtime.currentTaskSummary || null;
  currentTaskToolCount = runtime.currentTaskToolCount || 0;
  activeChatTurnToken = runtime.activeChatTurnToken || 0;
  latestContextStatus = runtime.latestContextStatus || null;
  isNearChatBottom = runtime.isNearChatBottom !== false;
  promptQueue = runtime.promptQueue || [];
  isDrainingQueue = !!runtime.isDrainingQueue;
  suppressQueueDrain = !!runtime.suppressQueueDrain;
  // Switching to a running conversation must swap in the shortcut tips. A
  // background swap repaints nothing: the visible session's state did not move,
  // and the signature check would run on every SSE event.
  if (sessionId === visibleSessionId) window.IexaComposerHint?.refresh?.();
  return runtime;
}

function snapshotActiveSessionRuntime(detachSurface = false) {
  if (!currentSessionId) return;
  const runtime = runtimeForSession(currentSessionId);
  // Only a user-initiated session switch moves visible DOM into storage.
  // Background SSE updates render against the detached fragment directly.
  if (detachSurface && currentSessionId === visibleSessionId) {
    if (typeof cancelChatFollow === 'function') cancelChatFollow();
    if (typeof clearTurnAnchor === 'function') clearTurnAnchor();
    // Read the viewport BEFORE moving the children: emptying the surface
    // collapses its scroll box, and every read after that point is 0. That is
    // why a reader who had scrolled up came back to the newest line instead of
    // their place - the position was never recorded in the first place.
    // A mount that is still positioning the surface does not own the reader's
    // scroll yet, so its transient offsets are not stored.
    const top = visibleChatMessages.scrollTop;
    const positioning = visibleChatMessages.classList.contains('is-positioning-history');
    while (chatMessages.firstChild) runtime.fragment.appendChild(chatMessages.firstChild);
    if (!positioning) runtime.scrollTop = top;
  }
  runtime.isProcessing = isProcessing;
  runtime.currentAssistantMsg = currentAssistantMsg;
  runtime.currentToolBlocks = currentToolBlocks;
  runtime.currentTaskTimer = currentTaskTimer;
  runtime.currentTaskStartedAt = currentTaskStartedAt;
  runtime.currentTaskSummary = currentTaskSummary;
  runtime.currentTaskToolCount = currentTaskToolCount;
  runtime.activeChatTurnToken = activeChatTurnToken;
  runtime.latestContextStatus = latestContextStatus;
  runtime.isNearChatBottom = isNearChatBottom;
  runtime.promptQueue = promptQueue;
  runtime.isDrainingQueue = isDrainingQueue;
  runtime.suppressQueueDrain = suppressQueueDrain;
  sessionRuntimes.set(currentSessionId, runtime);
}

function mountSessionRuntime(sessionId, surface = visibleChatMessages) {
  const runtime = runtimeForSession(sessionId);
  while (surface.firstChild) surface.removeChild(surface.firstChild);
  surface.appendChild(runtime.fragment);
  chatMessages = surface;
  applySessionRuntime(sessionId);
  if (surface === visibleChatMessages && Number.isFinite(runtime.scrollTop) && !(runtime.historyFollowLatestUntil > Date.now()) && !runtime.forceHistoryLatest) {
    visibleChatMessages.scrollTop = runtime.scrollTop;
  }
}

/**
 * 回到一段已经读过的对话，停在读者离开时的位置。
 *
 * 缓存里的会话一挂载就会被 scrollHistoryToLatest 钉到最底部——那是给冷启动
 * 用的，用在「切走再切回」上就是把人的位置直接扔掉。这里改成一个只认目标
 * 位置的短循环：惰性布局（content-visibility、分页工具输出）会在头几帧改变
 * scrollHeight，所以要像钉底那套一样多复述几次，直到高度稳定；读者一动手
 * 就立刻让位。
 */
function restoreSessionScroll(sessionId, target) {
  const runtime = runtimeForSession(sessionId);
  runtime.historyFollowLatestUntil = 0;
  runtime.forceHistoryLatest = false;
  let frame = 0;
  let previousHeight = -1;
  const startedAt = performance.now();
  const apply = () => {
    if (sessionId !== currentSessionId || sessionId !== visibleSessionId) return;
    if (isChatGestureScrolling()) return;
    visibleChatMessages.scrollTop = target;
    const height = visibleChatMessages.scrollHeight;
    const settled = height === previousHeight;
    previousHeight = height;
    frame += 1;
    runtime.scrollTop = visibleChatMessages.scrollTop;
    if ((frame >= 2 && settled) || performance.now() - startedAt > 600) {
      isNearChatBottom = isChatNearBottom();
      updateScrollToBottomButton();
      return;
    }
    requestAnimationFrame(apply);
  };
  requestAnimationFrame(apply);
}

// History is rendered with lazy layout (content-visibility, Markdown tables,
// paged tool output). A single rAF can target the estimated height, then the
// browser lays out older content and leaves the viewport above the real end.
// Re-pin for a few frames until scrollHeight stops changing.
let historyScrollGeneration = 0;
let cancelHistoryScrollPositioning = null;
function scrollHistoryToLatest(sessionId = currentSessionId) {
  if (!sessionId || sessionId !== currentSessionId || sessionId !== visibleSessionId) return;
  if (typeof cancelHistoryScrollPositioning === 'function') cancelHistoryScrollPositioning();
  const generation = ++historyScrollGeneration;
  const runtime = typeof runtimeForSession === 'function' ? runtimeForSession(sessionId) : null;
  // Keep this intent alive across metadata refreshes and runtime snapshots.
  if (runtime) {
    runtime.historyFollowLatestUntil = Date.now() + 6000;
    runtime.forceHistoryLatest = true;
    // EventSource/focus synchronization can immediately report the current
    // session as changed during cold start. Keep that metadata refresh from
    // rebuilding the just-mounted history surface for a short settling window.
    runtime.startupHistoryLockUntil = Date.now() + 5000;
  }
  let frame = 0;
  let previousHeight = -1;
  let lastHeightChangeAt = performance.now();
  const startedAt = performance.now();
  let resizeObserver = null;
  const timers = [];
  let mutationObserver = null;
  const previousOverflowAnchor = visibleChatMessages.style.overflowAnchor;
  visibleChatMessages.style.overflowAnchor = 'none';
  visibleChatMessages.classList.add('is-positioning-history');
  let cancelled = false;
  const cleanup = (preservePositioning = false) => {
    if (cancelled) return;
    cancelled = true;
    resizeObserver?.disconnect();
    mutationObserver?.disconnect();
    timers.splice(0).forEach((timer) => window.clearTimeout(timer));
    if (!preservePositioning) {
      visibleChatMessages.classList.remove('is-positioning-history');
      visibleChatMessages.style.overflowAnchor = previousOverflowAnchor;
    }
    if (cancelHistoryScrollPositioning === cleanup) cancelHistoryScrollPositioning = null;
  };
  if (typeof cancelHistoryScrollPositioning !== 'undefined') cancelHistoryScrollPositioning = () => cleanup(false);
  /* Hand the viewport back instead of dragging it.
     This loop only exists to land the reader on the newest line after a cold
     start. A turn that was just sent in this view owns the surface instead: its
     send-time anchor borrows the container's bottom padding, so
     `scrollHeight - clientHeight` here points at the bottom of that borrowed
     room rather than at the newest line. Pinning to it walked the transcript
     down through empty space, and the moment the padding was given back the
     browser clamped scrollTop onto the first message: the reader lost their
     place, and with the borrowed room gone there was often nothing left to
     scroll. Keep pinning once the reader takes over with wheel or touch and
     every streamed token drags them back the same way. */
  const abandon = () => {
    cleanup(false);
    if (runtime && generation === historyScrollGeneration) {
      runtime.historyFollowLatestUntil = 0;
      runtime.forceHistoryLatest = false;
    }
  };
  const pin = () => {
    if (cancelled || generation !== historyScrollGeneration || sessionId !== currentSessionId || sessionId !== visibleSessionId) return false;
    if (turnAnchor || isChatGestureScrolling()) { abandon(); return false; }
    visibleChatMessages.scrollTop = Math.max(0, visibleChatMessages.scrollHeight - visibleChatMessages.clientHeight);
    if (runtime) runtime.scrollTop = visibleChatMessages.scrollTop;
    return true;
  };
  const finish = () => {
    if (generation !== historyScrollGeneration) return;
    pin();
    cleanup(false);
    visibleChatMessages.style.overflowAnchor = previousOverflowAnchor;
  if (runtime) {
    runtime.scrollTop = visibleChatMessages.scrollTop;
    runtime.historyFollowLatestUntil = 0;
    runtime.startupHistoryLockUntil = 0;
  }
    isNearChatBottom = true;
    updateScrollToBottomButton();
  };
  const settle = () => {
    if (cancelled || generation !== historyScrollGeneration) return;
    if (sessionId !== currentSessionId || sessionId !== visibleSessionId) {
      cleanup(false);
      return;
    }
    pin();
    const height = visibleChatMessages.scrollHeight;
    frame += 1;
    if (height !== previousHeight) {
      previousHeight = height;
      lastHeightChangeAt = performance.now();
    }
    const now = performance.now();
    if (frame < 8 || (now - lastHeightChangeAt < 220 && now - startedAt < 4200)) {
      requestAnimationFrame(settle);
      return;
    }
    finish();
  };
  if (typeof ResizeObserver === 'function') {
    resizeObserver = new ResizeObserver(() => {
      if (generation !== historyScrollGeneration) return;
      lastHeightChangeAt = performance.now();
      pin();
    });
    resizeObserver.observe(visibleChatMessages);
    if (visibleChatMessages.lastElementChild) resizeObserver.observe(visibleChatMessages.lastElementChild);
  }
  if (typeof MutationObserver === 'function') {
    mutationObserver = new MutationObserver(() => {
      if (generation !== historyScrollGeneration) return;
      lastHeightChangeAt = performance.now();
      requestAnimationFrame(pin);
    });
    mutationObserver.observe(visibleChatMessages, { childList: true, subtree: true, characterData: true });
  }
  [0, 50, 150, 300, 600, 1000, 1500, 2500, 4000].forEach((delay) => {
    timers.push(window.setTimeout(() => {
      if (generation !== historyScrollGeneration) return;
      pin();
      if (delay >= 4000) finish();
    }, delay));
  });
  requestAnimationFrame(settle);
}

function restoreVisibleSessionRuntime(sessionId) {
  currentSessionId = sessionId;
  chatMessages = visibleChatMessages;
  applySessionRuntime(sessionId);
}

function withSessionRuntime(sessionId, work) {
  if (!sessionId || sessionId === currentSessionId) return work();
  const previousVisibleSessionId = currentSessionId;
  const previousSurface = chatMessages;
  snapshotActiveSessionRuntime();
  currentSessionId = sessionId;
  const runtime = runtimeForSession(sessionId);
  chatMessages = sessionId === visibleSessionId ? visibleChatMessages : runtime.fragment;
  applySessionRuntime(sessionId);
  try { return work(); }
  finally {
    snapshotActiveSessionRuntime();
    currentSessionId = previousVisibleSessionId;
    chatMessages = previousSurface;
    applySessionRuntime(previousVisibleSessionId);
    // The visible session's controls were never touched while the background
    // fragment updated. Avoid rebuilding the composer/sidebar for every SSE
    // delta, which steals focus and makes concurrent chats visibly jump.
  }
}

function syncActiveSessionUI() {
  const runtime = sessionRuntimes.get(currentSessionId);
  const processing = runtime ? !!runtime.isProcessing : isProcessing;
  isProcessing = processing;
  stopBtn.style.display = processing ? 'flex' : 'none';
  stopBtn.disabled = processing && !!runtime?.turnStopPending;
  if (stopBtn.disabled) stopBtn.setAttribute('aria-busy', 'true'); else stopBtn.removeAttribute('aria-busy');
  sendBtn.style.display = processing ? 'none' : 'flex';
  sendBtn.disabled = false;
  chatInput.disabled = false;
  if (typeof attachBtn !== 'undefined' && attachBtn) attachBtn.disabled = false;
  statusDot.className = processing ? 'status-dot processing' : 'status-dot';
  setStatusText(stopBtn.disabled ? '正在停止…' : IexaI18n.t(processing ? 'msg.processing' : 'msg.ready'));
  if (latestContextStatus) applySessionContextStatus(currentSessionId);
  else resetContextStatus();
  updateComposerForQueue();
  updateScrollToBottomButton();
  renderSessionList();
}

// =============================================================================
// Navigation
// =============================================================================

// Inactive views stay mounted but are zero-sized (`.view` in styles.css), which
// means the chat surface has no scrollable overflow while it is hidden: the
// browser clamps scrollTop to 0 and the transcript would come back at its first
// message. Remember the offset - and whether the user was following the newest
// message - before the view is deactivated, and put it back once the view has
// geometry again.
let chatViewScrollMemory = null;

function chatViewIsActive() {
  const view = document.getElementById('view-chat');
  return !view || view.classList.contains('active');
}

function captureChatViewScroll() {
  if (!visibleChatMessages || !chatViewIsActive()) return;
  // A surface whose content fits its viewport reports equal heights; sampling
  // then would store the collapsed offset instead of the user's place.
  if (visibleChatMessages.scrollHeight <= visibleChatMessages.clientHeight) return;
  chatViewScrollMemory = {
    sessionId: currentSessionId,
    top: visibleChatMessages.scrollTop,
    atBottom: isChatNearBottom(),
  };
}

function restoreChatViewScroll() {
  const memory = chatViewScrollMemory;
  chatViewScrollMemory = null;
  if (!memory || memory.sessionId !== currentSessionId) return;
  const apply = () => {
    if (!chatViewIsActive() || memory.sessionId !== currentSessionId) return;
    if (memory.atBottom) {
      scrollToBottom(true);
      return;
    }
    visibleChatMessages.scrollTop = memory.top;
    isNearChatBottom = isChatNearBottom();
    updateScrollToBottomButton();
  };
  // The reactivated view needs one frame of layout before scrollTop sticks.
  requestAnimationFrame(apply);
}

// The stylesheet only suppresses motion when the OS asks for it and the user
// has not overridden with "full" (see the reduced-motion blocks in
// workbench.css). Ask the same question here: adding the entry class when no
// animation can run leaves it on the pane for 400ms, and the next switch then
// pays for a forced layout to restart an animation nobody sees.
function viewAnimationsEnabled() {
  if (window.IexaMotion) return !window.IexaMotion.reduced();
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  return !reduced || getMotionMode() === 'full';
}

// Each pane refreshes its own data on first show. The map exists so the click
// handler stays a switch instead of eight ifs, and so the refresh can be run
// after the frame instead of inside the click task.
const VIEW_REFRESH = {
  settings: () => loadSettings(),
  skills: () => loadSkillsList(),
  soul: () => loadSoul(),
  'token-calculator': () => loadUsageInsights(),
  // Paint the cached rows first; a response that matches what is already on
  // screen then changes no DOM at all.
  scheduled: () => { renderScheduledTasks(); loadScheduledTasks(); },
  mcp: () => loadMcpServers(),
  plugins: () => loadPlugins(),
  pet: () => loadPetSnapshot().then(petRender).catch((error) => {
    if (petAccessDenied(error)) return;
    window.IexaDialogs?.alert?.(error.message || '无法读取桌宠状态');
  }),
  sync: () => loadMobileBridge(),
  doc: () => window.IexaDoc?.init(),
};

document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const view = btn.dataset.view;
    const chatWasActive = chatViewIsActive();
    if (view !== 'chat' && chatWasActive) captureChatViewScroll();
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b === btn));
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    const panel = document.getElementById(`view-${view}`);
    if (panel) {
      panel.classList.add('active');
      // Replay the entry animation on every switch, but never on first paint:
      // a running animation puts the whole view on its own composited layer,
      // and anything measured during that window comes back a subpixel off.
      //
      // The reflow is only needed when the class is still applied (a second
      // switch inside the 180ms animation). Doing it unconditionally forced a
      // synchronous layout of the whole pane - for the chat transcript that is
      // tens of thousands of nodes - before the frame could be committed, which
      // is the stall that made switching feel heavy. With motion off entirely
      // there is nothing to restart, so the class is not applied at all.
      if (viewAnimationsEnabled()) {
        const restart = panel.classList.contains('is-entering');
        panel.classList.remove('is-entering');
        if (restart) void panel.offsetWidth;
        panel.classList.add('is-entering');
        const clearEntering = () => panel.classList.remove('is-entering');
        panel.addEventListener('animationend', clearEntering, { once: true });
        setTimeout(clearEntering, 400);
      } else {
        panel.classList.remove('is-entering');
      }
    }
    if (view === 'chat' && !chatWasActive) restoreChatViewScroll();
    closeMobileDrawers();

    // Load the pane's data. This stays in the click task on purpose: moving it
    // behind requestAnimationFrame was measured and changed nothing - the
    // switch already pays for the pane's layout, and the fetches are async
    // anyway - while it made "click then look" race the loader.
    const refresh = VIEW_REFRESH[view];
    if (refresh) refresh();
  });
});

// =============================================================================
// SOUL.md — persistent assistant identity and personality
// =============================================================================

let soulSaving = false;
let soulState = { metadata: { name: '', style: '', lang: 'auto' }, body: '' };
let soulSaveFeedbackTimer = null;

function soulName() {
  const stored = String(soulState?.metadata?.name || '').trim();
  // 这个名字只用于界面（侧边栏标题、消息标签），不写入 SOUL.md、不进提示词。
  // SOUL.md 里的 name 现在默认为空，没设名字时界面用产品自己的品牌名顶上，
  // 免得侧边栏和每条消息的标签变成空白。早期版本把品牌写成全大写（IEXA）的，
  // 同样按"未设置"处理。
  if (!stored || stored === 'IEXA') return 'iExA';
  return stored;
}

function estimateSoulTokens(text) {
  let count = 0;
  let inWord = false;
  for (const char of String(text || '')) {
    const code = char.codePointAt(0) || 0;
    const cjk = (code >= 0x3400 && code <= 0x4DBF)
      || (code >= 0x4E00 && code <= 0x9FFF)
      || (code >= 0x20000 && code <= 0x323AF)
      || (code >= 0x3040 && code <= 0x31FF)
      || (code >= 0xAC00 && code <= 0xD7AF)
      || (code >= 0x1100 && code <= 0x11FF)
      || (code >= 0x3130 && code <= 0x318F)
      || (code >= 0x3000 && code <= 0x303F)
      || (code >= 0xFF00 && code <= 0xFFEF);
    if (cjk) {
      if (inWord) { count++; inWord = false; }
      count++;
    } else if (/\s/u.test(char)) {
      if (inWord) { count++; inWord = false; }
    } else {
      inWord = true;
    }
  }
  return count + (inWord ? 1 : 0);
}

function soulFormValue() {
  return {
    metadata: {
      // 不再默认填 'iExA'：输入框空着就存空，否则每次保存都会把品牌名写回
      // SOUL.md，删掉 workspace 重建之后也还是它。
      name: document.getElementById('soulName')?.value || '',
      style: document.getElementById('soulStyle')?.value || '',
      lang: document.getElementById('soulLanguage')?.value || 'auto',
    },
    body: document.getElementById('soulBody')?.value || '',
  };
}

function applySoulIdentity() {
  const name = soulName();
  const brand = document.getElementById('brandName');
  if (brand) brand.textContent = name;
  document.querySelectorAll('.message.assistant .message-label').forEach((label) => { label.textContent = name; });
  const welcome = chatMessages?.querySelector('.welcome');
  if (welcome) {
    const title = welcome.querySelector('h2');
    // Natural chat owns its own opening line; the product headline would
    // overwrite it on every soul refresh.
    if (title && !welcome.classList.contains('is-natural')) title.textContent = IexaI18n.t('ui.startNow');
  }
}

function updateSoulPreview() {
  const value = soulFormValue();
  const name = String(value.metadata.name || '').trim();
  const style = String(value.metadata.style || '').trim();
  const nameEl = document.getElementById('soulPreviewName');
  const styleEl = document.getElementById('soulPreviewStyle');
  if (nameEl) nameEl.textContent = name || '（未设置）';
  if (styleEl) styleEl.textContent = style || '未设置风格';
  const body = document.getElementById('soulBody');
  const count = estimateSoulTokens(body?.value || '');
  const countEl = document.getElementById('soulTokenCount');
  const saveBtn = document.getElementById('soulSaveBtn');
  if (countEl) {
    countEl.textContent = `约 ${formatTokenCount(count)} tokens`;
    countEl.classList.remove('is-over-limit');
  }
  if (saveBtn) saveBtn.disabled = soulSaving;
}

/** Keep the personality editor compact for short prompts and grow it naturally
 * as the user adds new lines. The containing Soul page supplies the scroll. */
function autoResizeSoulBody() {
  const body = document.getElementById('soulBody');
  if (!body) return;
  body.style.height = 'auto';
  body.style.height = `${Math.max(220, body.scrollHeight)}px`;
}

function showSoulResult(message, isError = false) {
  const result = document.getElementById('soulResult');
  if (!result) return;
  result.textContent = message;
  result.classList.toggle('is-error', isError);
  result.style.display = 'block';
}

/** Immediate, visible save feedback beside the toolbar action. The detailed
 * message remains in the page footer as a secondary status record. */
function setSoulSaveFeedback(message = '', state = '') {
  const status = document.getElementById('soulSaveStatus');
  const button = document.getElementById('soulSaveBtn');
  const label = button?.querySelector('.soul-save-button-label');
  if (soulSaveFeedbackTimer) {
    clearTimeout(soulSaveFeedbackTimer);
    soulSaveFeedbackTimer = null;
  }
  if (status) {
    status.textContent = message;
    status.className = `soul-save-status${state ? ` is-${state}` : ''}`;
  }
  if (button) {
    button.classList.toggle('is-saving', state === 'saving');
    button.classList.toggle('is-saved', state === 'success');
    button.classList.toggle('is-error', state === 'error');
    button.setAttribute('aria-busy', String(state === 'saving'));
  }
  if (label) label.textContent = state === 'saving' ? '保存中…' : state === 'success' ? '已保存' : state === 'error' ? '保存失败' : '保存';
  if (state === 'success' || state === 'error') {
    soulSaveFeedbackTimer = setTimeout(() => setSoulSaveFeedback(), 2600);
  }
}

function populateSoulForm(data) {
  soulState = {
    metadata: {
      name: data?.metadata?.name || 'iExA',
      style: data?.metadata?.style || '',
      lang: data?.metadata?.lang || 'auto',
    },
    body: data?.body || '',
  };
  const name = document.getElementById('soulName');
  const style = document.getElementById('soulStyle');
  const lang = document.getElementById('soulLanguage');
  const body = document.getElementById('soulBody');
  if (name) name.value = soulState.metadata.name;
  if (style) style.value = soulState.metadata.style;
  if (lang) {
    const hasOption = [...lang.options].some((option) => option.value === soulState.metadata.lang);
    lang.value = hasOption ? soulState.metadata.lang : 'auto';
  }
  if (body) body.value = soulState.body;
  const path = document.getElementById('soulFilePath');
  if (path) path.textContent = data?.path ? `SOUL.md · ${data.path}` : '';
  updateSoulPreview();
  autoResizeSoulBody();
  applySoulIdentity();
}

async function loadSoul() {
  void window.iexaPromptSettings?.loadScope();
  try {
    const response = await fetch(`${API_BASE}/api/soul`, { cache: 'no-store' });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '灵魂配置加载失败');
    populateSoulForm(data);
    const result = document.getElementById('soulResult');
    if (result) result.style.display = 'none';
  } catch (error) {
    showSoulResult(error?.message || String(error), true);
  }
}

async function saveSoul() {
  const value = soulFormValue();
  if (soulSaving) return;
  soulSaving = true;
  const button = document.getElementById('soulSaveBtn');
  if (button) button.disabled = true;
  setSoulSaveFeedback('正在写入 SOUL.md', 'saving');
  try {
    const response = await fetch(`${API_BASE}/api/soul`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(value),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '灵魂配置保存失败');
    populateSoulForm(data);
    setSoulSaveFeedback('已保存', 'success');
    showSoulResult('已保存。后续对话将使用新的身份和人格。');
  } catch (error) {
    setSoulSaveFeedback('保存失败', 'error');
    showSoulResult(error?.message || String(error), true);
  } finally {
    soulSaving = false;
    updateSoulPreview();
  }
}

async function restoreSoul() {
  if (!(await window.IexaDialogs.confirm('恢复默认灵魂？当前身份和人格提示词将被替换。'))) return;
  try {
    const response = await fetch(`${API_BASE}/api/soul/restore`, { method: 'POST' });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '恢复默认灵魂失败');
    populateSoulForm(data);
    showSoulResult('已恢复默认灵魂。');
  } catch (error) {
    showSoulResult(error?.message || String(error), true);
  }
}

function initSoulUI() {
  if (window.IexaPromptSettings && !window.iexaPromptSettings) window.iexaPromptSettings = new window.IexaPromptSettings({ apiBase: API_BASE, getSessionId: () => currentSessionId });
  ['soulName', 'soulStyle', 'soulLanguage', 'soulBody'].forEach((id) => {
    document.getElementById(id)?.addEventListener('input', () => {
      if (id === 'soulBody') autoResizeSoulBody();
      updateSoulPreview();
    });
    document.getElementById(id)?.addEventListener('change', updateSoulPreview);
  });
  document.getElementById('soulSaveBtn')?.addEventListener('click', () => saveSoul());
  document.getElementById('soulRestoreBtn')?.addEventListener('click', () => restoreSoul());
}

// =============================================================================
// Search
// =============================================================================

// Debounce handle for the live session search.
let searchTimer = null;

searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    // An explicit search must not wait for the debounce that is already queued.
    clearTimeout(searchTimer);
    void performSearch();
  }
});

searchInput.addEventListener('input', () => {
  const q = searchInput.value.trim();
  searchClear.style.display = q ? 'flex' : 'none';
  if (!q) {
    clearTimeout(searchTimer);
    searchResults.style.display = 'none';
    sessionsList.style.display = '';
    return;
  }
  // Filter while typing. Waiting for Enter made the field look inert: the only
  // visible reaction to typing was the clear button appearing.
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { void performSearch(); }, 200);
});

searchClear.addEventListener('click', () => {
  searchInput.value = '';
  searchClear.style.display = 'none';
  searchResults.style.display = 'none';
  sessionsList.style.display = '';
  searchInput.focus();
});

async function performSearch() {
  const q = searchInput.value.trim();
  if (!q) {
    searchResults.style.display = 'none';
    sessionsList.style.display = '';
    return;
  }

  try {
    const resp = await fetch(`${API_BASE}/api/search?q=${encodeURIComponent(q)}`);
    const data = await resp.json();
    // Typing continues while the request is in flight; a late answer for an
    // older query must not overwrite the newer one.
    if (searchInput.value.trim() !== q) return;
    const results = data.results || [];

    if (results.length === 0) {
      searchResults.innerHTML = '<div class="search-no-results">未找到结果</div>';
    } else {
      searchResults.innerHTML = results.map(r => `
        <div class="search-result-item" data-ui-action="switchSession" data-ui-arg="${escapeHtml(r.session.id)}">
          <div class="search-result-title">${escapeHtml(r.session.title)}</div>
          ${r.matches.map(m => `
            <div class="search-result-snippet${Number.isInteger(m.index) && m.index >= 0 ? ' is-hittable' : ''}"
              ${Number.isInteger(m.index) && m.index >= 0 ? `role="button" tabindex="0" title="跳转到这条消息" data-ui-action="openSearchHit" data-ui-arg="${escapeHtml(r.session.id)}:${m.index}"` : ''}><span class="search-role">${m.role === 'user' ? uiIcon('user') : m.role === 'title' ? uiIcon('edit') : uiIcon('bot')}</span> ${highlightMatch(m.snippet, q)}</div>
          `).join('')}
        </div>
      `).join('');
    }

    searchResults.style.display = 'block';
    sessionsList.style.display = 'none';
    searchClear.style.display = 'flex';
  } catch (err) {
    console.error('Search failed:', err);
  }
}

function highlightMatch(text, query) {
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`(${escaped})`, 'gi');
  return escapeHtml(text).replace(regex, '<em>$1</em>');
}

/**
 * Open the session a search snippet came from and scroll to that message.
 *
 * The persisted transcript is authoritative, while the DOM exposes
 * `data-message-index` for every rendered message. Switching sessions can take
 * a frame or two (history fetch + mount), so poll briefly instead of guessing a
 * fixed delay, then flash the target so the eye lands on the right turn.
 */
async function openSearchHit(value) {
  const raw = String(value || '');
  const separator = raw.lastIndexOf(':');
  if (separator <= 0) return;
  const sessionId = raw.slice(0, separator);
  const messageIndex = Number(raw.slice(separator + 1));
  if (!sessionId) return;
  await switchSession(sessionId);
  if (!Number.isInteger(messageIndex) || messageIndex < 0) return;
  for (let attempt = 0; attempt < 40; attempt++) {
    const target = chatMessages.querySelector(`.message[data-message-index="${messageIndex}"]`);
    if (target) {
      target.scrollIntoView({ block: 'center', behavior: 'smooth' });
      target.classList.remove('search-hit-flash');
      void target.offsetWidth; // restart the animation when the same hit is clicked twice
      target.classList.add('search-hit-flash');
      window.setTimeout(() => target.classList.remove('search-hit-flash'), 2400);
      return;
    }
    await new Promise(resolve => window.setTimeout(resolve, 100));
  }
}

searchResults.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const snippet = event.target.closest?.('.search-result-snippet[data-ui-action]');
  if (!snippet) return;
  event.preventDefault();
  openSearchHit(snippet.dataset.uiArg).catch(console.error);
});

// =============================================================================
// Chat Input
// =============================================================================

const chatComposition = window.IexaComposerInput.bind(chatInput);
chatInput.addEventListener('keydown', (e) => {
  if (chatComposition.isComposing(e)) return;
  const menu = document.getElementById('slashMenu');
  const menuOpen = menu && menu.style.display !== 'none' && menu.querySelector('.slash-item');
  // Esc stops a running turn, matching the stop button (and Codex).
  if (e.key === 'Escape' && isProcessing && !menuOpen) {
    e.preventDefault();
    void stopProcessing();
    return;
  }
  if (e.key === 'Enter' && (!e.shiftKey || isFollowUpModifier(e))) {
    if (menuOpen) {
      return; // handled by slash menu listener
    }
    e.preventDefault();
    sendMessage(e);
  }
});

// Auto-resize textarea (capsule stays compact, grows up to max)
chatInput.addEventListener('input', () => {
  chatInput.style.height = 'auto';
  chatInput.style.height = Math.min(chatInput.scrollHeight, 160) + 'px';
  updateSlashMenu();
});

chatInput.addEventListener('keydown', (e) => {
  if (chatComposition.isComposing(e)) return;
  const menu = document.getElementById('slashMenu');
  if (menu && menu.style.display !== 'none' && menu.querySelector('.slash-item')) {
    if (e.key === 'Escape') {
      hideSlashMenu();
      return;
    }
    if (e.key === 'Tab' || (e.key === 'Enter' && menu.querySelector('.slash-item.active'))) {
      const active = menu.querySelector('.slash-item.active') || menu.querySelector('.slash-item');
      if (active) {
        e.preventDefault();
        if (active.dataset.kind === 'command') runSlashCommand(active.dataset.value || '');
        else applySlashSkill(active.dataset.value || '');
      }
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const items = [...menu.querySelectorAll('.slash-item')];
      let idx = items.findIndex((el) => el.classList.contains('active'));
      if (idx < 0) idx = 0;
      else idx = e.key === 'ArrowDown' ? (idx + 1) % items.length : (idx - 1 + items.length) % items.length;
      items.forEach((el) => el.classList.remove('active'));
      items[idx].classList.add('active');
    }
  }
});

// Native streaming speech input: explicit lifecycle prevents stuck starts/stops.
(() => {
  let recognition = null, voiceState = 'idle', baseText = '', interimText = '', internalUpdate = false, stopTimer = null, startSequence = 0;
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const setVoiceState = (state, message) => {
    voiceState = state;
    if (!voiceBtn) return;
    voiceBtn.dataset.voiceState = state; voiceBtn.classList.toggle('is-listening', state === 'listening' || state === 'starting' || state === 'stopping');
    voiceBtn.classList.toggle('is-stopping', state === 'stopping');
    voiceBtn.setAttribute('aria-label', state === 'listening' || state === 'starting' ? '停止语音输入' : '开始语音输入');
    voiceBtn.title = message || (state === 'listening' ? '停止语音输入' : state === 'starting' ? '正在启动语音输入' : '语音输入');
    voiceBtn.setAttribute('aria-pressed', String(state === 'listening' || state === 'starting' || state === 'stopping'));
  };
  if (!SpeechRecognition) { voiceBtn?.setAttribute('hidden', ''); return; }
  recognition = new SpeechRecognition(); recognition.continuous = true; recognition.interimResults = true; recognition.lang = navigator.language?.toLowerCase().startsWith('zh') ? 'zh-CN' : (navigator.language || 'en-US');
  recognition.onstart = () => { clearTimeout(stopTimer); if (voiceState !== 'starting') { recognition.abort(); return; } voiceState = 'listening'; baseText = chatInput.value.trimEnd(); interimText = ''; setVoiceState('listening', '正在聆听，点击停止'); chatInput.classList.add('is-voice-live'); chatInput.focus(); };
  recognition.onresult = event => { let finalText = '', liveText = ''; for (let i = event.resultIndex; i < event.results.length; i++) { const text = event.results[i][0].transcript; if (event.results[i].isFinal) finalText += text; else liveText += text; } if (finalText) baseText = `${baseText}${baseText ? ' ' : ''}${finalText}`; interimText = liveText; internalUpdate = true; chatInput.value = `${baseText}${interimText ? `${baseText ? ' ' : ''}${interimText}` : ''}`; chatInput.dispatchEvent(new Event('input', { bubbles: true })); internalUpdate = false; };
  recognition.onerror = event => { clearTimeout(stopTimer); const intentional = voiceState === 'stopping' || event.error === 'aborted'; voiceState = 'idle'; chatInput.classList.remove('is-voice-live'); if (!intentional) { setVoiceState('error', event.error === 'not-allowed' ? IexaI18n.t('voice.denied') : IexaI18n.t('voice.failed', { error: event.error })); setStatusText(event.error === 'not-allowed' ? IexaI18n.t('voice.deniedHint') : IexaI18n.t('voice.failed', { error: event.error })); } else setVoiceState('idle', IexaI18n.t('voice.input')); };
  recognition.onend = () => { clearTimeout(stopTimer); const wasStopping = voiceState === 'stopping'; interimText = ''; chatInput.classList.remove('is-voice-live'); if (voiceState === 'error') return; setVoiceState('idle', wasStopping ? '语音输入已停止' : '语音输入'); };
  voiceBtn?.addEventListener('click', async event => {
    event.preventDefault(); event.stopPropagation();
    if (voiceState === 'listening' || voiceState === 'starting') {
      ++startSequence; setVoiceState('stopping', '正在停止语音输入');
      try { recognition.stop(); } catch {}
      stopTimer = setTimeout(() => { try { recognition.abort(); } catch {} chatInput.classList.remove('is-voice-live'); setVoiceState('idle', '语音输入已停止'); }, 700);
      return;
    }
    if (voiceState === 'stopping') return;
    const sequence = ++startSequence;
    setVoiceState('starting', '正在启动语音输入');
    let permission;
    try { permission = await navigator.permissions?.query?.({ name: 'microphone' }); } catch {}
    if (sequence !== startSequence || voiceState !== 'starting') return;
    if (permission?.state === 'denied') {
      setVoiceState('error', IexaI18n.t('voice.denied'));
      setStatusText(IexaI18n.t('voice.deniedHint'));
      return;
    }
    try { recognition.start(); } catch { setVoiceState('error', '语音输入启动失败'); }
  });
  window.addEventListener('beforeunload', () => { ++startSequence; try { recognition.abort(); } catch {} });
})();

sendBtn.addEventListener('click', sendMessage);
const followUpModeSelect = document.getElementById('followUpModeSelect');
if (followUpModeSelect) {
  followUpModeSelect.value = followUpMode;
  followUpModeSelect.addEventListener('change', () => {
    const next = followUpModeSelect.value;
    followUpMode = FOLLOW_UP_MODES.includes(next) ? next : 'interrupt';
    localStorage.setItem(FOLLOW_UP_MODE_KEY, followUpMode);
    updateComposerForQueue();
  });
}
stopBtn.addEventListener('click', () => { void stopProcessing(); });
document.getElementById('pausedResume')?.addEventListener('click', () => { void resumeProcessing(); });
document.getElementById('pausedEnd')?.addEventListener('click', () => { void stopProcessing({ hard: true }); });

// Screenshot capture: the module owns the overlay, this only opens it.
screenshotBtn?.addEventListener('click', () => { window.IexaScreenshot?.start(); });
document.addEventListener('keydown', (event) => {
  if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.key.toLowerCase() !== 's') return;
  if (!screenshotBtn || screenshotBtn.disabled) return;
  event.preventDefault();
  window.IexaScreenshot?.start();
});

function sendQuick(text) {
  pendingAttachments = [];
  renderAttachPreview();
  chatInput.value = text;
  sendMessage();
}

// =============================================================================
// Attachments
// =============================================================================

const MAX_ATTACHMENTS = 8;
const MAX_ATTACH_BYTES = 8 * 1024 * 1024; // 8MB per file
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
const MAX_ATTACH_TOTAL_BYTES = 256 * 1024 * 1024; // decoded attachment total
const UPLOAD_CHUNK_BYTES = 4 * 1024 * 1024;
const TEXT_EXTS = new Set([
  'txt', 'md', 'json', 'js', 'ts', 'tsx', 'jsx', 'py', 'html', 'css', 'xml', 'csv',
  'log', 'yml', 'yaml', 'toml', 'ini', 'cfg', 'conf', 'sh', 'bat', 'ps1', 'sql',
  'c', 'cpp', 'h', 'hpp', 'java', 'go', 'rs', 'rb', 'php', 'swift', 'kt', 'vue',
  'svelte', 'env', 'gitignore', 'dockerfile',
]);

/** @type {{ id: string, name: string, mime: string, size: number, kind: 'image'|'text'|'file', dataUrl?: string, text?: string }[]} */
let pendingAttachments = [];

const attachBtn = document.getElementById('attachBtn');
const attachInput = document.getElementById('attachInput');
const attachPreview = document.getElementById('attachPreview');
const chatInputArea = document.querySelector('.chat-input-area');

if (attachBtn && attachInput) {
  attachBtn.addEventListener('click', () => attachInput.click());
  attachInput.addEventListener('change', async () => {
    if (attachInput.files && attachInput.files.length) {
      await addFiles(attachInput.files);
      attachInput.value = '';
    }
  });
}

// Paste images / files into chat
chatInput.addEventListener('paste', async (e) => {
  const items = e.clipboardData && e.clipboardData.items;
  if (!items) return;
  const files = [];
  for (const item of items) {
    if (item.kind === 'file') {
      const f = item.getAsFile();
      if (f) files.push(f);
    }
  }
  if (files.length) {
    e.preventDefault();
    await addFiles(files);
  }
});

// Drag & drop
if (chatInputArea) {
  ['dragenter', 'dragover'].forEach((ev) => {
    chatInputArea.addEventListener(ev, (e) => {
      e.preventDefault();
      e.stopPropagation();
      chatInputArea.classList.add('drag-over');
    });
  });
  ['dragleave', 'drop'].forEach((ev) => {
    chatInputArea.addEventListener(ev, (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (ev === 'dragleave') chatInputArea.classList.remove('drag-over');
    });
  });
  chatInputArea.addEventListener('drop', async (e) => {
    chatInputArea.classList.remove('drag-over');
    const files = e.dataTransfer && e.dataTransfer.files;
    if (files && files.length) await addFiles(files);
  });
}

async function addFiles(fileList) {
  const files = Array.from(fileList);
  for (const file of files) {
    if (pendingAttachments.length >= MAX_ATTACHMENTS) {
      addError(`最多添加 ${MAX_ATTACHMENTS} 个附件。`);
      break;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      addError(`「${file.name}」超过 100MB，已跳过。`);
      continue;
    }
    const pendingBytes = pendingAttachments.reduce((sum, item) => sum + (Number(item.size) || 0), 0);
    if (pendingBytes + file.size > MAX_ATTACH_TOTAL_BYTES) {
      addError(`附件总大小超过 32MB，「${file.name}」已跳过。`);
      continue;
    }
    try {
      const att = await readFileAsAttachment(file);
      pendingAttachments.push(att);
    } catch (err) {
      addError(`无法读取「${file.name}」：${err.message || err}`);
    }
  }
  renderAttachPreview();
}

function readFileAsAttachment(file) {
  return new Promise((resolve, reject) => {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    const isImage = (file.type || '').startsWith('image/') ||
      ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'].includes(ext);
    const isText = (file.type || '').startsWith('text/') ||
      file.type === 'application/json' ||
      TEXT_EXTS.has(ext);

    // Large files are uploaded in chunks at send time. Keep only the browser
    // File handle here instead of reading tens of MB into a data URL/string.
    if (file.size > MAX_ATTACH_BYTES) {
      resolve({
        id: 'att_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
        name: file.name,
        mime: file.type || (isImage ? guessImageMime(ext) : isText ? 'text/plain' : 'application/octet-stream'),
        size: file.size,
        kind: isImage ? 'image' : isText ? 'text' : 'file',
        file,
        large: true,
      });
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取失败'));

    if (isImage) {
      reader.onload = () => {
        resolve({
          id: 'att_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
          name: file.name,
          mime: file.type || guessImageMime(ext),
          size: file.size,
          kind: 'image',
          dataUrl: reader.result,
        });
      };
      reader.readAsDataURL(file);
    } else if (isText) {
      reader.onload = () => {
        resolve({
          id: 'att_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
          name: file.name,
          mime: file.type || 'text/plain',
          size: file.size,
          kind: 'text',
          text: reader.result,
        });
      };
      reader.readAsText(file);
    } else {
      // Binary: still send as base64 so backend can save to workspace
      reader.onload = () => {
        resolve({
          id: 'att_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
          name: file.name,
          mime: file.type || 'application/octet-stream',
          size: file.size,
          kind: 'file',
          dataUrl: reader.result,
        });
      };
      reader.readAsDataURL(file);
    }
  });
}

function guessImageMime(ext) {
  const map = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' };
  return map[ext] || 'image/png';
}

function removeAttachment(id) {
  pendingAttachments = pendingAttachments.filter((a) => a.id !== id);
  renderAttachPreview();
}

function renderAttachPreview() {
  if (!attachPreview) return;
  if (pendingAttachments.length === 0) {
    attachPreview.style.display = 'none';
    attachPreview.innerHTML = '';
    return;
  }
  attachPreview.style.display = 'flex';
  attachPreview.innerHTML = pendingAttachments.map((a) => {
    const previewable = a.kind === 'image' && Boolean(a.dataUrl);
    const thumb = previewable
      ? `<img src="${a.dataUrl}" alt="">`
      : `<span class="attach-chip-icon">${uiIcon(a.kind === 'text' ? 'file' : 'box')}</span>`;
    const chipClass = previewable ? 'attach-chip is-previewable' : 'attach-chip';
    const chipAttrs = previewable
      ? ` role="button" tabindex="0" aria-label="预览图片 ${escapeHtml(a.name)}"`
      : '';
    return `
      <div class="${chipClass}" data-id="${a.id}"${chipAttrs}>
        ${thumb}
        <span class="attach-chip-name" title="${escapeHtml(a.name)}">${escapeHtml(a.name)}</span>
        <button type="button" class="attach-chip-remove" data-ui-action="removeAttachment" data-ui-arg="${escapeHtml(a.id)}" title="移除附件" aria-label="移除附件">${uiIcon('close')}</button>
      </div>
    `;
  }).join('');

  // An image chip opens the same full-size preview the transcript uses; the
  // remove button must not trigger it.
  attachPreview.querySelectorAll('.attach-chip.is-previewable').forEach((chip) => {
    const open = () => {
      const attachment = pendingAttachments.find((item) => item.id === chip.dataset.id);
      if (attachment && attachment.dataUrl) {
        window.openImagePreview?.(attachment.dataUrl, attachment.name, chip.querySelector('img'));
      }
    };
    chip.addEventListener('click', (event) => {
      if (event.target.closest('.attach-chip-remove')) return;
      open();
    });
    chip.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      open();
    });
  });
}

function clearAttachments() {
  pendingAttachments = [];
  renderAttachPreview();
}

// Expose for inline onclick
window.removeAttachment = removeAttachment;

// =============================================================================
// Send Message
// =============================================================================

// =============================================================================
// Prompt Queue (iOS-style insert-while-busy)
// =============================================================================

function makeQueueId() {
  return 'q_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

function cloneAttachments(list) {
  return (list || []).map((a) => Object.assign({}, a));
}

/** Status line for whatever is waiting on this conversation. */
function followUpStatusText() {
  if (sessionRuntimes.get(currentSessionId)?.turnStopPending) return '正在停止…';
  const waiting = promptQueue.filter((p) => p.sessionId === currentSessionId);
  if (!waiting.length) return '处理中...';
  const mode = waiting[waiting.length - 1].mode || followUpMode;
  const meta = FOLLOW_UP_MODE_META[mode] || FOLLOW_UP_MODE_META.interrupt;
  return meta.count(waiting.length);
}

/** Enqueue a user prompt while agent is busy — show dashed bubble, run later. */
function enqueuePrompt(opts) {
  const message = chatInput.value.trim();
  const attachments = cloneAttachments(pendingAttachments);
  if ((!message && attachments.length === 0) || !isProcessing) return;
  if (!currentSessionId) return;

  dismissWelcome();

  const displayText = message || (attachments.length
    ? ('（附件：' + attachments.map((a) => a.name).join('、') + '）')
    : '');
  const interrupt = !!(opts && opts.interrupt);
  const mode = interrupt ? 'interrupt' : (opts && opts.mode) || followUpMode;

  const id = makeQueueId();
  promptQueue.push({
    id: id,
    sessionId: currentSessionId,
    text: message || displayText,
    displayText: displayText,
    attachments: attachments,
    mode: mode,
  });
  if (interrupt) {
    // An immediate insert jumps ahead of anything already waiting.
    const queued = promptQueue.pop();
    if (queued) promptQueue.unshift(queued);
  }

  const el = addMessage('user', displayText, attachments, { queued: true, queueId: id });
  el.dataset.queueId = id;
  if (interrupt) {
    // This bubble is not waiting for the turn to end; it is taking over.
    el.classList.add('is-interrupting');
    el.querySelector('.queued-badge')?.remove();
    const badge = document.createElement('div');
    badge.className = 'steer-badge';
    badge.innerHTML = '<span class="steer-badge-icon">↳</span>'
      + '<span class="steer-badge-text">立即插入 · 等待当前步骤结束</span>';
    el.appendChild(badge);
  }

  chatInput.value = '';
  chatInput.style.height = 'auto';
  clearAttachments();
  // Assigning .value fires no input event, and the overlay owns the empty state.
  window.IexaComposerHint?.refresh?.();
  updateComposerForQueue();
  if (isProcessing) setStatusText(followUpStatusText());
  console.log('[Queue] enqueued', id, 'mode=', mode, 'size=', promptQueue.length);
  if (interrupt) requestImmediateQueueHandoff(currentSessionId);
}

/**
 * Codex-style steer: an inserted prompt takes over the active turn instead
 * of waiting for every remaining model/tool step to finish. The cancellation
 * event is the handoff barrier; drainQueuedPrompts starts the new prompt only
 * after the server confirms the previous stream has stopped.
 */
function requestImmediateQueueHandoff(sessionId = currentSessionId) {
  if (!sessionId || sessionId !== currentSessionId) return;
  // Snapshot the newly queued prompt even if Stop is already in flight.
  suppressQueueDrain = false;
  snapshotActiveSessionRuntime();
  return stopProcessing({ handoff: true });
}

/** Withdraw a queued bubble before it is drained. */
function withdrawQueuedMessage(queueId) {
  promptQueue = promptQueue.filter((p) => p.id !== queueId);
  const el = chatMessages.querySelector('.message.user.is-queued[data-queue-id="' + queueId + '"]');
  if (el) el.remove();
  updateComposerForQueue();
  if (isProcessing) setStatusText(followUpStatusText());
  console.log('[Queue] withdrew', queueId, 'size=', promptQueue.length);
}
window.withdrawQueuedMessage = withdrawQueuedMessage;

/**
 * Insert a prompt into the running turn without cancelling it. The server
 * commits it at the next model step, so completed tool work is preserved.
 */
async function steerPrompt() {
  const message = chatInput.value.trim();
  const attachments = cloneAttachments(pendingAttachments);
  if ((!message && attachments.length === 0) || !isProcessing || !currentSessionId) return;
  const sessionId = currentSessionId;
  const displayText = message || (attachments.length
    ? ('（附件：' + attachments.map((a) => a.name).join('、') + '）')
    : '');
  const steerId = 'steer_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  const steerEl = addMessage('user', displayText, attachments, { steering: true, steerId });
  steerEl._steerPayload = { sessionId: sessionId, displayText: displayText, attachments: attachments };
  chatInput.value = '';
  chatInput.style.height = 'auto';
  clearAttachments();
  // Assigning .value fires no input event, and the overlay owns the empty state.
  window.IexaComposerHint?.refresh?.();
  scrollToBottom(false, true);
  if (sessionId === visibleSessionId) setStatusText('正在插入对话…');

  try {
    const prepared = await prepareAttachmentsForChat(attachments, sessionId, { forceUpload: true });
    const response = await fetch(API_BASE + '/api/steer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-IEXA-Client-Id': conversationClientId },
      body: JSON.stringify({
        sessionId: sessionId,
        steerId: steerId,
        message: message,
        attachments: (prepared || []).map((a) => ({
          name: a.name,
          mime: a.mime,
          kind: a.kind,
          dataUrl: a.dataUrl || undefined,
          text: a.text || undefined,
          savedPath: a.savedPath || undefined,
          size: a.size || undefined,
        })),
      }),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || ('插入失败：' + response.status));
    }
  } catch (error) {
    console.warn('[Steer] falling back to queue', error);
    demoteSteerToQueue(steerId, displayText, attachments, error.message);
    if (sessionId === visibleSessionId) setStatusText(IexaI18n.t('msg.steerQueueFallback'));
  }
}

/**
 * A pending steer bubble may have been moved into its session's detached
 * fragment while the reader looked at another conversation. Find it there so
 * the commit/fallback still lands on the right bubble.
 */
function findSteerElement(steerId) {
  const selector = '.message.user.is-steering[data-steer-id="' + steerId + '"]';
  const visible = chatMessages.querySelector(selector);
  if (visible) return visible;
  for (const runtime of sessionRuntimes.values()) {
    const el = runtime.fragment?.querySelector?.(selector);
    if (el) return el;
  }
  return null;
}

/** The server committed the steer into the live turn: it is no longer pending,
 *  but it stays visibly "waiting for a reply" until the model answers. */
function markSteerApplied(steerId, timestamp) {
  const el = findSteerElement(steerId);
  if (!el) return;
  el.classList.remove('is-steering');
  el.classList.add('is-steer-applied');
  const badge = el.querySelector('.steer-badge');
  if (badge) {
    badge.classList.add('is-applied');
    const label = badge.querySelector('.steer-badge-text');
    if (label) label.textContent = '已插入本轮 · 等待回复';
  }
  if (!el.dataset.messageIndex) {
    const surface = el.parentNode || chatMessages;
    el.dataset.messageIndex = String(transcriptNextIndex(false));
  }
  el.dataset.timestamp = String(timestamp || Date.now());
}

/** The model started answering: the "waiting for reply" note has served its purpose. */
function clearSteerNotes() {
  chatMessages.querySelectorAll('.message.is-steer-applied .steer-badge').forEach((badge) => badge.remove());
}

/** A steer could not enter the running turn: keep it as a normal queue item. */
function demoteSteerToQueue(steerId, displayText, attachments, reason) {
  const el = findSteerElement(steerId);
  const payload = el?._steerPayload || {};
  const sessionId = payload.sessionId || currentSessionId;
  if (!sessionId) return;
  const text = displayText || payload.displayText || '';
  const files = (attachments && attachments.length) ? attachments : (payload.attachments || []);
  if (el) el.remove();
  const queueId = makeQueueId();
  // The owner may no longer be the visible conversation; keep the queue item
  // on its own runtime instead of dropping it into whoever is on screen.
  const runtime = runtimeForSession(sessionId);
  (runtime.promptQueue || (runtime.promptQueue = [])).push({
    id: queueId,
    sessionId: sessionId,
    text: text,
    displayText: text,
    attachments: files,
  });
  withSessionRuntime(sessionId, () => {
    addMessage('user', text, files, { queued: true, queueId: queueId });
  });
  if (sessionId === currentSessionId) updateComposerForQueue();
  if (reason) console.warn('[Steer] demoted to queue:', reason);
  if (sessionId === currentSessionId && !isProcessing) scheduleQueueDrain(sessionId);
}

function markQueuedMessagesActive(ids) {
  const set = new Set(ids);
  chatMessages.querySelectorAll('.message.user.is-queued').forEach((el) => {
    const qid = el.dataset.queueId;
    if (qid && set.has(qid)) {
      if (!el.dataset.messageIndex) {
        el.dataset.messageIndex = String(transcriptNextIndex(true));
        el.dataset.timestamp = String(Date.now());
      }
      el.classList.remove('is-queued');
      el.classList.remove('is-interrupting');
      const badge = el.querySelector('.queued-badge');
      if (badge) badge.remove();
      el.querySelector('.steer-badge')?.remove();
    }
  });
}

function updateComposerForQueue() {
  if (!sendBtn || !stopBtn) return;
  // A queue drain can be triggered by a background conversation. Its state is
  // stored in that runtime, but it must not rewrite the visible composer's
  // controls or steal typing focus from the selected conversation.
  if (currentSessionId !== visibleSessionId) return;
  window.IexaQueueDock?.setQueue(
    currentSessionId,
    promptQueue.filter((item) => item.sessionId === currentSessionId),
  );
  if (isProcessing) {
    // One round button, like Codex: send becomes stop while a turn runs. The
    // follow-up mode is a setting, never a label in the composer.
    sendBtn.style.display = 'none';
    stopBtn.style.display = 'flex';
    sendBtn.disabled = false;
    chatInput.placeholder = IexaI18n.t('hint.askAnything');
    if (attachBtn) attachBtn.disabled = false;
    chatInput.disabled = false;
  } else {
    sendBtn.style.display = 'flex';
    stopBtn.style.display = 'none';
    sendBtn.classList.remove('is-queue-mode');
    sendBtn.title = IexaI18n.t('tip.sendEnter');
    sendBtn.setAttribute('aria-label', IexaI18n.t('tip.send'));
    chatInput.placeholder = IexaI18n.t('hint.askAnything');
  }
}

/** After a turn ends, auto-run the next queued prompt(s). */
async function drainQueuedPrompts(sessionId = currentSessionId) {
  if (!sessionId) return;
  const runtime = runtimeForSession(sessionId);
  clearTimeout(runtime.handoffTimer);
  if (runtime.suppressQueueDrain) {
    console.log('[Queue] drain suppressed');
    return;
  }
  if (runtime.isDrainingQueue) {
    console.log('[Queue] already draining');
    return;
  }
  // Wait for the old SSE stream's terminal frame. Starting a new /api/chat
  // request as soon as /api/cancel responds races the same server-side Agent.
  if (runtime.turnStopPending) return;
  if (runtime.isProcessing) return;
  if (!(runtime.promptQueue || []).some((p) => p.sessionId === sessionId)) return;

  runtime.isDrainingQueue = true;
  try {
    while (!runtime.suppressQueueDrain && !runtime.isProcessing) {
      const queue = runtime.promptQueue || [];
      const nextIdx = queue.findIndex((p) => p.sessionId === sessionId);
      if (nextIdx < 0) break;
      const next = queue.splice(nextIdx, 1)[0];
      console.log('[Queue] draining', next.id, 'remaining=', queue.length);
      await withSessionRuntime(sessionId, function () {
        markQueuedMessagesActive([next.id]);
        return runChatTurn(next.text, next.displayText, next.attachments, { fromQueue: true, queueId: next.id });
      });
      if (runtime.suppressQueueDrain) break;
      // yield so a last-moment enqueue can land before loop checks length
      await new Promise((r) => setTimeout(r, 0));
    }
  } finally {
    runtime.isDrainingQueue = false;
    if (sessionId === visibleSessionId) updateComposerForQueue();
    // Late arrivals enqueued while the last drain turn was finishing
    if (!runtime.suppressQueueDrain && !runtime.isProcessing && (runtime.promptQueue || []).some((p) => p.sessionId === sessionId)) {
      scheduleQueueDrain(sessionId);
    }
  }
}

function scheduleQueueDrain(sessionId = currentSessionId) {
  if (!sessionId) return;
  const runtime = runtimeForSession(sessionId);
  if (runtime.suppressQueueDrain || runtime.isProcessing || runtime.isDrainingQueue) return;
  if (!(runtime.promptQueue || []).some((p) => p.sessionId === sessionId)) return;
  // Let SSE finally / setProcessing settle first
  Promise.resolve().then(function () {
    setTimeout(function () {
      drainQueuedPrompts(sessionId).catch(function (err) {
        console.error('[Queue] drain failed', err);
      });
    }, 30);
  });
}

// =============================================================================
// Landing layout
// =============================================================================

// The welcome state controls the hero, workspace chip and watermark.
function syncWelcomeLayout() {
  const view = document.getElementById('view-chat');
  if (!view) return;
  view.classList.toggle('is-welcome', !!chatMessages.querySelector('.welcome'));
}

function dismissWelcome() {
  chatMessages.querySelector('.welcome')?.remove();
  syncWelcomeLayout();
}
window.dismissWelcome = dismissWelcome;
window.syncWelcomeLayout = syncWelcomeLayout;

// Every path that builds or clears the transcript goes through chatMessages;
// one observer keeps the landing class honest without touching each caller.
new MutationObserver(syncWelcomeLayout).observe(chatMessages, { childList: true });
syncWelcomeLayout();

// =============================================================================
// Send Message
// =============================================================================

// =============================================================================
// Edit a sent message
// =============================================================================

/**
 * Editing replaces the tail instead of appending: on send the conversation is
 * truncated at the edited prompt and replayed with the new text. The strip is
 * what keeps that destructive step visible before the user presses send.
 */
let pendingEdit = null;

function renderEditStrip() {
  const strip = document.getElementById('composerEditStrip');
  if (!strip) return;
  if (!pendingEdit) {
    strip.hidden = true;
    strip.replaceChildren();
    return;
  }
  strip.hidden = false;
  strip.replaceChildren();
  const icon = document.createElement('span');
  icon.className = 'composer-edit-icon';
  icon.innerHTML = uiIcon('edit');
  const text = document.createElement('span');
  text.className = 'composer-edit-text';
  text.textContent = '正在编辑这条消息，发送后会替换它之后的内容';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'composer-edit-cancel';
  cancel.textContent = '取消编辑';
  cancel.addEventListener('click', () => cancelPendingEdit(true));
  strip.append(icon, text, cancel);
}

function cancelPendingEdit(clearComposer) {
  if (!pendingEdit) return;
  pendingEdit = null;
  renderEditStrip();
  if (clearComposer) {
    chatInput.value = '';
    chatInput.style.height = 'auto';
    clearAttachments();
    window.IexaComposerHint?.refresh?.();
  }
}

// Cross-module entry points (session switching, inline handlers).
window.startEditingMessage = startEditingMessage;
window.cancelPendingEdit = cancelPendingEdit;

async function startEditingMessage(messageEl) {
  if (!messageEl || !currentSessionId) return;
  if (isProcessing) {
    addError('请先停止当前任务，再重新编辑这条消息。');
    return;
  }
  const sessionId = currentSessionId;
  const source = messageEl._userSource;
  if (!source) return;
  const content = source.content;
  const restored = source.attachments.map(item => ({ ...item,
    id: 'att_edit_' + Math.random().toString(36).slice(2, 8),
    dataUrl: item.dataUrl || item.previewUrl || undefined,
  }));
  pendingEdit = { sessionId, messageEl };
  chatInput.value = content;
  chatInput.dispatchEvent(new Event('input', { bubbles: true }));
  pendingAttachments = restored;
  renderAttachPreview();
  renderEditStrip();
  chatInput.focus();
  try { chatInput.setSelectionRange(content.length, content.length); } catch { /* not focusable */ }
}

/** Truncate the stored conversation at the edited prompt before replaying it. */
async function applyPendingEdit() {
  const edit = pendingEdit;
  if (!edit || edit.sessionId !== currentSessionId) return false;
  if (!edit.messageEl || !edit.messageEl.isConnected) {
    // The transcript was rebuilt underneath us; sending now would append to a
    // tail the server has already dropped. Ask for a fresh view instead.
    addError('这条消息已经不在当前视图中，请重新打开会话后再编辑。');
    return false;
  }
  try {
    const response = await fetch(`${API_BASE}/api/sessions/${encodeURIComponent(edit.sessionId)}/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(messageResetTarget(edit.messageEl)),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || '编辑前重置会话失败');
  } catch (error) {
    addError(error.message || '编辑前重置会话失败');
    return false;
  }
  if (currentSessionId !== edit.sessionId || pendingEdit !== edit) return false;
  truncateTranscriptFrom(edit.messageEl, false);
  resetTurnBookkeeping();
  pendingEdit = null;
  renderEditStrip();
  return true;
}

async function sendMessage(event) {
  const message = chatInput.value.trim();
  const attachments = cloneAttachments(pendingAttachments);
  if (!message && attachments.length === 0) return;

  // Busy → route by the active follow-up mode (Codex parity: queue/steer/interrupt).
  if (isProcessing) {
    const effective = isFollowUpModifier(event) ? oppositeFollowUpMode() : followUpMode;
    if (effective === 'steer') {
      await steerPrompt();
      return;
    }
    if (effective === 'interrupt') {
      enqueuePrompt({ interrupt: true });
      return;
    }
    enqueuePrompt({ mode: 'queue' });
    return;
  }

  // Auto-create session if needed
  if (!currentSessionId) {
    await createSession();
    if (!currentSessionId) return;
  }

  if (!requireSessionModel()) return;

  // An edited message replaces its tail; a stale one is simply forgotten.
  if (pendingEdit) {
    if (pendingEdit.sessionId !== currentSessionId) cancelPendingEdit(false);
    else if (!(await applyPendingEdit())) return;
  }

  dismissWelcome();

  const displayText = message || (attachments.length
    ? ('（附件：' + attachments.map((a) => a.name).join('、') + '）')
    : '');

  const sendOrigin = chatInput.getBoundingClientRect();
  const sentMessage = addMessage('user', displayText, attachments, { timestamp: Date.now() });

  chatInput.value = '';
  chatInput.style.height = 'auto';
  clearAttachments();
  // Assigning .value fires no input event, and the overlay owns the empty state.
  window.IexaComposerHint?.refresh?.();
  window.IexaChatPresentation?.animateSend(sentMessage, sendOrigin);
  // Pin the prompt to the top of the viewport so the reply grows underneath it.
  anchorTurnAtTop(sentMessage);

  suppressQueueDrain = false;
  await runChatTurn(message || displayText, displayText, attachments, { fromQueue: false });
}

/**
 * Run one user→assistant chat turn (SSE). Shared by normal send + queue drain.
 */
async function uploadLargeAttachment(attachment, sessionId, signal) {
  const file = attachment.file;
  if (!file || file.size <= MAX_ATTACH_BYTES) return attachment;
  const initResponse = await fetch(API_BASE + '/api/uploads/init', {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId, name: attachment.name, mime: attachment.mime, kind: attachment.kind, size: file.size }),
  });
  const init = await initResponse.json().catch(() => ({}));
  if (!initResponse.ok || !init.uploadId) throw new Error(init.error || '大文件上传初始化失败。');
  const chunkBytes = Number(init.chunkBytes) || UPLOAD_CHUNK_BYTES;
  let offset = 0;
  while (offset < file.size) {
    const chunk = file.slice(offset, Math.min(file.size, offset + chunkBytes));
    const response = await fetch(API_BASE + '/api/uploads/chunk?uploadId=' + encodeURIComponent(init.uploadId) + '&offset=' + offset, {
      method: 'POST', signal,
      headers: { 'Content-Type': 'application/octet-stream' },
      body: chunk,
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `大文件上传失败（${offset}/${file.size}）。`);
    offset = Number(result.received);
    if (!Number.isFinite(offset) || offset <= 0) throw new Error('服务器返回了无效的上传偏移。');
    if (!signal?.aborted && sessionId === visibleSessionId && typeof statusText !== 'undefined' && statusText) setStatusText(IexaI18n.t('msg.uploading', { name: attachment.name, percent: Math.floor(offset / file.size * 100) }));
  }
  const completeResponse = await fetch(API_BASE + '/api/uploads/complete', {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ uploadId: init.uploadId }),
  });
  const complete = await completeResponse.json().catch(() => ({}));
  if (!completeResponse.ok || !complete.savedPath) throw new Error(complete.error || '大文件上传完成失败。');
  return { name: attachment.name, mime: attachment.mime, kind: attachment.kind, size: attachment.size, savedPath: complete.savedPath, large: true };
}

async function prepareAttachmentsForChat(attachments, sessionId, opts) {
  const forceUpload = !!(opts && opts.forceUpload);
  const prepared = [];
  for (const attachment of (attachments || [])) {
    prepared.push(attachment.file && (forceUpload || attachment.file.size > MAX_ATTACH_BYTES)
      ? await uploadLargeAttachment(attachment, sessionId, opts?.signal)
      : attachment);
  }
  return prepared;
}

function requireSessionModel() {
  const session = sessionsCache.find(item => item.id === currentSessionId);
  if (session && !session.modelSelectionRequired && session.modelBinding?.profileId) return true;
  addError(IexaI18n.t('model.choose'));
  setModelMenuOpen(true);
  return false;
}

// Local runs and mirrored streams use the same per-session token. In
// particular, a parked turn's pending End request belongs to the old token.
function beginChatTurn(runtime, controller = null) {
  clearTimeout(runtime.stopRecoveryTimer);
  runtime.stopRecoveryTimer = null;
  runtime.turnStopPending = false;
  runtime.isMirroredTurn = !controller;
  runtime.turnController = controller;
  runtime.preparingChat = !!controller;
  runtime.pausedTurn = null;
  runtime.interruptedTurn = null;
  runtime.activeChatTurnToken = ++activeChatTurnToken;
  return activeChatTurnToken;
}

async function runChatTurn(message, displayText, attachments, opts) {
  opts = opts || {};
  if (isProcessing || !requireSessionModel()) return;
  const sessionId = currentSessionId;
  const turnThinkingLevel = currentThinkingLevel;
  const expectedProfileId = sessionsCache.find(item => item.id === sessionId)?.modelBinding?.profileId;
  // Measured from the send, so attachment uploads count toward the turn timer.
  const turnStartedAt = Date.now();
  const turnController = new AbortController();
  const turnRuntime = runtimeForSession(sessionId);
  const turnToken = beginChatTurn(turnRuntime, turnController);
  turnRuntime.localSendAt = opts.continueTurn ? 0 : turnStartedAt;
  setProcessing(true);
  // 用户开口了：上一轮还在按 3-7 秒节奏吐的独白立刻收手。
  // 不这么做，旧的继续画、新的插进来，两条流交错成一团。
  if (turnRuntime) turnRuntime.naturalPacingEpoch = (Number(turnRuntime.naturalPacingEpoch) || 0) + 1;
  // 排队等着吐的也一起丢掉：用户已经说话了，那些独白不该再冒出来。
  if (turnRuntime) turnRuntime.naturalQueue = [];
  snapshotActiveSessionRuntime();
  document.querySelectorAll('.error-message').forEach(function (el) { el.remove(); });

  try {
    const preparedAttachments = await prepareAttachmentsForChat(attachments, sessionId, { signal: turnController.signal });
    if (turnController.signal.aborted) return;
    turnRuntime.preparingChat = false;
    if (sessionId === visibleSessionId && typeof statusText !== 'undefined' && statusText) setStatusText(IexaI18n.t('msg.processing'));
    const response = await fetch(API_BASE + '/api/chat', {
      method: 'POST',
      signal: turnController.signal,
      headers: { 'Content-Type': 'application/json', 'X-IEXA-Client-Id': conversationClientId, 'X-IEXA-Stream': 'delta' },
      body: JSON.stringify({
        message: message || displayText,
        sessionId: sessionId,
        expectedProfileId,
        continueTurn: opts.continueTurn === true,
        attachments: (preparedAttachments || []).map(function (a) {
          return {
            name: a.name,
            mime: a.mime,
            kind: a.kind,
            dataUrl: a.dataUrl || undefined,
            text: a.text || undefined,
            savedPath: a.savedPath || undefined,
            size: a.size || undefined,
          };
        }),
      }),
    });

    if (!response.ok) {
      const data = await response.json().catch(function () { return {}; });
      const message = data.error || ('服务器错误：' + response.status);
      // 小楠的模式读不出来时不拿标准聊天的规则顶替，也不把半截记录画出来。
      // 直接告诉他重启，比让她用错的人格回一句话好。
      if (response.status >= 500 || /会话数据读取失败|会话不存在或尚未加载|会话模式/.test(message)) {
        window.IexaDialogs?.alert?.('小楠遇到了一个致命错误\n建议重启客户端');
      }
      throw new Error(message);
    }

    // The fetch may resolve after the user has opened another session.
    // Create this response placeholder in its owning session, never whichever
    // conversation happens to be visible at that instant.
    if (turnController.signal.aborted) return;
    withSessionRuntime(sessionId, () => {
      // A continuation revives the parked bubble. The server replays the prose it
      // already streamed, so opening a fresh bubble would duplicate that prose and
      // strand the paused one — every 继续 left an empty card behind.
      const parked = opts.continueTurn === true
        ? chatMessages.querySelector('.message.assistant[data-parked-turn="1"]')
        : null;
      if (parked) {
        const priorMs = Number(parked.dataset.durationMs) || 0;
        delete parked.dataset.parkedTurn;
        delete parked.dataset.durationMs;
        delete parked.dataset.turnFinishedAt;
        delete parked.dataset.generationMs;
        parked.dataset.turnStartedAt = String(turnStartedAt - priorMs);
        parked.classList.add('is-streaming');
        const running = parked.querySelector('.message-usage-duration.is-running');
        if (running) unregisterLiveTurnDuration(running);
        renderMessageUsage(ensureMessageUsage(parked), null, null, undefined, { pending: true });
        window.IexaTurnSummary?.expand?.(parked);
        currentAssistantMsg = parked;
        currentAssistantMsg.dataset.liveSessionId = sessionId;
      } else {
        currentAssistantMsg = addMessage('assistant', '', undefined, { streaming: true, turnStartedAt });
      }
      currentAssistantMsg.dataset.liveSessionId = sessionId;
      currentAssistantMsg.dataset.thinkingLevel = turnThinkingLevel;
      showWaitingIndicator();
      currentToolBlocks = {};
      currentTaskToolCount = 0;
      currentTaskStartedAt = 0;
      currentTaskSummary = null;
      if (currentTaskTimer) window.clearInterval(currentTaskTimer);
      currentTaskTimer = null;
      snapshotActiveSessionRuntime();
    });

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let batchStarted = performance.now();

    while (true) {
      const step = await reader.read();
      if (step.done) break;

      buffer += decoder.decode(step.value, { stream: true });
      const parts = buffer.split('\n\n');
      buffer = parts.pop() || '';

      for (let i = 0; i < parts.length; i++) {
        if (turnController.signal.aborted) break;
        const part = parts[i];
        if (!part.trim()) continue;
        withSessionRuntime(sessionId, () => handleSSEEvent(part.trim(), turnToken));
        // A command can deliver thousands of frames in one read. Let input
        // events run between bounded batches so Stop never waits for the whole
        // output backlog or transcript rendering to finish.
        if (performance.now() - batchStarted >= 8) {
          await new Promise(resolve => setTimeout(resolve, 0));
          batchStarted = performance.now();
        }
      }
    }

    // Stream closed without done/error/cancelled
    withSessionRuntime(sessionId, () => {
      const runtime = runtimeForSession(sessionId);
      // A manual stop sets isProcessing=false before the reader observes the
      // closed stream. Treat that close as the terminal event as well, or the
      // stop gate would remain set forever and queued prompts would stall.
      if (turnToken === activeChatTurnToken && (isProcessing || runtime.turnStopPending)) {
        if (runtime.turnStopPending) return; // state recovery owns a lost terminal frame
        markChatTurnSettled(turnToken);
        protectLiveTurnDom(sessionId);
        runtime.turnStopPending = false;
        hideWaitingIndicator();
        finishTaskSummary();
        finalizeAssistantMessage(currentAssistantMsg);
        window.IexaPlanDock?.finish(sessionId);
        setProcessing(false);
        scheduleQueueDrain();
      }
      snapshotActiveSessionRuntime();
    });
  } catch (err) {
    withSessionRuntime(sessionId, () => {
      if (turnToken !== activeChatTurnToken) return;
      const runtime = runtimeForSession(sessionId);
      if (runtime.finishedChatTurnToken === turnToken) return;
      if (runtime.turnStopPending) { recoverStoppedChatTurn(sessionId, turnToken); return; }
      markChatTurnSettled(turnToken);
      protectLiveTurnDom(sessionId);
      runtimeForSession(sessionId).turnStopPending = false;
      addError(err.message || String(err));
      hideWaitingIndicator();
      finishTaskSummary();
      finalizeAssistantMessage(currentAssistantMsg);
      window.IexaPlanDock?.finish(sessionId);
      setProcessing(false);
      scheduleQueueDrain();
      snapshotActiveSessionRuntime();
    });
  }
}

let desktopLivePanel;
let desktopLiveEnabled = false;
let desktopLiveTimer;
let desktopLiveUrl;
let desktopLivePolling = false;
let desktopLiveDetached = false;
const DESKTOP_LIVE_POSITION_KEY = 'iexa-desktop-live-panel-position-v1';

function showDesktopLive() {
  if (window.iexaDesktop?.getDesktopLiveWindowState) {
    window.iexaDesktop.getDesktopLiveWindowState().then((state) => {
      if (state?.open) {
        desktopLiveDetached = true;
        window.iexaDesktop.openDesktopLiveWindow();
        return;
      }
      showEmbeddedDesktopLive();
    }).catch(() => showEmbeddedDesktopLive());
    return;
  }
  showEmbeddedDesktopLive();
}

function showEmbeddedDesktopLive() {
  if (desktopLivePanel) { desktopLivePanel.hidden = false; clampDesktopLivePanel(); return; }
  desktopLivePanel = document.createElement('section');
  desktopLivePanel.className = 'desktop-live-panel';
  desktopLivePanel.innerHTML = '<header data-live-drag><span class="desktop-live-indicator" aria-hidden="true"></span><strong>实况桌面</strong><div class="desktop-live-actions"><button type="button" data-live-toggle>开启预览</button><button type="button" data-live-stop>停止操作</button><button type="button" data-live-resume>恢复操作</button><button type="button" data-live-detach>独立悬浮</button><button type="button" data-live-close>收起</button></div></header><p data-live-status>预览待机</p><div class="desktop-live-frame"><img alt="目标窗口实时画面" hidden></div>';
  document.body.appendChild(desktopLivePanel);
  restoreDesktopLivePanelPosition();
  enableDesktopLivePanelDrag();
  desktopLivePanel.querySelector('[data-live-resume]').onclick = async () => {
    const status = desktopLivePanel.querySelector('[data-live-status]');
    try {
      const response = await fetch('/api/desktop-live/resume', { method: 'POST' });
      status.textContent = response.ok ? '已恢复操作权限，请重新发起任务' : '恢复失败';
    } catch { status.textContent = '桌面服务连接失败'; }
  };
  desktopLivePanel.querySelector('[data-live-toggle]').onclick = () => {
    desktopLiveEnabled = !desktopLiveEnabled;
    desktopLivePanel.querySelector('[data-live-toggle]').textContent = desktopLiveEnabled ? '暂停预览' : '开启预览';
    clearTimeout(desktopLiveTimer);
    if (desktopLiveEnabled) pollDesktopLive();
  };
  desktopLivePanel.querySelector('[data-live-close]').onclick = () => {
    hideEmbeddedDesktopLive();
  };
  const detach = desktopLivePanel.querySelector('[data-live-detach]');
  if (!window.iexaDesktop?.openDesktopLiveWindow) detach.hidden = true;
  detach.onclick = async () => {
    const status = desktopLivePanel.querySelector('[data-live-status]');
    try {
      const state = await window.iexaDesktop.openDesktopLiveWindow();
      desktopLiveDetached = state?.open === true;
      if (desktopLiveDetached) hideEmbeddedDesktopLive();
    } catch (error) {
      status.textContent = error?.message || '独立窗口启动失败';
    }
  };
  desktopLivePanel.querySelector('[data-live-stop]').onclick = async () => {
    const status = desktopLivePanel.querySelector('[data-live-status]');
    try {
      const response = await fetch('/api/desktop-live/cancel', { method: 'POST' });
      const result = await response.json();
      status.textContent = result.paused ? (result.settled ? '已停止操控；恢复后请重新发起任务' : '已请求停止，等待当前动作结束；先前动作可能已生效') : '停止请求失败，请检查桌面服务';
    } catch { status.textContent = '连接中断，请手动切换目标窗口'; }
  };
}

function hideEmbeddedDesktopLive() {
  desktopLiveEnabled = false;
  clearTimeout(desktopLiveTimer);
  if (!desktopLivePanel) return;
  desktopLivePanel.hidden = true;
  desktopLivePanel.querySelector('[data-live-toggle]').textContent = '开启预览';
  if (desktopLiveUrl) URL.revokeObjectURL(desktopLiveUrl);
  desktopLiveUrl = null;
  desktopLivePanel.querySelector('img').hidden = true;
}

function restoreDesktopLivePanelPosition() {
  if (!desktopLivePanel) return;
  try {
    const saved = JSON.parse(localStorage.getItem(DESKTOP_LIVE_POSITION_KEY) || 'null');
    if (Number.isFinite(saved?.left) && Number.isFinite(saved?.top)) {
      desktopLivePanel.style.left = `${saved.left}px`;
      desktopLivePanel.style.top = `${saved.top}px`;
      desktopLivePanel.style.right = 'auto';
      desktopLivePanel.style.bottom = 'auto';
    }
  } catch {}
  requestAnimationFrame(clampDesktopLivePanel);
}

function clampDesktopLivePanel() {
  if (!desktopLivePanel || desktopLivePanel.hidden) return;
  const rect = desktopLivePanel.getBoundingClientRect();
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - Math.min(rect.width, window.innerWidth) - 8));
  const top = Math.max(8, Math.min(rect.top, window.innerHeight - Math.min(rect.height, window.innerHeight) - 8));
  desktopLivePanel.style.left = `${left}px`;
  desktopLivePanel.style.top = `${top}px`;
  desktopLivePanel.style.right = 'auto';
  desktopLivePanel.style.bottom = 'auto';
}

function enableDesktopLivePanelDrag() {
  const handle = desktopLivePanel?.querySelector('[data-live-drag]');
  if (!handle) return;
  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || event.target.closest('button')) return;
    const rect = desktopLivePanel.getBoundingClientRect();
    const offsetX = event.clientX - rect.left;
    const offsetY = event.clientY - rect.top;
    desktopLivePanel.classList.add('is-dragging');
    handle.setPointerCapture?.(event.pointerId);
    const move = (next) => {
      const left = Math.max(8, Math.min(next.clientX - offsetX, window.innerWidth - desktopLivePanel.offsetWidth - 8));
      const top = Math.max(8, Math.min(next.clientY - offsetY, window.innerHeight - desktopLivePanel.offsetHeight - 8));
      desktopLivePanel.style.left = `${left}px`;
      desktopLivePanel.style.top = `${top}px`;
      desktopLivePanel.style.right = 'auto';
      desktopLivePanel.style.bottom = 'auto';
    };
    const finish = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', finish);
      handle.removeEventListener('pointercancel', finish);
      desktopLivePanel.classList.remove('is-dragging');
      const position = desktopLivePanel.getBoundingClientRect();
      localStorage.setItem(DESKTOP_LIVE_POSITION_KEY, JSON.stringify({ left: Math.round(position.left), top: Math.round(position.top) }));
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', finish);
    handle.addEventListener('pointercancel', finish);
  });
}

window.addEventListener('resize', clampDesktopLivePanel);
window.iexaDesktop?.onDesktopLiveClosed?.(() => { desktopLiveDetached = false; });

async function pollDesktopLive() {
  if (!desktopLiveEnabled || desktopLivePolling) return;
  desktopLivePolling = true;
  const started = performance.now();
  try {
    if (document.visibilityState !== 'visible') return;
    const response = await fetch('/api/desktop-live/frame', { cache: 'no-store', signal: AbortSignal.timeout(3000) });
    if (!response.ok) {
      let detail = '桌面服务未启动或暂不可用';
      try { const payload = await response.json(); if (typeof payload.error === 'string') detail = payload.error; } catch {}
      throw new Error(detail);
    }
    const blob = await response.blob();
    if (!desktopLiveEnabled) return;
    const image = desktopLivePanel.querySelector('img');
    const previous = desktopLiveUrl;
    desktopLiveUrl = URL.createObjectURL(blob);
    image.src = desktopLiveUrl;
    image.hidden = false;
    if (previous) URL.revokeObjectURL(previous);
    const capturedAt = Number(response.headers.get('x-captured-at'));
    desktopLivePanel.querySelector('[data-live-status]').textContent = `最近观察快照 · ${capturedAt > 0 ? new Date(capturedAt).toLocaleTimeString() : '时间未知'} · 不主动截取后台窗口`;
  } catch (error) {
    if (desktopLiveEnabled) desktopLivePanel.querySelector('[data-live-status]').textContent = error.message;
  } finally {
    desktopLivePolling = false;
    if (desktopLiveEnabled) desktopLiveTimer = setTimeout(pollDesktopLive, Math.max(500, 800 - (performance.now() - started)));
  }
}

async function exportDiagnostics() {
  const target = document.getElementById('diagnosticsResult');
  if (target) target.textContent = IexaI18n.t('diagnostics.exporting');
  try {
    const response = await fetch(`${API_BASE}/api/diagnostics/export`, { method: 'POST' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'export failed');
    const size = Math.max(1, Math.round(Number(data.bytes) / 1024));
    if (target) target.textContent = IexaI18n.t('diagnostics.done', { path: data.path, size });
  } catch (error) {
    if (target) target.textContent = IexaI18n.t('diagnostics.failed', { message: error.message || String(error) });
  }
}

window.addEventListener('resize', () => {
  if (checkpointOpen) positionCheckpointPopover();
});

function handleUsage(usage) {
  if (currentAssistantMsg) {
    // Remembered so the completion handler can repaint the line once the
    // provider-stream time is known.
    currentAssistantMsg._usage = usage;
    let usageEl = currentAssistantMsg.querySelector('.message-usage');
    if (!usageEl) {
      usageEl = document.createElement('div');
      usageEl.className = 'message-usage';
      const footer = currentAssistantMsg.querySelector('.assistant-message-footer');
      const actions = currentAssistantMsg.querySelector('.assistant-message-actions');
      if (footer && actions) footer.insertBefore(usageEl, actions); else currentAssistantMsg.appendChild(usageEl);
    }
    renderMessageUsage(usageEl, usage.inputTokens || 0, usage.outputTokens || 0, usage.cacheReadInputTokens);
  }
  // The insights page reloads on its next visit; nothing to refresh here.
}

function handleError(message, turnToken) {
  if (turnToken != null && turnToken !== activeChatTurnToken) return;
  if (!markChatTurnSettled(turnToken)) return;
  hidePausedBanner();
  clearSteerNotes();
  window.IexaPermissionDialog.closeSession?.(currentSessionId);
  protectLiveTurnDom();
  runtimeForSession(currentSessionId).turnStopPending = false;
  finishActiveThinkingBlock();
  window.IexaToolRail?.collapseActive?.();
  hideWaitingIndicator();
  finalizeAssistantMessage(currentAssistantMsg);
  addError(message);
  // A run that ended in an error also stops being live progress.
  window.IexaPlanDock?.finish(currentSessionId);
  clearContextBusy();
  setProcessing(false);
  scheduleQueueDrain();
}

function handleSessionTitle(sessionId, title, category) {
  if (!sessionId || !title) return;
  const s = sessionsCache.find((x) => x.id === sessionId);
  if (s) {
    s.title = title;
    s.titleSource = 'ai';
    if (category) s.category = category;
  }
  const el = document.querySelector(`.session-item-title[data-sid="${sessionId}"]`);
  if (el && el.tagName !== 'INPUT') {
    el.textContent = title;
    if (category) el.title = category;
  } else {
    renderSessionList();
  }
}

function handleDone(stopReason, turnToken, generationMs, generationRateVersion, firstTokenMs) {
  if (turnToken != null && turnToken !== activeChatTurnToken) return;
  if (!markChatTurnSettled(turnToken)) return;
  hidePausedBanner();
  document.dispatchEvent(new Event('iexa:turn-finished'));
  clearSteerNotes();
  window.IexaPermissionDialog.closeSession?.(currentSessionId);
  const followLatest = shouldFollowLatestMessage();
  const preserveScrollTop = visibleChatMessages.scrollTop;
  const finishedId = currentSessionId;
  const preserveScroll = !followLatest && finishedId === visibleSessionId;
  // setProcessing(false) can immediately drain a pending metadata sync. Mark
  // this completed stream as authoritative before that sync gets scheduled.
  protectLiveTurnDom();
  runtimeForSession(currentSessionId).turnStopPending = false;
  finishTaskSummary();
  // The turn is over, so its plan is history. Leaving the dock up made a
  // finished run look like it was still stuck on step one.
  window.IexaPlanDock?.finish(currentSessionId);
  clearContextBusy();
  setProcessing(false);

  // Keep the streamed reasoning as a compact completed record.
  hideWaitingIndicator();
  finishActiveThinkingBlock();

  if (currentAssistantMsg) {
    finalizeAssistantMessage(currentAssistantMsg);
    window.IexaTurnSummary?.outcome?.(currentAssistantMsg, stopReason);
    // Repaint with the streaming rate now that the provider time is final.
    if (Number(generationRateVersion) === 2 && Number(generationMs) > 0) {
      currentAssistantMsg.dataset.generationMs = String(generationMs);
      currentAssistantMsg.dataset.generationRateVersion = '2';
      if (Number(firstTokenMs) > 0) currentAssistantMsg.dataset.firstTokenMs = String(firstTokenMs);
    }
    const turnUsage = currentAssistantMsg._usage;
    if (turnUsage) {
      renderMessageUsage(ensureMessageUsage(currentAssistantMsg), turnUsage.inputTokens || 0, turnUsage.outputTokens || 0, turnUsage.cacheReadInputTokens);
    }
    if (stopReason === 'maxTokens') {
      const notice = document.createElement('div');
      notice.className = 'error-message stream-limit-notice';
      notice.innerHTML = uiIcon('info') + '<span>模型已达到本轮最大输出长度，已保留当前思考和回复内容。</span>';
      currentAssistantMsg.appendChild(notice);
    }
  }
  currentAssistantMsg = null;
  currentToolBlocks = {};

  // Update metadata without rebuilding the current chat surface. A second
  // full session load here used to cause a visible double flash at completion.
  syncConversationMetadata().catch(() => {});
  // A goal tool may have just created or finished the objective.
  void refreshGoalBanner();
  // Refresh project files so tool writes are visible
  if (typeof refreshFilesPanelSoft === 'function') refreshFilesPanelSoft();
  if (followLatest) {
    // A final text batch may have queued a bottom-follow frame before this
    // terminal event. Keep that intent; do not restore the pre-batch scrollTop.
    scrollToBottom(false, true);
  } else if (preserveScroll) requestAnimationFrame(() => {
    if (finishedId !== visibleSessionId) return;
    visibleChatMessages.scrollTop = preserveScrollTop;
    isNearChatBottom = isChatNearBottom();
    updateScrollToBottomButton();
  });

  // iOS drainQueuedPrompts: auto-run messages inserted during the previous turn
  scheduleQueueDrain();
}

// =============================================================================
// Pause / Resume
// =============================================================================

/** The banner belongs to the live turn, not to the input box. */
function syncPausedBanner() {
  if (currentSessionId !== visibleSessionId) return;
  const banner = document.getElementById('pausedBanner');
  if (!banner) return;
  const runtime = currentSessionId ? runtimeForSession(currentSessionId) : null;
  const paused = !!runtime?.pausedTurn;
  const interrupted = !paused && !!runtime?.interruptedTurn;
  banner.hidden = !paused && !interrupted;
  if (paused || interrupted) {
    const title = banner.querySelector('.paused-banner-text strong');
    const hint = banner.querySelector('.paused-banner-text small');
    if (title) title.textContent = interrupted ? '任务已中断' : '任务已暂停';
    if (hint) {
      hint.textContent = interrupted
        ? `已保留 ${runtime.interruptedTurn.toolCalls || 0} 次工具结果，继续后从断开处接着执行。`
        : '工具结果与进度已保留，继续后从当前位置接着执行。';
    }
    const resume = document.getElementById('pausedResume');
    if (resume && !resume.dataset.busy) resume.textContent = '继续';
    setStatusText(interrupted ? IexaI18n.t('msg.interrupted') : IexaI18n.t('msg.paused'));
    statusDot.className = 'status-dot paused';
    // A parked turn cannot accept follow-ups: typing would queue against a
    // stream that is not consuming, so the composer waits with it. The banner
    // owns both actions, so the stop button would only compete with 继续.
    chatInput.disabled = true;
    sendBtn.disabled = true;
    sendBtn.style.display = 'none';
    stopBtn.style.display = 'none';
    if (typeof attachBtn !== 'undefined' && attachBtn) attachBtn.disabled = true;
    if (typeof screenshotBtn !== 'undefined' && screenshotBtn) screenshotBtn.disabled = true;
    return;
  }
  // Leaving the parked state must restore the composer exactly as a live turn
  // expects it: input unlocked, stop visible, send hidden while the turn runs.
  chatInput.disabled = false;
  sendBtn.disabled = false;
  sendBtn.style.display = isProcessing ? 'none' : 'flex';
  stopBtn.style.display = isProcessing ? 'flex' : 'none';
  if (typeof attachBtn !== 'undefined' && attachBtn) attachBtn.disabled = false;
  if (typeof screenshotBtn !== 'undefined' && screenshotBtn) screenshotBtn.disabled = false;
  if (!isProcessing) {
    statusDot.className = 'status-dot';
    setStatusText(IexaI18n.t('msg.ready'));
  }
}
window.syncPausedBanner = syncPausedBanner;

function hidePausedBanner() {
  if (currentSessionId) runtimeForSession(currentSessionId).isPaused = false;
  const button = document.getElementById('pausedResume');
  if (button) { button.disabled = false; button.textContent = '继续'; }
  syncPausedBanner();
}

/** The server parked the turn: nothing is finalised, the stream stays open. */
function handlePaused(turnToken) {
  if (turnToken != null && turnToken !== activeChatTurnToken) return;
  if (!markChatTurnSettled(turnToken)) return;
  const runtime = runtimeForSession(currentSessionId);
  runtime.isPaused = false;
  runtime.pausePending = false;
  runtime.turnStopPending = false;
  hideWaitingIndicator();
  finishActiveThinkingBlock();
  // Pause ends the turn: the partial reply is on disk with status 'paused', so
  // the banner offers the same continuation an interrupted turn uses.
  const toolCalls = currentAssistantMsg ? currentAssistantMsg.querySelectorAll('.tool-block').length : 0;
  if (currentAssistantMsg) {
    // Marked so a continuation can revive this exact bubble instead of leaving
    // it behind and opening an empty one.
    currentAssistantMsg.dataset.parkedTurn = '1';
    finalizeAssistantMessage(currentAssistantMsg);
  }
  runtime.pausedTurn = { toolCalls };
  window.IexaPlanDock?.finish(currentSessionId);
  setProcessing(false);
  syncPausedBanner();
  snapshotActiveSessionRuntime();
}

/** Ask the live turn to stop at the next safe boundary. */
async function pauseProcessing() {
  if (!currentSessionId) return;
  const runtime = runtimeForSession(currentSessionId);
  if (runtime.isPaused || runtime.pausePending) return;
  runtime.pausePending = true;
  hideWaitingIndicator();
  setStatusText(IexaI18n.t('msg.pausing'));
  try {
    const response = await fetch(API_BASE + '/api/pause?sessionId=' + encodeURIComponent(currentSessionId), { method: 'POST' });
    if (!response.ok) throw new Error('暂停请求失败，请重试。');
  } catch (error) {
    runtime.pausePending = false;
    setStatusText(isProcessing ? IexaI18n.t('msg.processing') : IexaI18n.t('msg.ready'));
    addError(error.message || '暂停请求失败，请重试。');
  }
}

/** Continue the parked turn from the exact step where it stopped. */
async function resumeProcessing() {
  if (!currentSessionId) return;
  const runtime = runtimeForSession(currentSessionId);
  const button = document.getElementById('pausedResume');
  // Both a paused and an interrupted turn resume the same way: the partial
  // reply lives on disk, and continuing asks the model to carry on from it.
  if (!runtime.pausedTurn && !runtime.interruptedTurn) return;
  if (button) { button.disabled = true; button.dataset.busy = '1'; button.textContent = '继续中…'; }
  runtime.pausedTurn = null;
  runtime.interruptedTurn = null;
  setStatusText('继续中…');
  hidePausedBanner();
  try {
    await runChatTurn('', '', [], { continueTurn: true });
  } finally {
    if (button) { button.disabled = false; delete button.dataset.busy; button.textContent = '继续'; }
  }
}

function handleCancelled(turnToken) {
  if (turnToken != null && turnToken !== activeChatTurnToken) return;
  if (!markChatTurnSettled(turnToken)) return;
  const sessionId = currentSessionId;
  const visible = sessionId === visibleSessionId;
  const followLatest = visible && shouldFollowLatestMessage();
  const preserveScrollTop = visibleChatMessages.scrollTop;
  protectLiveTurnDom(sessionId);
  try {
    if (visible) hidePausedBanner();
    clearSteerNotes();
    window.IexaPermissionDialog?.closeSession?.(sessionId);
    window.IexaQuestionCard?.disableForSession?.(sessionId, 'cancelled');
    finishActiveThinkingBlock();
    hideWaitingIndicator();
    finishTaskSummary();
    finalizeAssistantMessage(currentAssistantMsg);
    window.IexaPlanDock?.finish(sessionId);
    clearContextBusy();
  } catch (error) {
    console.warn('[Chat] Failed to render cancelled turn', error);
  } finally {
    // The server has settled. A broken tool card must not keep Stop on screen.
    currentAssistantMsg = null;
    currentToolBlocks = {};
    setProcessing(false);
    if (!suppressQueueDrain) scheduleQueueDrain(sessionId);
  }

  const cancelNote = document.createElement('div');
  cancelNote.className = 'error-message';
  cancelNote.innerHTML = uiIcon('info') + '<span>任务已取消。</span>';
  chatMessages.appendChild(cancelNote);
  if (followLatest) {
    scrollToBottom(false, true);
  } else if (visible) requestAnimationFrame(() => {
    if (visibleSessionId !== sessionId) return;
    visibleChatMessages.scrollTop = preserveScrollTop;
    isNearChatBottom = isChatNearBottom();
    updateScrollToBottomButton();
  });
}

function clearContextBusy() {
  if (currentSessionId !== visibleSessionId) return;
  if (!contextProgress) return;
  if (contextProgress.dataset.state !== 'compacting') return;
  contextProgress.dataset.state = 'ok';
  if (contextProgressTooltip) contextProgressTooltip.textContent = '上下文用量';
}

// =============================================================================
// Stop Processing
// =============================================================================

/** Fence late frames from a finished turn and release its local network read. */
function markChatTurnSettled(turnToken = activeChatTurnToken) {
  const runtime = runtimeForSession(currentSessionId);
  if (runtime.finishedChatTurnToken === turnToken) return false;
  runtime.finishedChatTurnToken = turnToken;
  runtime.preparingChat = false;
  runtime.isMirroredTurn = false;
  runtime.turnStopPending = false;
  runtime.pausePending = false;
  clearTimeout(runtime.stopRecoveryTimer);
  runtime.stopRecoveryTimer = null;
  runtime.turnController?.abort();
  if (currentSessionId === visibleSessionId) { stopBtn.disabled = false; stopBtn.removeAttribute('aria-busy'); }
  return true;
}

/** Recover when cancellation succeeded but its SSE terminal frame was lost.
 * Only an authoritative non-running state can unlock the next turn. */
function recoverStoppedChatTurn(sessionId, turnToken) {
  const runtime = runtimeForSession(sessionId);
  if (!runtime.turnStopPending || runtime.activeChatTurnToken !== turnToken) return;
  clearTimeout(runtime.stopRecoveryTimer);
  const deadline = runtime.stopRecoveryDeadline;
  // An in-flight state query can outlive a retry on the very same turn.
  const pending = () => runtime.turnStopPending && runtime.activeChatTurnToken === turnToken
    && runtime.stopRecoveryTimer === timer && runtime.stopRecoveryDeadline === deadline;
  const timer = setTimeout(async () => {
    if (!pending()) return;
    let state;
    const remaining = deadline - Date.now();
    if (remaining > 0) {
      try {
        const response = await fetch(API_BASE + '/api/agent/state?sessionId=' + encodeURIComponent(sessionId), {
          signal: AbortSignal.timeout(Math.min(1500, remaining)), cache: 'no-store',
        });
        if (response.ok) state = await response.json();
      } catch { /* retry until the deadline */ }
    }
    if (!pending()) return;
    runtime.stopRecoveryTimer = null;
    if (state?.running === false) {
      withSessionRuntime(sessionId, () => { handleCancelled(turnToken); snapshotActiveSessionRuntime(); });
      return;
    }
    if (Date.now() < deadline) { recoverStoppedChatTurn(sessionId, turnToken); return; }
    runtime.turnStopPending = false;
    if (sessionId === visibleSessionId) {
      stopBtn.disabled = false;
      stopBtn.removeAttribute('aria-busy');
      setStatusText('停止尚未确认，请再次点击停止重试');
    }
  }, Math.max(0, Math.min(200, deadline - Date.now())));
  runtime.stopRecoveryTimer = timer;
}

async function stopProcessing(options) {
  // Stop always cancels now. Explicit pauseProcessing still parks at a safe
  // boundary. Keep the partial reply and queued prompts in their own session.
  const sessionId = currentSessionId;
  if (!sessionId) return;
  const runtime = runtimeForSession(sessionId), turnToken = activeChatTurnToken;
  if (runtime.turnStopPending) return;
  protectLiveTurnDom(sessionId);
  // Until /api/chat is dispatched, only this client can cancel the turn.
  // Settling aborts uploads and prevents a later POST after Stop.
  if (runtime.preparingChat) {
    handleCancelled(turnToken);
    snapshotActiveSessionRuntime();
    return;
  }
  const parked = !!(runtime.pausedTurn || runtime.interruptedTurn);
  snapshotActiveSessionRuntime();
  runtime.turnStopPending = true; runtime.pausePending = false;
  runtime.stopRecoveryDeadline = Date.now() + 6000;
  if (sessionId === visibleSessionId) { stopBtn.disabled = true; stopBtn.setAttribute('aria-busy', 'true'); setStatusText('正在停止…'); }
  // Stop must reach the server even if rendering the last chunk fails.
  try { flushStreamUpdates(sessionId); hideWaitingIndicator(); }
  catch (error) { console.warn('[Chat] Failed to flush before Stop', error); }
  let acknowledgement;
  try {
    const response = await fetch(API_BASE + '/api/cancel?sessionId=' + encodeURIComponent(sessionId), { method: 'POST', signal: AbortSignal.timeout(3000) });
    if (!response.ok) throw new Error('停止请求失败，请重试。');
    acknowledgement = await response.json().catch(() => ({}));
  } catch (e) {
    // A parked turn is already marked finished. Its End request still needs
    // to release the button on failure, unless a newer turn has taken over.
    if (!runtime.turnStopPending || runtime.activeChatTurnToken !== turnToken) return;
    runtime.turnStopPending = false;
    withSessionRuntime(sessionId, () => {
      if (sessionId === visibleSessionId) {
        stopBtn.disabled = false;
        stopBtn.removeAttribute('aria-busy');
        setStatusText(options?.handoff ? IexaI18n.t('msg.steerQueued') : '停止请求失败，请再次点击停止重试');
      }
      if (!options?.handoff) addError(e.name === 'TimeoutError' ? '停止请求超时，请重试。' : e.message || '停止请求失败，请重试。');
      snapshotActiveSessionRuntime();
    });
    return;
  }
  if (!runtime.turnStopPending || runtime.activeChatTurnToken !== turnToken) return;
  if (!parked && acknowledgement?.settled !== true) {
    recoverStoppedChatTurn(sessionId, turnToken);
    return;
  }
  withSessionRuntime(sessionId, () => {
    if (parked) {
      runtime.pausedTurn = null; runtime.interruptedTurn = null;
      runtime.turnStopPending = false;
      setProcessing(false);
      if (sessionId === visibleSessionId) syncPausedBanner();
    } else handleCancelled(turnToken);
    snapshotActiveSessionRuntime();
  });
}

// =============================================================================
// Utility
// =============================================================================

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

// =============================================================================
// WebDAV Sync
// =============================================================================

// Load config when entering sync view
const syncNav = document.querySelector('[data-view="sync"]');
if (syncNav) {
  syncNav.addEventListener('click', () => {
    loadWebDAVConfig();
  });
}

// =============================================================================
// Initialize
// =============================================================================

// When entering settings view, refresh the list
const settingsBtn = document.querySelector('[data-view="settings"]');
if (settingsBtn) {
  settingsBtn.addEventListener('click', () => {
    renderProfileList();
  });
}

async function loadSystemInfo() {
  const el = document.getElementById('sysVersion');
  const badge = document.getElementById('appVersion');
  try {
    const resp = await fetch(`${API_BASE}/api/system`);
    const data = await resp.json();
    if (badge && data && data.version) {
      badge.textContent = `Ver ${data.version}`;
      badge.title = `iExA-WIN ${data.version}`;
      badge.hidden = false;
    }
    if (el && data && data.label) {
      el.textContent = data.label;
      el.title = data.release ? `内核 ${data.release}` : data.label;
    }
  } catch {
    if (el) el.textContent = 'Windows';
  }
}

// =============================================================================
// Theme (light default)
// =============================================================================

const ACCENT_PRESETS = [
  { id: 'rose', label: '粉色', color: '#fe90b6' },
  { id: 'orange', label: '橙色', color: '#ff9845' },
  { id: 'yellow', label: '黄色', color: '#f6c945' },
  { id: 'green', label: '绿色', color: '#16a34a' },
  { id: 'cyan', label: '青色', color: '#21c9c3' },
  { id: 'blue', label: '蓝色', color: '#2563eb' },
  { id: 'purple', label: '紫色', color: '#ab83fa' },
];
// Retain the three original ids; the remaining presets persist their hex value.
const NAMED_ACCENTS = ['rose', 'blue', 'green'];
const LEGACY_ACCENT_HEX = { amber: '#ff9845', violet: '#ab83fa', mono: '#85858d', opencode: '#ff9845' };

// Keep the same colour and foreground rules on click, reload and mode changes.
function resolveAccentChoice(value) {
  const raw = String(value || '').trim().toLowerCase();
  const choice = Object.hasOwn(LEGACY_ACCENT_HEX, raw) ? LEGACY_ACCENT_HEX[raw] : raw;
  const preset = ACCENT_PRESETS.find(item => item.id === choice || item.color === choice);
  if (preset) return NAMED_ACCENTS.includes(preset.id) ? preset.id : preset.color;
  return /^#[0-9a-f]{6}$/.test(choice) ? choice : ACCENT_PRESETS[0].id;
}
let appearanceSaveTimer = null;
/** True while the server value is being hydrated; stops a load from re-saving. */
let appearanceHydrating = false;

function currentNoticeAppearance() {
  const { noticeEnabled, noticeTheme } = document.documentElement.dataset;
  return { noticeEnabled: noticeEnabled !== 'false', noticeTheme: THEME_PREFERENCES.includes(noticeTheme) ? noticeTheme : 'auto' };
}

function applyNoticeAppearance(value) {
  const enabled = value.noticeEnabled !== false;
  const theme = THEME_PREFERENCES.includes(value.noticeTheme) ? value.noticeTheme : 'auto';
  const root = document.documentElement;
  root.dataset.noticeEnabled = String(enabled);
  root.dataset.noticeTheme = theme;
  try {
    localStorage.setItem('iexa-notice-enabled', String(enabled));
    localStorage.setItem('iexa-notice-theme', theme);
  } catch { /* The current window still uses the new preference. */ }
  syncNoticeControls();
}

function syncNoticeControls() {
  const { noticeEnabled, noticeTheme } = currentNoticeAppearance();
  window.IexaNoticeCard?.setPreferences?.({ noticeEnabled, noticeTheme });
  const toggle = document.getElementById('noticeEnabledToggle');
  if (toggle) toggle.checked = noticeEnabled;
  document.querySelectorAll('#noticeThemeSeg [data-notice-theme-set]').forEach(button => {
    const selected = button.dataset.noticeThemeSet === noticeTheme;
    button.disabled = !noticeEnabled;
    button.classList.toggle('active', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
}

function currentAppearance() {
  return {
    ...currentNoticeAppearance(),
    scaleVersion: 2,
    ...(window.IexaUiScale?.current() || {fontScale:125,iconScale:100}),
    theme: getThemePreference(),
    motion: getMotionMode(),
    accent: getAccent(),
    collapseConsecutiveTools: consecutiveToolFoldEnabled(),
    locale: IexaI18n.getLocale(),
    sidebarWidth: panelWidthValue('sidebar', '--sidebar-width', 315),
  };
}

// Panel widths live on the panel itself (see initPanelResizers) so a drag does
// not invalidate the whole document; read them from there, falling back to the
// :root defaults that the stylesheet and startup settings provide.
function panelWidthValue(id, variable, fallback) {
  const element = document.getElementById(id);
  const value = element ? Number.parseInt(getComputedStyle(element).getPropertyValue(variable), 10) : NaN;
  return Number.isFinite(value) ? value : fallback;
}

function scheduleAppearanceSave() {
  if (appearanceSaveTimer) window.clearTimeout(appearanceSaveTimer);
  appearanceSaveTimer = window.setTimeout(async () => {
    appearanceSaveTimer = null;
    try {
      const snapshot = currentAppearance();
      await fetch(`${API_BASE}/api/appearance`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(snapshot),
      });
      try { localStorage.removeItem('iexa-skin'); } catch { /* */ }
      window.IexaAppearanceView?.flashSaved?.();
    } catch { /* localStorage remains the browser fallback */ }
  }, 180);
}

async function loadAppearanceSettings() {
  appearanceHydrating = true;
  try {
    const response = await fetch(`${API_BASE}/api/appearance`, { cache: 'no-store' });
    const value = await response.json();
    if (!response.ok) throw new Error(value.error || '读取外观设置失败');
    const preference = THEME_PREFERENCES.includes(value.theme) ? value.theme : 'dark';
    const mode = resolveTheme(preference);
    const accent = resolveAccentChoice(value.accent);
    document.documentElement.setAttribute('data-theme-mode', preference);
    document.documentElement.setAttribute('data-theme', mode);
    applyMotionMode(value.motion);
    window.IexaUiScale?.restore(value);
    applyAccent(accent, mode);
    applyNoticeAppearance(value);
    applyConsecutiveToolFoldSetting(value.collapseConsecutiveTools === true);
    const sidebarWidth = Math.max(315, Math.min(420, Number(value.sidebarWidth) || 315));
    if (window.IexaPanelWidths) {
      // The panel module owns these properties once it has run. Writing them on
      // :root as well would invalidate the computed style of every node in a
      // long transcript, and a late resolution could land in the middle of a
      // resize drag.
      window.IexaPanelWidths.set(sidebarWidth);
    } else {
      // First paint before the panel module exists: seed the inherited fallback
      // it reads on startup.
      document.documentElement.style.setProperty('--sidebar-width', `${sidebarWidth}px`);
    }
    try { localStorage.setItem('iexa-theme', preference); localStorage.setItem('iexa-accent', accent); localStorage.removeItem('iexa-skin'); } catch { /* */ }
    applyHighlightTheme(mode);
    syncThemeUI();
    window.IexaAppearanceView?.sync?.();
    // The backend mirrors the interface language. Adopt it only when this origin
    // has no local choice of its own: that is exactly the "restarted with a fresh
    // origin" case, and it must never override a newer local pick.
    try {
      const localChoice = localStorage.getItem('iexa-locale');
      if (value.locale && !localChoice && value.locale !== IexaI18n.getLocale()) {
        IexaI18n.setLocale(value.locale);
        const select = document.getElementById('localeSelect');
        if (select) select.value = value.locale;
        if (checkpointOpen) renderCheckpoints();
        const paletteInput = document.getElementById('commandPaletteInput');
        renderCommandPalette(paletteInput ? paletteInput.value : '');
        syncPermissionModeUI();
      }
    } catch { /* storage may be unavailable */ }
  } catch { /* keep preload/localStorage appearance */ }
  finally { appearanceHydrating = false; }
}

function getMotionMode() {
  const value = document.documentElement.getAttribute('data-motion');
  return ['system', 'full', 'reduced'].includes(value) ? value : 'system';
}

function applyMotionMode(value) {
  const mode = ['system', 'full', 'reduced'].includes(value) ? value : 'system';
  document.documentElement.setAttribute('data-motion', mode);
  try { localStorage.setItem('iexa-motion', mode); } catch { /* current window still applies it */ }
}

// "Follow system" is a real choice, but on Windows the flag behind it is the
// same one that "Show animations in Windows" controls, and it is off on plenty
// of desktops, RDP sessions and servers. When that happens the app looks
// frozen and nobody knows why, so say it next to the setting instead of
// silently animating nothing.
let motionHintBase;
function syncMotionHint() {
  const hint = document.getElementById('motionHelp');
  if (!hint) return;
  if (motionHintBase === undefined) motionHintBase = hint.textContent || '';
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  const suppressed = getMotionMode() === 'system' && reduced;
  hint.textContent = suppressed
    ? `${motionHintBase} 系统当前要求减少动效，选择「完整动效」可覆盖。`
    : motionHintBase;
}

function setMotionMode(value) {
  applyMotionMode(value);
  syncThemeUI();
  scheduleAppearanceSave();
}

const THEME_PREFERENCES = ['light', 'dark', 'auto'];

/** What the operating system says right now. */
function systemPrefersDark() {
  try { return window.matchMedia?.('(prefers-color-scheme: dark)').matches === true; } catch { return false; }
}

/** The stored choice: a fixed mode, or `auto` to keep following the system. */
function getThemePreference() {
  const value = document.documentElement.getAttribute('data-theme-mode');
  return THEME_PREFERENCES.includes(value) ? value : getThemeMode();
}

/** `data-theme` is always a concrete colour; stylesheets and skins never see
 *  `auto`. Resolving late is what makes the system flip a repaint, not a save. */
function resolveTheme(preference) {
  if (preference === 'auto') return systemPrefersDark() ? 'dark' : 'light';
  return preference === 'dark' ? 'dark' : 'light';
}

function getThemeMode() {
  return document.documentElement.getAttribute('data-theme') || 'light';
}

function getAccent() {
  const root = document.documentElement;
  const selected = root.getAttribute('data-accent') || 'rose';
  if (selected !== 'custom') return resolveAccentChoice(selected);
  const colour = root.style.getPropertyValue('--accent').trim();
  if (colour) return resolveAccentChoice(colour);
  try { return resolveAccentChoice(localStorage.getItem('iexa-accent')); }
  catch { return ACCENT_PRESETS[0].id; }
}

/**
 * Paint a theme preference.
 *
 * `save` is false on two paths that are not user edits: the boot-time fallback
 * and the system-change repaint. Writing an appearance record for either would
 * turn "follow Windows" into a fixed colour the first time Windows flipped.
 */
function applyThemePreference(preference, save = true) {
  const choice = THEME_PREFERENCES.includes(preference) ? preference : 'light';
  const mode = resolveTheme(choice);
  document.documentElement.setAttribute('data-theme-mode', choice);
  document.documentElement.setAttribute('data-theme', mode);
  try { localStorage.setItem('iexa-theme', choice); } catch { /* */ }
  applyAccent(getAccent(), mode);
  applyHighlightTheme(mode);
  syncThemeUI();
  window.IexaAppearanceView?.sync?.();
  if (save) scheduleAppearanceSave();
}

function setThemeMode(mode) {
  applyThemePreference(mode, true);
}

function applyHighlightTheme(mode) {
  const light = document.getElementById('hljs-theme-light');
  const dark = document.getElementById('hljs-theme-dark');
  if (light) light.disabled = mode === 'dark';
  if (dark) dark.disabled = mode !== 'dark';
}

function applyAccent(value, mode = getThemeMode()) {
  const root = document.documentElement;
  const accent = resolveAccentChoice(value);
  const custom = accent.startsWith('#');
  root.setAttribute('data-accent', custom ? 'custom' : accent);
  root.style.setProperty('--accent', custom ? accent : '');
  root.style.setProperty('--accent-hover', custom
    ? `color-mix(in srgb, ${accent} 82%, ${mode === 'dark' ? '#ffffff' : '#000000'})` : '');
  root.style.setProperty('--accent-light', custom
    ? `color-mix(in srgb, ${accent} ${mode === 'dark' ? '18%' : '14%'}, transparent)` : '');
  try { localStorage.setItem('iexa-accent', accent); } catch { /* */ }
  return accent;
}

function setAccent(value) {
  applyAccent(value);
  syncThemeUI();
  scheduleAppearanceSave();
}

function renderAccentDots() {
  const box = document.getElementById('accentPicker');
  if (!box) return;
  const accent = getAccent();
  const value = ACCENT_PRESETS.find(item => item.id === accent)?.color || accent;
  box.innerHTML = ACCENT_PRESETS.map(item => {
    const shade = item.color;
    const active = value === shade;
    return `<button type="button" class="accent-dot${active ? ' active' : ''}"
      data-accent="${item.id}" title="${item.label}" aria-label="${item.label}" aria-pressed="${active}"
      style="--dot-color:${shade}; background:${shade};"></button>`;
  }).join('');
  box.querySelectorAll('.accent-dot').forEach(btn => {
    btn.addEventListener('click', () => setAccent(btn.dataset.accent));
  });
  const color = document.getElementById('skinAccent');
  const text = document.getElementById('skinAccentHex');
  if (color && color.value.toLowerCase() !== value) color.value = value;
  if (text && text.value.toLowerCase() !== value) text.value = value;
}

// Windows switching to dark while the app is open is invisible unless the app
// says so; without this the palette just changes under the user's hands and
// gets blamed on a bug. Same shape as the motion hint above.
function syncThemeHint() {
  const hint = document.getElementById('themeHelp');
  if (!hint) return;
  const base = IexaI18n.t('ui.300');
  hint.textContent = getThemePreference() === 'auto'
    ? `${base} ${IexaI18n.t('ui.299', { mode: IexaI18n.t(getThemeMode() === 'dark' ? 'ui.237' : 'ui.236') })}`
    : base;
}

function syncThemeUI() {
  window.IexaUiScale?.sync();
  document.querySelectorAll('#motionSeg [data-motion-set]').forEach((button) => {
    const active = button.dataset.motionSet === getMotionMode();
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  syncMotionHint();
  syncThemeHint();
  const collapseTools = document.getElementById('collapseToolsToggle');
  if (collapseTools) {
    collapseTools.checked = consecutiveToolFoldEnabled();
    collapseTools.setAttribute('aria-checked', String(collapseTools.checked));
    const state = collapseTools.closest('.appearance-switch')?.querySelector('.appearance-switch-state');
    if (state) state.textContent = collapseTools.checked ? state.dataset.on : state.dataset.off;
  }
  const preference = getThemePreference();
  document.querySelectorAll('#themeSeg [data-theme-set]').forEach((btn) => {
    // The selection is the choice, not the colour it currently resolves to, so
    // "auto" stays lit while Windows flips underneath it.
    const active = btn.dataset.themeSet === preference;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  window.IexaAppearanceView?.sync?.();
  renderAccentDots();
}

function initTheme() {
  const setUiScale = (change) => {
    if (!window.IexaUiScale) return;
    window.IexaUiScale.apply({...window.IexaUiScale.current(),...change});
    window.IexaUiScale.sync();
    window.IexaAppearanceView?.sync?.();
    scheduleAppearanceSave();
  };
  document.getElementById('uiFontScale')?.addEventListener('input', event => {
    setUiScale({fontScale: window.IexaUiScale?.fontScaleFromPercent(event.target.value)});
  });
  document.getElementById('uiIconScale')?.addEventListener('input', event => setUiScale({iconScale:Number(event.target.value)}));
  document.getElementById('uiScaleReset')?.addEventListener('click', () => setUiScale(window.IexaUiScale.defaults));
  document.querySelectorAll('#motionSeg [data-motion-set]').forEach((button) => {
    button.addEventListener('click', () => setMotionMode(button.dataset.motionSet));
  });
  syncNoticeControls();
  const colorInput = document.getElementById('skinAccent');
  const hexInput = document.getElementById('skinAccentHex');
  const commitCustomAccent = input => {
    const value = String(input?.value || '').trim();
    if (/^#[0-9a-f]{6}$/i.test(value)) setAccent(value);
  };
  colorInput?.addEventListener('input', () => commitCustomAccent(colorInput));
  hexInput?.addEventListener('input', () => commitCustomAccent(hexInput));
  hexInput?.addEventListener('change', () => {
    if (!/^#[0-9a-f]{6}$/i.test(hexInput.value.trim())) renderAccentDots();
  });
  document.getElementById('noticeEnabledToggle')?.addEventListener('change', event => {
    applyNoticeAppearance({ ...currentNoticeAppearance(), noticeEnabled: event.target.checked });
    scheduleAppearanceSave();
  });
  document.querySelectorAll('#noticeThemeSeg [data-notice-theme-set]').forEach(button => {
    button.addEventListener('click', () => {
      if (button.disabled) return;
      applyNoticeAppearance({ ...currentNoticeAppearance(), noticeTheme: button.dataset.noticeThemeSet });
      scheduleAppearanceSave();
    });
  });
  const motionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  if (motionQuery?.addEventListener) motionQuery.addEventListener('change', syncMotionHint);
  else motionQuery?.addListener?.(syncMotionHint);
  // Windows can flip light/dark while the app is open. Repaint in place for
  // `auto`; a fixed mode ignores the event, which is the whole point of fixing it.
  const colorSchemeQuery = window.matchMedia?.('(prefers-color-scheme: dark)');
  const followSystemTheme = () => {
    if (getThemePreference() === 'auto') applyThemePreference('auto', false);
  };
  if (colorSchemeQuery?.addEventListener) colorSchemeQuery.addEventListener('change', followSystemTheme);
  else colorSchemeQuery?.addListener?.(followSystemTheme);
  document.getElementById('collapseToolsToggle')?.addEventListener('change', (event) => setConsecutiveToolFold(event.target.checked));

  window.IexaAppearanceView?.init?.();
  document.getElementById('appearanceResetAll')?.addEventListener('click', () => {
    setUiScale(window.IexaUiScale.defaults);
    applyNoticeAppearance({ noticeEnabled: true, noticeTheme: 'auto' });
    setMotionMode('system');
    setAccent('rose');
    window.IexaAppearanceView?.sync?.();
    scheduleAppearanceSave();
  });

  const accent = getAccent();
  // InitialAppearance resolves both attributes before first paint. A host page
  // that skipped it (a bare embed, a test fixture) gets the same treatment here.
  if (!document.documentElement.getAttribute('data-theme-mode')) {
    document.documentElement.setAttribute('data-theme-mode', getThemeMode());
  }
  if (!document.documentElement.getAttribute('data-theme')) applyThemePreference(getThemePreference(), false);
  applyAccent(accent, getThemeMode());
  applyHighlightTheme(getThemeMode());

  document.querySelectorAll('#themeSeg [data-theme-set]').forEach((btn) => {
    btn.addEventListener('click', () => setThemeMode(btn.dataset.themeSet));
  });

  syncThemeUI();
}

// Start
// Boots at most once. A phone that scans the pairing QR while this origin is
// already open only gets a same-document fragment navigation, so
// services/MobileBridge.js calls init() again once the token lands. The state
// machine keeps that second call from doubling every listener, and appBootRetry
// covers a scan that arrives while the first attempt is still awaiting the gate.
let appBootState = 'idle';
let appBootRetry = false;
/* =============================================================================
   开机自启
   ============================================================================= */

/**
 * 侧栏「新聊天」上方那个开关。
 *
 * 状态只有一份：Windows 的 HKCU Run 项。开关不缓存自己的选择，每次展开都问
 * 服务器读注册表，所以别的工具把自启关掉时，这里显示的是机器真正会做的事。
 */
async function initAutostartToggle() {
  const input = document.getElementById('autostartToggle');
  if (!input) return;
  const label = input.closest('.sidebar-autostart');

  const reflect = (state) => {
    const supported = !state || state.supported !== false;
    input.checked = !!(state && state.enabled);
    input.disabled = !supported;
    if (!label) return;
    label.title = !supported
      ? '仅 Windows 支持开机自启'
      : (input.checked ? `开机时自动启动 iExA 服务` : '开机时自动启动 iExA 服务（当前关闭）');
  };

  try {
    reflect(await fetch(`${API_BASE}/api/autostart`).then((response) => response.json()));
  } catch {
    /* 读不到就按关闭显示，点一下会再试 */
  }

  input.addEventListener('change', async () => {
    const wanted = input.checked;
    input.disabled = true;
    try {
      const response = await fetch(`${API_BASE}/api/autostart`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: wanted }),
      });
      const state = await response.json().catch(() => ({}));
      // 回读的结果才算数：注册表可能拒绝写入。
      if (!response.ok || state.enabled !== wanted) throw new Error(state.error || '写入注册表失败');
      reflect(state);
      window.IexaDialogs?.toast?.(wanted ? '已设为开机自启' : '已取消开机自启');
    } catch (error) {
      input.checked = !wanted;
      window.IexaDialogs?.toast?.(error.message || '开机自启设置失败');
    } finally {
      reflect(await fetch(`${API_BASE}/api/autostart`).then((response) => response.json()).catch(() => null));
    }
  });
}

async function init() {
  installMobilePairWatch();
  if (appBootState === 'done') return;
  if (appBootState === 'running') { appBootRetry = true; return; }
  appBootState = 'running';
  if (!await verifyMobileAccess()) {
    appBootState = 'idle';
    if (appBootRetry) { appBootRetry = false; return init(); }
    return;
  }
  appBootRetry = false;
  initTheme();
  void initAutostartToggle();
  await loadAppearanceSettings();
  initPermissionModeUI();
  await loadPermissionMode();
  initPanelResizers();
  // Readiness marker: panel drag only works from here on, so tests and the
  // shell's own restore logic can tell "laid out" from "interactive".
  document.body.dataset.panelResize = 'ready';
  initSessionListModule();
  initTranscriptScroll();
  initImageGallery();
  initModelProfilesModule();
  initBalanceView();
  initComposerHint();
  initShareConversation();
  // The sidebar is one scroll container now (#sidebarScroll); the old
  // "route the wheel to the nav rail and scroll the clicked button into view"
  // helper went with the split scrollers, and its scrollIntoView was what yanked
  // the list back to the top on every nav click.
  initMobileDrawers();
  window.IexaPanelVisibility?.init();
  document.getElementById('archiveManagerBtn')?.addEventListener('click', showArchiveManager);
document.getElementById('checkpointBtn')?.addEventListener('click', (event) => {
  event.stopPropagation();
  setCheckpointOpen(!checkpointOpen);
});
document.getElementById('checkpointRefresh')?.addEventListener('click', () => renderCheckpoints());
document.addEventListener('click', (event) => {
  // The panel is portalled to <body>, so it is no longer inside .checkpoint-wrap.
  if (checkpointOpen && !event.target.closest?.('.checkpoint-wrap, #checkpointPopover')) setCheckpointOpen(false);
});

// ---- Command palette (Ctrl/Cmd+K) ----
const COMMAND_PALETTE_ACTIONS = [
  { id: 'new-session', key: 'palette.newSession', run: () => document.getElementById('newSessionBtn')?.click() },
  { id: 'chat', key: 'palette.chat', run: () => document.querySelector('.nav-btn[data-view="chat"]')?.click() },
  { id: 'skills', key: 'palette.skills', run: () => document.querySelector('.nav-btn[data-view="skills"]')?.click() },
  { id: 'scheduled', key: 'palette.scheduled', run: () => document.querySelector('.nav-btn[data-view="scheduled"]')?.click() },
  { id: 'mcp', key: 'palette.mcp', run: () => document.querySelector('.nav-btn[data-view="mcp"]')?.click() },
  { id: 'plugins', key: 'palette.plugins', run: () => document.querySelector('.nav-btn[data-view="plugins"]')?.click() },
  { id: 'settings', key: 'palette.settings', run: () => document.querySelector('.nav-btn[data-view="settings"]')?.click() },
  { id: 'appearance', key: 'palette.appearance', run: () => document.querySelector('.nav-btn[data-view="appearance"]')?.click() },
  { id: 'token-usage', key: 'palette.tokenUsage', run: () => document.querySelector('.nav-btn[data-view="token-calculator"]')?.click() },
  { id: 'checkpoints', key: 'palette.checkpoints', run: () => setCheckpointOpen(true) },
  { id: 'plan', key: 'palette.plan', run: () => setPermissionMode('plan') },
  { id: 'risk', key: 'palette.risk', run: () => setPermissionMode('risk') },
  { id: 'diagnostics', key: 'palette.diagnostics', run: () => exportDiagnostics() },
];

let commandPaletteItems = [];
let commandPaletteIndex = 0;

function commandPaletteOpen() {
  const palette = document.getElementById('commandPalette');
  return Boolean(palette) && palette.hidden === false;
}

function closeCommandPalette() {
  const palette = document.getElementById('commandPalette');
  if (palette) palette.hidden = true;
}

function renderCommandPalette(query = '') {
  const list = document.getElementById('commandPaletteList');
  if (!list) return;
  const needle = query.trim().toLowerCase();
  commandPaletteItems = COMMAND_PALETTE_ACTIONS.filter((item) => {
    if (!needle) return true;
    const label = IexaI18n.t(item.key).toLowerCase();
    return label.includes(needle) || item.id.includes(needle);
  });
  commandPaletteIndex = 0;
  if (!commandPaletteItems.length) {
    list.innerHTML = `<div class="command-palette-empty">${escapeHtml(IexaI18n.t('palette.empty'))}</div>`;
    return;
  }
  list.innerHTML = commandPaletteItems.map((item, index) => `
    <button type="button" class="command-palette-item${index === 0 ? ' active' : ''}" role="option" data-id="${escapeHtml(item.id)}">
      <span class="command-palette-label">${escapeHtml(IexaI18n.t(item.key))}</span>
      ${item.hint ? `<span class="command-palette-hint">${escapeHtml(item.hint)}</span>` : ''}
    </button>`).join('');
  list.querySelectorAll('.command-palette-item').forEach((button) => {
    button.addEventListener('click', () => runCommandPaletteItem(button.dataset.id || ''));
  });
}

function moveCommandPaletteSelection(delta) {
  const list = document.getElementById('commandPaletteList');
  if (!list || !commandPaletteItems.length) return;
  commandPaletteIndex = (commandPaletteIndex + delta + commandPaletteItems.length) % commandPaletteItems.length;
  list.querySelectorAll('.command-palette-item').forEach((button, index) => {
    button.classList.toggle('active', index === commandPaletteIndex);
  });
}

function runCommandPaletteItem(id) {
  const action = COMMAND_PALETTE_ACTIONS.find((item) => item.id === id);
  closeCommandPalette();
  if (!action) return;
  try { action.run(); } catch (error) { addError(error.message || String(error)); }
}

function openCommandPalette() {
  const palette = document.getElementById('commandPalette');
  const input = document.getElementById('commandPaletteInput');
  if (!palette || !input) return;
  palette.hidden = false;
  input.value = '';
  renderCommandPalette('');
  input.focus();
}

function initCommandPalette() {
  const palette = document.getElementById('commandPalette');
  const input = document.getElementById('commandPaletteInput');
  if (!palette || !input) return;
  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      if (commandPaletteOpen()) closeCommandPalette(); else openCommandPalette();
      return;
    }
    if (!commandPaletteOpen()) return;
    if (event.key === 'Escape') { event.preventDefault(); closeCommandPalette(); return; }
    if (event.key === 'ArrowDown') { event.preventDefault(); moveCommandPaletteSelection(1); return; }
    if (event.key === 'ArrowUp') { event.preventDefault(); moveCommandPaletteSelection(-1); return; }
    if (event.key === 'Enter') {
      event.preventDefault();
      const active = commandPaletteItems[commandPaletteIndex];
      if (active) runCommandPaletteItem(active.id);
    }
  });
  input.addEventListener('input', () => renderCommandPalette(input.value));
  palette.addEventListener('click', (event) => {
    if (event.target === palette) closeCommandPalette();
  });
}

initCommandPalette();

// ---- UI locale ----
IexaI18n.init();
IexaI18n.apply(document);
syncThemeHint();
IexaI18n.onLocaleChange(syncThemeHint);
const localeSelect = document.getElementById('localeSelect');
if (localeSelect) {
  localeSelect.value = IexaI18n.getLocale();
  localeSelect.addEventListener('change', () => {
    IexaI18n.setLocale(localeSelect.value);
    // Mirror the choice to the backend: localStorage alone is per-origin and is
    // lost whenever the renderer is served from a different port.
    scheduleAppearanceSave();
    if (checkpointOpen) renderCheckpoints();
    const paletteInput = document.getElementById('commandPaletteInput');
    renderCommandPalette(paletteInput ? paletteInput.value : '');
    syncPermissionModeUI();
  });
}
  initHtmlPreview();
  initMobileBridge();
  initTextContextMenu();
  initFilesPanel();
  initUsageInsights();
  await loadProjectState();
  initTerminalPanel();
  initMcpPanel();
  initPluginPanel();
  initSkillsUI();
  initSoulUI();
  initScheduledTasks();
  await loadSoul();
  await loadSystemInfo();
  await refreshModelSelector();
  // Subscribe before fetching the first history snapshot. Hold stream events
  // until its cursor is installed, including frames arriving during layout.
  // Keep only view preferences in this tab, never a second copy of messages.
  window.addEventListener('beforeunload', rememberRunningView);
  const subscription = startConversationSync();
  const initialHistory = subscription.then(() => loadSessionList());
  conversationEventQueue = initialHistory;
  await initialHistory;
  if (currentSessionId === visibleSessionId && !sessionRuntimes.get(currentSessionId)?.isProcessing) {
    const initialId = currentSessionId;
    scrollHistoryToLatest(initialId);
    window.setTimeout(() => {
      if (!sessionRuntimes.get(initialId)?.isProcessing) scrollHistoryToLatest(initialId);
    }, 350);
  }
  syncSubAgentView();
  initGoalBanner();
  void refreshGoalBanner();
  refreshScheduledBadge();

  // 通知上点了「发送」：切到那条会话，把光标放进输入框。
  //
  // Windows 只在打包应用里把输入框的内容交还给程序；这里是非打包应用，
  // protocol 激活只会带上 action 的 arguments，用户打的字到不了这边。所以
  // 这一步只负责把人送到能打字的地方，不假装那条消息已经发出去了。
  const toastReply = new URLSearchParams(location.search).get('reply');
  if (toastReply) {
    history.replaceState(null, '', location.pathname);
    if (toastReply !== currentSessionId) {
      try { await switchSession(toastReply, false); } catch { /* 会话可能已删 */ }
    }
    window.setTimeout(() => {
      chatInput?.focus();
      scrollToBottom();
    }, 400);
  }
  appBootState = 'done';
  if (appBootRetry) { appBootRetry = false; return init(); }
}

init();

