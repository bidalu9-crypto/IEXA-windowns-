// =============================================================================
// Model profiles
//
// Multi-model profile list, editor, placeholders, thinking-level persistence
// and the model selector.
//
// Classic script, extracted verbatim from app.js. Top-level declarations land
// in the global lexical environment, so app.js and the other services keep
// calling these by bare name. index.html fixes the load order; nothing here
// touches the DOM at load time.
// =============================================================================
const MODEL_PLACEHOLDERS = {
  anthropic: 'claude-sonnet-4-20250514', openai: 'gpt-4o', gemini: 'gemini-2.5-flash',
  deepseek: 'deepseek-chat', openrouter: 'openai/gpt-4o', xai: 'grok-3', custom: 'your-model-id',
};

const BASE_URL_HINTS = {
  anthropic: 'https://api.anthropic.com', openai: 'https://api.openai.com', gemini: '',
  deepseek: 'https://api.deepseek.com', openrouter: 'https://openrouter.ai/api',
  xai: 'https://api.x.ai', custom: 'https://your-api-endpoint.com/v1',
};

let profilesCache = [];
let activeProfileId = '';

async function fetchProfiles() {
  // A profile fetch started during a PUT may return the old level even after
  // the save has finished. Accept snapshots only across a quiet interval.
  const thinkingRevision = thinkingSavePending ? null : thinkingLevelSaveRevision;
  const resp = await fetch(`${API_BASE}/api/profiles`);
  const data = await resp.json();
  profilesCache = data.profiles || [];
  const uaInput = document.getElementById('profileEditorUserAgent');
  if (uaInput && data.defaultUserAgent) uaInput.placeholder = data.defaultUserAgent;
  const proxyInput = document.getElementById('profileEditorProxy');
  if (proxyInput) {
    if (document.activeElement !== proxyInput) proxyInput.value = data.proxy || '';
    if (proxyInput.dataset.bound !== '1') {
      proxyInput.dataset.bound = '1';
      // 代理是全局设置，单独保存：改完立刻生效，不需要重启，也不用重存模型档案。
      proxyInput.addEventListener('change', async () => {
        try {
          const response = await fetch(`${API_BASE}/api/proxy`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ proxy: proxyInput.value.trim() }),
          });
          const result = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(result.error || '保存代理失败');
          proxyInput.value = result.configured || '';
          proxyInput.title = result.effective ? `生效：${result.effective}` : '直连';
          if (typeof addError === 'function') addError(`网络代理：${result.effective || '直连'}`);
        } catch (error) {
          if (typeof addError === 'function') addError(error?.message || String(error));
        }
      });
    }
  }
  activeProfileId = data.activeProfileId || '';
  if (data.thinkingLevel && thinkingRevision === thinkingLevelSaveRevision) {
    thinkingPreference = normalizeThinkingLevel(data.thinkingLevel);
    try { localStorage.setItem('iexa-thinking-level', thinkingPreference); } catch (e) {}
    if (thinkingPreference !== 'ultra') followThinkingMax = false;
    renderThinkingPreference();
  }
  if (data.contextCompactionLimit !== undefined && data.contextCompactionLimit !== null) {
    currentContextCompactionLimit = normalizeContextCompactionLimit(data.contextCompactionLimit);
  }
  // Default ceiling when nothing has been chosen: 1M, paired with the 80%
  // trigger below. Both are overridable in the composer chip.
  if (!currentContextCompactionLimit) currentContextCompactionLimit = DEFAULT_CONTEXT_COMPACTION_LIMIT;
  applyContextCompactionUI(currentContextCompactionLimit);
  return data;
}

// ---- Reasoning picker ----
let modelSelectorProfiles = [];

function normalizeThinkingLevel(v) {
  const id = String(v || '').toLowerCase();
  return THINKING_LEVEL_ORDER.includes(id) ? id : 'medium';
}

const THINKING_LEVEL_ORDER = ['off', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
let thinkingLevelSaveQueue = Promise.resolve();
let thinkingLevelSaveRevision = 0;
let thinkingSavePending = false;
// Keep the requested preference separate from currentThinkingLevel, which
// describes what the visible session's provider can actually receive.
let thinkingPreference;
let followThinkingMax = false;

// Mirror ModelCapabilities for gateway aliases and older profile responses.
function claudeThinkingCapForProfile(profile) {
  const id = String(profile?.model || '').toLowerCase().replace(/[._\s]/g, '-');
  const isClaude = /claude|anthropic/.test(id) || /^(?:anthropic|claude)$/i.test(profile?.provider);
  if (!isClaude) return undefined;
  // Claude models support thinking across the family, including Haiku/Fable.
  return 'max';
}

function thinkingMaxLevelForModel(profile) {
  if (!profile || !profile.model) return 'xhigh';
  const claude = claudeThinkingCapForProfile(profile);
  if (claude) return claude;
  const model = String(profile.model).toLowerCase().replace(/[._]/g, '-');
  // Older servers may omit the V4 ceiling despite supporting its max step.
  if (model.includes('deepseek-v4')) return 'high';
  if (THINKING_LEVEL_ORDER.includes(profile.maxThinkingLevel)) return profile.maxThinkingLevel;
  const provider = String(profile.provider || '').toLowerCase();
  if (/mimo|agnes|seed-|bytedance-seed|doubao/.test(model)) return 'high';
  // GPT 的顶档统一叫 Ultra：它和网关的 max 是同一个值，界面只留一个名字。
  if (/(?:^|[/:-])gpt-?(?:[5-9]|[1-9][0-9]+)(?:$|[/:-])/.test(model) || /(?:^|-)o[1-9](?:-|$)/.test(model)) return 'ultra';
  if (/(?:^|[/:-])glm-5-3-(?:flash|falsh)(?:$|[/:-])/.test(model)) return 'high';
  if (/o[1-9]|deepseek|reason|thinking|\br1\b|qwq|grok/.test(model) || provider === 'deepseek' || provider === 'xai') return 'xhigh';
  return 'off';
}

/**
 * 这个模型真正可选的档位，一项对应一个线上值。
 *
 * 以前滑块的范围是「全局 ORDER 按 maxThinkingLevel 切片」，于是出现两种谎：
 * 有的档位选得出来但请求里被折成别的值（DeepSeek 的 high 发 medium、GPT 的
 * xhigh 发 high），有的档位模型明明收却因为封顶设低了而根本不出现。现在服务端
 * 直接下发 thinkingLevels，一项一值；老服务端只给封顶，就退回「上限前缀」。
 */
function thinkingLevelsForProfile(profile) {
  const wire = thinkingWireForModel(profile);
  if (wire === 'unsupported') return ['off'];
  if (wire === 'model-decides') return ['off', 'low', 'medium', 'high'];
  const claude = claudeThinkingCapForProfile(profile);
  if (claude) return THINKING_LEVEL_ORDER.slice(0, THINKING_LEVEL_ORDER.indexOf(claude) + 1);
  if (Array.isArray(profile?.thinkingLevels) && profile.thinkingLevels.length) {
    const list = profile.thinkingLevels.filter(level => THINKING_LEVEL_ORDER.includes(level));
    if (list.length) return list;
  }
  // 老服务端兜底：DeepSeek V4 的选择器固定四档，其余按封顶取前缀。
  if (/deepseek[-._]v4/i.test(profile?.model || '')) return ['off', 'low', 'medium', 'high'];
  const maxLevel = thinkingMaxLevelForModel(profile);
  const maxIndex = THINKING_LEVEL_ORDER.indexOf(maxLevel);
  if (maxIndex <= 0) return ['off'];
  const ladder = THINKING_LEVEL_ORDER.slice(0, maxIndex + 1);
  // max 与 ultra 是同一个线上值，只保留 Ultra。
  return ladder.includes('max') ? ladder.filter(level => level !== 'max') : ladder;
}

/** 当前会话模型的档位列表，事件处理器和渲染共用同一份。 */
function currentThinkingLevels() {
  return thinkingLevelsForProfile(activeSessionProfile());
}

/** 把任意存下来的档位落到这个模型列表里最接近的一档（只向下，不向上）。 */
function snapThinkingLevel(level, levels) {
  const stored = normalizeThinkingLevel(level);
  // max 和 ultra 是同一个线上值：存了 max 而列表用 Ultra 表示顶档（或反过来）
  // 时落到 Ultra，而不是因为名字不同就降一级。
  const alias = stored === 'max' ? 'ultra' : stored === 'ultra' ? 'max' : '';
  const rank = Math.max(
    THINKING_LEVEL_ORDER.indexOf(stored),
    alias ? THINKING_LEVEL_ORDER.indexOf(alias) : -1,
  );
  let index = 0;
  for (let i = 0; i < levels.length; i++) {
    if (THINKING_LEVEL_ORDER.indexOf(levels[i]) <= rank) index = i;
  }
  return index;
}

/** Map a legacy recorded level onto the active model's visible ladder so an
 * old DeepSeek V4 turn saved as xhigh/max reads as the "高" it equals today. */
function thinkingLevelForDisplay(level) {
  const levels = thinkingLevelsForProfile(activeSessionProfile());
  const normalized = normalizeThinkingLevel(level);
  return levels.includes(normalized) ? normalized : (levels[snapThinkingLevel(normalized, levels)] || normalized);
}

/**
 * Mirrors the provider request builders in src/main/providers. A level that is
 * never serialised must not look selectable: 'model-decides' means the model
 * picks its own depth, 'unsupported' means it has no reasoning mode at all.
 */
function thinkingWireForModel(profile) {
  if (!profile || !profile.model) return 'unsupported';
  const claude = claudeThinkingCapForProfile(profile);
  if (claude) return claude === 'off' ? 'unsupported' : 'levels';
  const wire = profile.thinkingWire;
  if (wire === 'levels' || wire === 'model-decides' || wire === 'unsupported') return wire;
  const model = String(profile.model).toLowerCase().replace(/[._]/g, '-');
  const provider = String(profile.provider || '').toLowerCase();
  if (provider === 'anthropic' || provider === 'gemini') return 'levels';
  if (model.includes('deepseek-v4')) return 'levels';
  if (/(?:^|[/:-])glm-5-3-(?:flash|falsh)(?:$|[/:-])/.test(model)) return 'levels';
  if (/(^|[/:-])deepseek-(?:chat|reasoner|r1)(?:[/:-]|$)/.test(model) || model.includes('deepseek') || provider === 'deepseek') return 'model-decides';
  if (/gpt-?(?:[5-9]|[1-9][0-9]+)|o[1-9]|reason|thinking|qwq|grok|(?:^|[/:-])r1(?:$|[/:-])/.test(model) || provider === 'xai') return 'levels';
  return 'unsupported';
}

function applyThinkingLevelUI(level, followMax = false) {
  const activeProfile = activeSessionProfile();
  const wrap = document.getElementById('thinkingLevelWrap');
  if (wrap) wrap.hidden = !activeProfile?.model;
  const wire = thinkingWireForModel(activeProfile);
  const claudeCap = claudeThinkingCapForProfile(activeProfile);
  const levels = thinkingLevelsForProfile(activeProfile);
  const maxIndex = levels.length - 1;
  const selected = snapThinkingLevel(level, levels);
  currentThinkingLevel = levels[selected];
  const atMax = wire === 'levels' && maxIndex > 0 && selected === maxIndex;
  const continuous = atMax && followMax;
  const isV4 = /deepseek[-._]v4/i.test(activeProfile?.model || '');
  // 每个档位现在都有自己的名字和真实值，不再需要「滑到顶显示 Ultra」的伪装。
  const actualLabel = IexaI18n.t(THINKING_LEVELS[currentThinkingLevel].labelKey);
  const levelLabel = wire === 'model-decides' ? IexaI18n.t('think.auto')
    : wire === 'unsupported' ? IexaI18n.t(claudeCap === 'off' ? 'think.off' : 'think.na')
    : continuous ? IexaI18n.t('think.continuous')
    : actualLabel;
  const btn = document.getElementById('thinkingLevelBtn');
  const label = document.getElementById('thinkingLevelLabel');
  const menu = document.getElementById('thinkingLevelMenu');
  const detail = continuous ? IexaI18n.t('think.actualLevel', { level: actualLabel }) : '';
  if (label) label.textContent = levelLabel;
  if (btn) {
    btn.dataset.level = currentThinkingLevel;
    btn.dataset.atMax = String(atMax);
    btn.dataset.continuous = String(continuous);
    btn.title = [IexaI18n.t('think.levelTitle', { level: levelLabel }), detail].filter(Boolean).join('\n');
    btn.disabled = wire !== 'levels' || levels.length <= 1;
  }
  if (!menu || !btn) return;
  menu.dataset.atMax = String(atMax);
  menu.dataset.continuous = String(continuous);
  const slider = document.getElementById('thinkingLevelSlider');
  const value = document.getElementById('thinkingSliderValue');
  const description = document.getElementById('thinkingSliderDescription');
  const model = document.getElementById('thinkingSliderModel');
  const infinity = document.getElementById('thinkingSliderInfinity');
  const note = document.getElementById('thinkingSliderNote');
  const track = document.getElementById('thinkingSliderTrack');
  const ticks = document.getElementById('thinkingSliderTicks');
  value.textContent = levelLabel;
  value.title = detail;
  description.hidden = continuous;
  description.textContent = continuous ? '' : IexaI18n.t(THINKING_LEVELS[currentThinkingLevel].descKey);
  model.hidden = !continuous;
  model.disabled = !modelSelectorProfiles.length;
  const modelName = activeProfile?.name || activeProfile?.model || IexaI18n.t(model.disabled ? 'model.none' : 'model.choose');
  document.getElementById('thinkingSliderModelName').textContent = modelName;
  model.title = modelName;
  model.setAttribute('aria-label', IexaI18n.t('tip.selectModel') + ' · ' + modelName);
  infinity.disabled = btn.disabled;
  infinity.setAttribute('aria-pressed', String(continuous));
  const noteKey = wire === 'model-decides' ? 'think.noteAuto'
    : wire === 'unsupported' ? 'think.noteUnsupported' : isV4 ? 'think.noteV4' : '';
  note.textContent = noteKey ? IexaI18n.t(noteKey) : '';
  note.hidden = !noteKey;
  slider.max = String(maxIndex);
  slider.value = String(selected);
  slider.disabled = maxIndex === 0 || wire !== 'levels';
  slider.setAttribute('aria-valuetext', [levelLabel, detail].filter(Boolean).join(' · '));
  track.dataset.atMax = String(atMax);
  track.style.setProperty('--thinking-fill', String(maxIndex ? selected / maxIndex : 0));
  if (ticks.childElementCount !== maxIndex + 1) {
    ticks.replaceChildren(...Array.from({ length: maxIndex + 1 }, () => document.createElement('span')));
  }
  for (let i = 0; i <= maxIndex; i++) ticks.children[i].classList.toggle('is-filled', i <= selected);
  if (btn.disabled) setThinkingMenuOpen(false);
}

function renderThinkingPreference() {
  applyThinkingLevelUI(thinkingPreference || currentThinkingLevel, followThinkingMax);
}

function setThinkingMenuOpen(open) {
  const btn = document.getElementById('thinkingLevelBtn'), menu = document.getElementById('thinkingLevelMenu');
  if (!btn || !menu) return;
  if (open && btn.disabled) return;
  menu.style.display = open ? 'flex' : 'none';
  btn.classList.toggle('is-open', !!open); btn.setAttribute('aria-expanded', String(!!open));
  if (open) globalThis.IexaComposerMenu?.open('thinkingLevelMenu', 'thinkingLevelBtn');
}

async function setThinkingLevel(level, opts = {}) {
  // The existing API clamps 'ultra' to each provider's ceiling. Only an
  // explicit infinity click opts this client into following that ceiling.
  followThinkingMax = !!opts.followMax;
  applyThinkingLevelUI(followThinkingMax ? 'ultra' : level, followThinkingMax);
  const next = followThinkingMax ? 'ultra' : currentThinkingLevel;
  thinkingPreference = next;
  try {
    localStorage.setItem('iexa-thinking-level', next);
    localStorage.setItem('iexa-thinking-follow-max', String(followThinkingMax));
  } catch { /* keep current UI usable */ }
  if (!opts.keepOpen) setThinkingMenuOpen(false);
  if (opts.skipSave) return;
  const revision = ++thinkingLevelSaveRevision;
  thinkingSavePending = true;
  const feedback = document.getElementById('thinkingSliderFeedback');
  if (feedback) { feedback.hidden = true; feedback.textContent = ''; }
  // Serialize rapid commits so a slow response cannot undo a later choice.
  thinkingLevelSaveQueue = thinkingLevelSaveQueue.catch(() => {}).then(async () => {
    const response = await fetch(API_BASE + '/api/thinking-level', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ thinkingLevel: next }),
    });
    if (!response.ok) throw new Error(IexaI18n.t('model.saveFailed', { status: response.status }));
  });
  try { await thinkingLevelSaveQueue; }
  catch (error) {
    if (revision === thinkingLevelSaveRevision && feedback) { feedback.textContent = IexaI18n.t('model.levelSaveFailed'); feedback.hidden = false; }
    console.warn('save thinking level failed', error);
  } finally {
    if (revision === thinkingLevelSaveRevision) thinkingSavePending = false;
  }
}

function initThinkingLevelControl() {
  const btn = document.getElementById('thinkingLevelBtn'), menu = document.getElementById('thinkingLevelMenu'), wrap = document.getElementById('thinkingLevelWrap');
  if (!btn || !menu || !wrap) return;
  thinkingPreference = currentThinkingLevel;
  try { followThinkingMax = thinkingPreference === 'ultra' && localStorage.getItem('iexa-thinking-follow-max') === 'true'; } catch {}
  renderThinkingPreference();
  IexaI18n.onLocaleChange?.(() => {
    // The static translation pass restores the placeholder on the model chip.
    paintModelSelector({ profiles: modelSelectorProfiles, activeProfileId });
  });
  btn.addEventListener('click', event => {
    event.preventDefault(); event.stopPropagation();
    const open = menu.style.display === 'none' || !menu.style.display;
    setThinkingMenuOpen(open);
    if (open) document.getElementById('thinkingLevelSlider')?.focus({ preventScroll: true });
  });
  const slider = document.getElementById('thinkingLevelSlider');
  slider?.addEventListener('input', () => {
    const levels = currentThinkingLevels();
    const index = Math.max(0, Math.min(levels.length - 1, Number(slider.value)));
    applyThinkingLevelUI(levels[index]);
  });
  slider?.addEventListener('change', () => {
    const levels = currentThinkingLevels();
    setThinkingLevel(levels[Math.max(0, Math.min(levels.length - 1, Number(slider.value)))], { keepOpen: true });
  });
  // The native value is already at max under ∞, so clicking that same step
  // would otherwise fire no change event and leave the toggle latched.
  slider?.addEventListener('click', () => {
    if (!followThinkingMax) return;
    const levels = currentThinkingLevels();
    setThinkingLevel(levels[Math.max(0, Math.min(levels.length - 1, Number(slider.value)))], { keepOpen: true });
  });
  document.getElementById('thinkingSliderInfinity')?.addEventListener('click', () => {
    const levels = currentThinkingLevels();
    setThinkingLevel(levels[levels.length - 1], { keepOpen: true, followMax: !followThinkingMax });
  });
  document.getElementById('thinkingSliderModel')?.addEventListener('click', event => {
    event.stopPropagation();
    setThinkingMenuOpen(false);
    setModelMenuOpen(true);
    (document.querySelector('#modelSelectorList .is-active') || document.querySelector('#modelSelectorList button'))?.focus({ preventScroll: true });
  });
  document.getElementById('thinkingSliderReset')?.addEventListener('click', () => setThinkingLevel('medium', { keepOpen: true }));
  document.addEventListener('click', event => { if (!wrap.contains(event.target)) setThinkingMenuOpen(false); });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && menu.style.display !== 'none') { setThinkingMenuOpen(false); btn.focus({ preventScroll: true }); }
  });
}

// ---- Model Selector (chat bar, same popover pattern as thinking level) ----

function activeSessionProfile() {
  const session = sessionsCache.find((item) => item.id === visibleSessionId);
  if (session?.modelSelectionRequired) return null;
  const boundId = session?.modelBinding?.profileId;
  return modelSelectorProfiles.find((profile) => profile.id === boundId) || null;
}
function syncFastModeUI() {
  const button = document.getElementById('fastModeBtn');
  if (!button) return;
  const session = sessionsCache.find((item) => item.id === currentSessionId);
  const profile = activeSessionProfile();
  const supported = !!profile?.supportsFastMode;
  const enabled = supported && session?.fastModeEnabled === true;
  button.style.display = supported ? 'inline-flex' : 'none';
  button.classList.toggle('is-enabled', enabled);
  button.setAttribute('aria-pressed', String(enabled));
  button.title = enabled
    ? IexaI18n.t('model.fastOn')
    : IexaI18n.t('model.fastOff');
}
async function toggleFastMode() {
  const session = sessionsCache.find((item) => item.id === currentSessionId);
  const profile = activeSessionProfile();
  if (!session || !profile?.supportsFastMode) return;
  if (isProcessing) { addError(IexaI18n.t('model.fastBusy')); return; }
  const enabled = session.fastModeEnabled !== true;
  const response = await fetch(`${API_BASE}/api/sessions/${encodeURIComponent(currentSessionId)}/fast`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) { addError(data.error || IexaI18n.t('model.fastFailed')); return; }
  const index = sessionsCache.findIndex((item) => item.id === currentSessionId);
  if (index >= 0 && data.session) sessionsCache[index] = { ...sessionsCache[index], ...data.session };
  syncFastModeUI();
}

function setModelMenuOpen(open) {
  const btn = document.getElementById('modelSelector');
  const menu = document.getElementById('modelSelectorMenu');
  if (!btn || !menu) return;
  menu.style.display = open ? 'flex' : 'none';
  btn.classList.toggle('is-open', open);
  btn.setAttribute('aria-expanded', String(open));
  if (open) globalThis.IexaComposerMenu?.open('modelSelectorMenu', 'modelSelector');
}

async function selectModelProfile(id) {
  const sessionId = visibleSessionId;
  const selectedSession = sessionsCache.find((session) => session.id === sessionId);
  const boundId = selectedSession?.modelSelectionRequired ? '' : selectedSession?.modelBinding?.profileId;
  if (!id || id === boundId || !sessionId || !selectedSession) {
    setModelMenuOpen(false);
    return;
  }
  if (isProcessing) {
    addError(IexaI18n.t('model.modelBusy'));
    setModelMenuOpen(false);
    return;
  }
  if (typeof beginSessionMutation === 'function') beginSessionMutation();
  try {
    const response = await fetch(`${API_BASE}/api/sessions/${encodeURIComponent(sessionId)}/model`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileId: id }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      addError(data.error || IexaI18n.t('model.modelFailed'));
      return;
    }
    const index = sessionsCache.findIndex((session) => session.id === sessionId);
    if (index >= 0 && data.session) sessionsCache[index] = { ...sessionsCache[index], ...data.session };
    if (visibleSessionId !== sessionId) return;
    setModelMenuOpen(false);
    await refreshModelSelector();
  } finally { if (typeof endSessionMutation === 'function') endSessionMutation(); }
}

// Match the bound model ID, including gateway names like openai/gpt-4o.
// The same OpenAI-compatible provider can also serve unrelated models.
function isChatGPTModel(model) {
  return /(?:^|[/:])(?:chat[-_ ]?gpt(?=$|[ ._:0-9-])|gpt(?=$|[-_ ]?\d)|o[134]\b)/i.test(String(model || '').trim());
}

function paintModelSelector(data) {
  const btn = document.getElementById('modelSelector');
  const label = document.getElementById('modelSelectorLabel');
  const menu = document.getElementById('modelSelectorMenu');
  const list = document.getElementById('modelSelectorList') || menu;
  const hint = document.getElementById('modelBarHint');
  if (!btn || !label || !list) return;

  modelSelectorProfiles = data.profiles || [];
  const active = activeSessionProfile();
  const chat = document.querySelector('#view-chat .chat-container');
  const isGPT = isChatGPTModel(active?.model);
  const isDeepSeek = /(?:^|[^a-z0-9])deep[-_ ]?seek(?=$|[^a-z0-9]|[rv]?\d)/i.test(active?.model || '');
  chat?.classList.toggle('has-chatgpt-background', isGPT);
  chat?.classList.toggle('has-deepseek-background', !isGPT && isDeepSeek);
  const group = document.getElementById('modelReasoning');
  if (group) group.dataset.bound = String(!!active);
  list.innerHTML = '';
  if (!modelSelectorProfiles.length) {
    label.textContent = IexaI18n.t('model.none');
    btn.disabled = true;
    hint.textContent = IexaI18n.t('model.addInSettings');
    syncFastModeUI();
    renderThinkingPreference();
    return;
  }

  btn.disabled = false;
  activeProfileId = data.activeProfileId || '';
  label.textContent = active ? active.name || (active.provider + '/' + active.model) : IexaI18n.t('model.choose');
  btn.title = active ? IexaI18n.t('model.sessionModel', { provider: active.provider, model: active.model }) : IexaI18n.t('model.choose');
  const routeName = active?.provider === 'anthropic' ? 'Messages' : active?.apiMode === 'responses' ? 'Responses' : 'Chat';
  hint.textContent = active ? IexaI18n.t('model.sessionMeta', { provider: active.provider, model: active.model, route: routeName }) : IexaI18n.t('model.choose');
  syncFastModeUI();
  renderThinkingPreference();
  document.dispatchEvent(new Event('token-calculator-profile-change'));
  document.dispatchEvent(new CustomEvent('iexa:active-profile', { detail: { id: active?.id || '', provider: active?.provider || '' } }));

  modelSelectorProfiles.forEach((p) => {
    const option = document.createElement('button');
    option.type = 'button';
    option.className = 'model-selector-option' + (p.id === active?.id ? ' is-active' : '');
    option.dataset.id = p.id;
    option.setAttribute('role', 'option');
    option.setAttribute('aria-selected', String(p.id === active?.id));
    option.innerHTML = `<span class="model-selector-option-main"><span class="model-selector-option-title">${escapeHtml(p.name || (p.provider + '/' + p.model))}</span><span class="model-selector-option-desc">${escapeHtml(p.provider + ' · ' + p.model)}</span></span><span class="model-selector-option-check" aria-hidden="true"></span>`;
    option.addEventListener('click', () => selectModelProfile(p.id));
    list.appendChild(option);
  });
}

let modelRefreshRevision = 0;
async function refreshModelSelector() {
  const revision = ++modelRefreshRevision;
  if (profilesCache.length) paintModelSelector({ profiles: profilesCache, activeProfileId });
  const data = await fetchProfiles();
  if (revision !== modelRefreshRevision) return;
  paintModelSelector(data);
}

function initModelSelectorControl() {
  const btn = document.getElementById('modelSelector');
  const wrap = document.getElementById('modelSelectorWrap');
  if (!btn || !wrap) return;
  btn.addEventListener('click', () => setModelMenuOpen(btn.getAttribute('aria-expanded') !== 'true'));
  // The refresh action lives inside the dropdown so the bar keeps one control
  // per concern. The footer sits outside the scrolling list, so a rebuild of
  // the options cannot detach the button the user just pressed.
  const refresh = document.getElementById('modelSelectorRefresh');
  refresh?.addEventListener('click', async () => {
    if (refresh.dataset.busy === 'true') return;
    refresh.dataset.busy = 'true';
    try {
      await refreshModelSelector();
    } finally {
      refresh.dataset.busy = 'false';
      if (refresh.isConnected) refresh.focus({ preventScroll: true });
    }
  });
  document.addEventListener('click', (e) => {
    if (!wrap.contains(e.target)) setModelMenuOpen(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && btn.getAttribute('aria-expanded') === 'true') {
      setModelMenuOpen(false);
      btn.focus({ preventScroll: true });
    }
  });
}

// A popover paints a rounded card, so the pixels inside its bounding box but
// outside the rounded corner are not part of its hit area and would reach the
// transcript behind the panel. Swallow pointer input for that sliver so a click
// on the panel's box can never act on what is underneath it.
function installPopoverHitGuard() {
  const POPOVERS = '.model-selector-menu, .thinking-level-menu, .context-compaction-menu, .permission-mode-menu, .files-context-menu, .text-context-menu, .slash-menu, .checkpoint-popover';
  const openPopoverAt = (x, y) => {
    for (const popover of document.querySelectorAll(POPOVERS)) {
      // A closing panel can still be painted during its display transition.
      if (popover.hidden || popover.style.display === 'none' || !popover.getClientRects().length) continue;
      if (getComputedStyle(popover).visibility === 'hidden') continue;
      const box = popover.getBoundingClientRect();
      if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) return popover;
    }
    return null;
  };
  const guard = (event) => {
    const popover = openPopoverAt(event.clientX, event.clientY);
    if (!popover || popover.contains(event.target)) return;
    // Swallow the event for the sliver. preventDefault also stops the derived
    // compatibility click, and stopImmediatePropagation keeps any other
    // document-level capture listener (menu closers, palette handlers) from
    // seeing a press that visually belongs to the panel.
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu']) {
    document.addEventListener(type, guard, true);
  }
}

// ---- Context compaction ceiling (auto / presets / custom) and trigger point ----
let currentContextCompactionLimit = null;
let currentContextCompactionThreshold = null;
const MIN_CONTEXT_COMPACTION_LIMIT = 128000;
const MAX_CONTEXT_COMPACTION_LIMIT = 10000000;
const DEFAULT_CONTEXT_COMPACTION_THRESHOLD = 80;
const DEFAULT_CONTEXT_COMPACTION_LIMIT = 1000000;

const CONTEXT_COMPACTION_OPTIONS = [
  { limit: null, label: IexaI18n.t('model.auto'), desc: IexaI18n.t('model.autoHint') },
  { limit: 128000, label: '128K', desc: IexaI18n.t('model.preset128') },
  { limit: 256000, label: '256K', desc: IexaI18n.t('model.preset256') },
  { limit: 384000, label: '384K', desc: IexaI18n.t('model.preset384') },
  { limit: 768000, label: '768K', desc: IexaI18n.t('model.preset768') },
  { limit: 1000000, label: '1M', desc: IexaI18n.t('model.preset1m') },
];

/** Any integer at or above 128K; the presets are shortcuts, not a whitelist. */
function normalizeContextCompactionLimit(value) {
  if (value === undefined || value === null || value === '' || value === 'auto' || value === '0') return null;
  const numeric = Number(value);
  if (!Number.isSafeInteger(numeric)) return null;
  if (numeric < MIN_CONTEXT_COMPACTION_LIMIT || numeric > MAX_CONTEXT_COMPACTION_LIMIT) return null;
  return numeric;
}

function normalizeContextCompactionThreshold(value) {
  if (value === undefined || value === null || value === '') return null;
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return null;
  const percent = numeric > 1 ? numeric : numeric * 100;
  if (percent < 50 || percent > 100) return null;
  return Math.round(percent);
}

function formatContextCompactionLabel(limit) {
  const normalized = normalizeContextCompactionLimit(limit);
  if (normalized === null) return IexaI18n.t('model.auto');
  const preset = CONTEXT_COMPACTION_OPTIONS.find((item) => item.limit === normalized);
  if (preset) return preset.label;
  // Custom windows read best as the same K/M shorthand the presets use.
  if (normalized >= 1000000) {
    const millions = normalized / 1000000;
    return (Number.isInteger(millions) ? String(millions) : millions.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')) + 'M';
  }
  const thousands = normalized / 1000;
  return (Number.isInteger(thousands) ? String(thousands) : thousands.toFixed(1)) + 'K';
}

function formatContextCompactionThreshold(percent) {
  return percent === null ? IexaI18n.t('model.default80') : `${percent}%`;
}

function applyContextCompactionThresholdUI(percent) {
  currentContextCompactionThreshold = percent;
  const input = document.getElementById('contextCompactionThresholdInput');
  const hint = document.getElementById('contextCompactionThresholdHint');
  const value = document.getElementById('ccThresholdValue');
  if (input) {
    if (document.activeElement !== input) input.value = percent === null ? '' : String(percent);
    input.removeAttribute('aria-invalid');
  }
  if (value) value.textContent = formatContextCompactionThreshold(percent);
  if (hint) {
    hint.textContent = percent === null ? IexaI18n.t('model.thresholdHint') : IexaI18n.t('model.thresholdActive', { percent });
    hint.dataset.tone = 'ok';
  }
  document.querySelectorAll('.cc-chip[data-threshold]').forEach((el) => {
    el.setAttribute('aria-selected', String(Number(el.dataset.threshold) === percent));
  });
}

function applyContextCompactionUI(limit) {
  currentContextCompactionLimit = normalizeContextCompactionLimit(limit);
  const btn = document.getElementById('contextCompactionBtn');
  const label = document.getElementById('contextCompactionLabel');
  const limitHint = document.getElementById('contextCompactionCustomHint');
  const limitValue = document.getElementById('ccLimitValue');
  const customInput = document.getElementById('contextCompactionCustomInput');
  const title = currentContextCompactionLimit
    ? IexaI18n.t('model.compactionPreset', { label: formatContextCompactionLabel(currentContextCompactionLimit), limit: formatTokenCount(currentContextCompactionLimit) })
    : IexaI18n.t('model.compactionAuto');
  if (btn) {
    btn.dataset.limit = currentContextCompactionLimit === null ? 'auto' : String(currentContextCompactionLimit);
    btn.title = title;
  }
  if (label) label.textContent = formatContextCompactionLabel(currentContextCompactionLimit);
  const isPreset = CONTEXT_COMPACTION_OPTIONS.some((item) => item.limit === currentContextCompactionLimit);
  if (customInput) {
    if (document.activeElement !== customInput && !isPreset && currentContextCompactionLimit !== null) {
      customInput.value = String(currentContextCompactionLimit);
    }
    customInput.removeAttribute('aria-invalid');
  }
  if (limitValue) {
    limitValue.textContent = currentContextCompactionLimit === null
      ? IexaI18n.t('model.byModelLimit')
      : `${formatContextCompactionLabel(currentContextCompactionLimit)} · ${formatTokenCount(currentContextCompactionLimit)}`;
  }
  if (limitHint) {
    limitHint.textContent = !isPreset && currentContextCompactionLimit !== null
      ? IexaI18n.t('model.customCapacity', { limit: formatTokenCount(currentContextCompactionLimit) })
      : IexaI18n.t('model.minCustom');
    limitHint.dataset.tone = 'ok';
  }
  const menu = document.getElementById('contextCompactionMenu');
  if (menu) {
    menu.querySelectorAll('.cc-chip[data-limit]').forEach((el) => {
      const custom = el.dataset.limit === 'custom';
      const selected = custom
        ? !isPreset && currentContextCompactionLimit !== null
        : (el.dataset.limit === 'auto' ? null : Number(el.dataset.limit)) === currentContextCompactionLimit;
      el.setAttribute('aria-selected', String(selected));
    });
  }
}

function setContextCompactionMenuOpen(open) {
  const btn = document.getElementById('contextCompactionBtn');
  const menu = document.getElementById('contextCompactionMenu');
  const wrap = document.getElementById('contextCompactionWrap');
  if (btn) {
    btn.classList.toggle('is-open', open);
    btn.setAttribute('aria-expanded', String(open));
  }
  // The sibling permission control shares z-index 50 and comes later in the DOM,
  // so it would paint over the open panel. Raise this wrapper only while open.
  if (wrap) wrap.classList.toggle('is-open', open);
  if (menu) menu.style.display = open ? 'block' : 'none';
  if (open) globalThis.IexaComposerMenu?.open('contextCompactionMenu', 'contextCompactionBtn');
  // Each open starts from the presets: the custom field is a disclosure, and
  // leaving it expanded with no chip marker reads as a broken panel.
  if (!open) {
    const custom = document.getElementById('contextCompactionCustom');
    if (custom) custom.hidden = true;
    const chip = document.querySelector('.cc-chip[data-limit="custom"]');
    if (chip) {
      chip.classList.remove('is-open');
      chip.setAttribute('aria-expanded', 'false');
    }
  }
}

/**
 * Persist one setting. The server rejects out-of-range values with a message, so
 * this surfaces the failure instead of pretending the change stuck.
 */
async function putContextCompaction(payload) {
  const response = await fetch(API_BASE + '/api/context-compaction', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || IexaI18n.t('model.contextSaveFailed'));
  return data;
}

async function setContextCompaction(limit) {
  const next = normalizeContextCompactionLimit(limit);
  try {
    await putContextCompaction({ contextCompactionLimit: next });
    applyContextCompactionUI(next);
    setContextCompactionMenuOpen(false);
    flashSaved(document.getElementById('contextCompactionCustomConfirm'));
  } catch (e) {
    const hint = document.getElementById('contextCompactionCustomHint');
    if (hint) { hint.textContent = e.message || String(e); hint.dataset.tone = 'error'; }
    console.warn('save context compaction failed', e);
  }
}

async function setContextCompactionThreshold(percent) {
  const next = percent === null ? null : normalizeContextCompactionThreshold(percent);
  const hint = document.getElementById('contextCompactionThresholdHint');
  if (percent !== null && next === null) {
    if (hint) { hint.textContent = IexaI18n.t('model.percentRange'); hint.dataset.tone = 'error'; }
    return;
  }
  try {
    await putContextCompaction({ contextCompactionThreshold: next === null ? null : next / 100 });
    applyContextCompactionThresholdUI(next);
    applyLocalCompactionThreshold(next);
    flashSaved(document.getElementById('contextCompactionThresholdConfirm'));
  } catch (e) {
    if (hint) { hint.textContent = e.message || String(e); hint.dataset.tone = 'error'; }
    console.warn('save compaction threshold failed', e);
  }
}

/**
 * The ring prints the server's `compactThreshold`. Mirror the new ratio at once
 * so the tooltip and the mist react to the save instead of waiting for the next
 * context event.
 */
function applyLocalCompactionThreshold(percent) {
  const status = typeof latestContextStatus !== 'undefined' ? latestContextStatus : null;
  if (!status) return;
  const windowTokens = Number(status.contextWindow);
  if (!Number.isFinite(windowTokens) || windowTokens <= 0) return;
  const ratio = percent === null ? DEFAULT_CONTEXT_COMPACTION_THRESHOLD / 100 : percent / 100;
  status.compactThreshold = Math.round(windowTokens * ratio);
  handleContextStatus(status);
}

/** Brief confirmation on the button that was pressed; nothing else to show. */
function flashSaved(button) {
  if (!button) return;
  if (!button.dataset.label) button.dataset.label = button.textContent;
  button.textContent = IexaI18n.t('model.saved');
  button.dataset.saved = 'true';
  clearTimeout(button._savedTimer);
  button._savedTimer = setTimeout(() => {
    button.textContent = button.dataset.label || IexaI18n.t('model.apply');
    delete button.dataset.saved;
  }, 1200);
}

/** Hydrate both settings from the server (authoritative over any cached value). */
async function loadContextCompactionSettings() {
  try {
    const response = await fetch(API_BASE + '/api/context-compaction');
    if (!response.ok) return;
    const data = await response.json();
    applyContextCompactionUI(normalizeContextCompactionLimit(data.contextCompactionLimit));
    applyContextCompactionThresholdUI(normalizeContextCompactionThreshold(data.contextCompactionThreshold));
  } catch (error) {
    console.warn('load context compaction failed', error);
  }
}

function initContextCompactionControl() {
  const btn = document.getElementById('contextCompactionBtn');
  const menu = document.getElementById('contextCompactionMenu');
  const wrap = document.getElementById('contextCompactionWrap');
  if (!btn || !menu || !wrap) return;

  applyContextCompactionUI(currentContextCompactionLimit);
  applyContextCompactionThresholdUI(currentContextCompactionThreshold);
  void loadContextCompactionSettings();

  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const open = menu.style.display === 'none' || !menu.style.display;
    setContextCompactionMenuOpen(open);
  });

  menu.querySelectorAll('.cc-chip[data-limit]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      // The custom chip is a disclosure, not a value: it reveals the input and
      // leaves the current ceiling untouched until the user applies a number.
      if (el.dataset.limit === 'custom') {
        const custom = document.getElementById('contextCompactionCustom');
        if (custom) {
          // Second click collapses the disclosure instead of leaving an orphan
          // field under a chip that looks pressed.
          const opening = custom.hidden;
          custom.hidden = !opening;
          menu.querySelectorAll('.cc-chip[data-limit="custom"]').forEach((chip) => {
            chip.classList.toggle('is-open', opening);
            chip.setAttribute('aria-expanded', String(opening));
          });
          if (opening) {
            const input = document.getElementById('contextCompactionCustomInput');
            input?.focus();
            input?.select();
          }
        }
        return;
      }
      void setContextCompaction(el.dataset.limit);
    });
  });

  const customInput = document.getElementById('contextCompactionCustomInput');
  const customConfirm = document.getElementById('contextCompactionCustomConfirm');
  const commitCustom = () => {
    const raw = Number(customInput?.value);
    const hint = document.getElementById('contextCompactionCustomHint');
    if (!Number.isSafeInteger(raw) || raw < MIN_CONTEXT_COMPACTION_LIMIT || raw > MAX_CONTEXT_COMPACTION_LIMIT) {
      if (hint) { hint.textContent = IexaI18n.t('model.limitRange'); hint.dataset.tone = 'error'; }
      customInput?.focus();
      return;
    }
    void setContextCompaction(raw);
  };
  customConfirm?.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); commitCustom(); });
  customInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); commitCustom(); }
  });

  menu.querySelectorAll('.cc-chip[data-threshold]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      void setContextCompactionThreshold(Number(el.dataset.threshold));
    });
  });

  menu.querySelectorAll('.cc-step').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const input = document.getElementById(el.dataset.step || '');
      if (!input) return;
      const delta = Number(el.dataset.delta) || 1;
      const direction = Number(el.dataset.dir) || 1;
      const min = Number(input.min);
      const max = Number(input.max);
      const typed = Number(input.value);
      // An empty field steps from the placeholder, so the first click lands on a
      // sensible number instead of jumping to the minimum.
      const base = input.value !== '' && Number.isFinite(typed)
        ? typed
        : (Number(input.placeholder) || (Number.isFinite(min) ? min : 0));
      const next = Math.min(Number.isFinite(max) ? max : Number.MAX_SAFE_INTEGER,
        Math.max(Number.isFinite(min) ? min : 0, base + delta * direction));
      input.value = String(next);
      input.removeAttribute('aria-invalid');
      input.focus({ preventScroll: true });
    });
  });

  const thresholdInput = document.getElementById('contextCompactionThresholdInput');
  const thresholdConfirm = document.getElementById('contextCompactionThresholdConfirm');
  const commitThreshold = () => {
    const raw = Number(thresholdInput?.value);
    const hint = document.getElementById('contextCompactionThresholdHint');
    if (!Number.isFinite(raw) || raw < 50 || raw > 100) {
      if (hint) { hint.textContent = IexaI18n.t('model.percentRange'); hint.dataset.tone = 'error'; }
      thresholdInput?.focus();
      return;
    }
    void setContextCompactionThreshold(raw);
  };
  thresholdConfirm?.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); commitThreshold(); });
  thresholdInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); commitThreshold(); }
  });

  document.addEventListener('click', (e) => {
    if (!wrap.contains(e.target)) setContextCompactionMenuOpen(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') setContextCompactionMenuOpen(false);
  });
}

// ---- Profile List (settings) ----
async function loadVisionProfileSetting() {
  const select = document.getElementById('visionProfileSelect');
  if (!select) return;
  try {
    const response = await fetch(`${API_BASE}/api/vision-profile`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || IexaI18n.t('model.visionLoadFailed'));
    select.innerHTML = IexaI18n.t('model.visionNone') + (data.profiles || []).map((profile) => `<option value="${escapeHtml(profile.id)}">${escapeHtml(profile.name)} · ${escapeHtml(profile.model)}</option>`).join('');
    select.value = data.visionProfileId || '';
  } catch (error) { console.error('Failed to load vision profile:', error); }
}

async function saveVisionProfileSetting() {
  const select = document.getElementById('visionProfileSelect');
  if (!select) return;
  try {
    const response = await fetch(`${API_BASE}/api/vision-profile`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ visionProfileId: select.value }) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || IexaI18n.t('model.visionSaveFailed'));
  } catch (error) { addError(IexaI18n.t('model.visionSaveFailedDetail') + (error.message || error)); }
}

async function loadSettings() {
  await Promise.all([renderProfileList(), loadVisionProfileSetting()]);
}

async function renderProfileList() {
  const list = document.getElementById('profileList');
  const data = await fetchProfiles();

  if (data.profiles.length === 0) {
    list.innerHTML = IexaI18n.t('model.empty');
    return;
  }

  list.innerHTML = data.profiles.map(p => `
    <div class="profile-card">
      <span class="profile-avatar" aria-hidden="true">${IexaProviderLogos.markup(p.provider, p)}</span>
      <div class="profile-card-info">
        <div class="profile-card-title">
          <span class="profile-card-name">${escapeHtml(p.name)}</span>
        </div>
        <div class="profile-card-detail"><span class="profile-model">${escapeHtml(p.model)}</span></div>
        ${p.baseURL ? `<div class="profile-card-url">${escapeHtml(p.baseURL)}</div>` : ''}
      </div>
      <span class="profile-provider-chip">${escapeHtml(p.provider)}</span>
      <div class="profile-card-actions" data-ui-action="stop">
        <button data-ui-action="editProfile" data-ui-arg="${escapeHtml(p.id)}" title="${IexaI18n.t('model.edit')}" aria-label="${IexaI18n.t('model.edit')}">${uiIcon('edit')}</button>
        <button class="danger" data-ui-action="deleteProfile" data-ui-arg="${escapeHtml(p.id)}" title="${IexaI18n.t('model.delete')}" aria-label="${IexaI18n.t('model.delete')}">${uiIcon('trash')}</button>
      </div>
    </div>
  `).join('');
}

async function deleteProfile(id) {
  if (!(await window.IexaDialogs.confirm(IexaI18n.t('model.deleteConfirm')))) return;
  await fetch(`${API_BASE}/api/profiles/${id}`, { method: 'DELETE' });
  renderProfileList();
  loadVisionProfileSetting();
  refreshModelSelector();
}

// ---- Profile Editor ----
let modelDiscoveryRequest = null;
let savingModelProfile = false;

function checkedProfileModels() {
  return Array.from(document.querySelectorAll('#profileModelOptions input:checked'), input => ({
    id: input.value,
    contextWindow: Number(input.dataset.contextWindow) || undefined,
    maxOutputTokens: Number(input.dataset.maxOutputTokens) || undefined,
  }));
}

function syncProfileModelChoices() {
  const picker = document.getElementById('profileEditorModelSelect');
  const model = document.getElementById('profileEditorModel');
  const choices = checkedProfileModels();
  const count = choices.length;
  const batch = count > 1;
  // A manual ID is a fallback, never an extra model in the batch.
  if (count) {
    if (!Object.hasOwn(picker.dataset, 'manualId')) picker.dataset.manualId = model.value;
    model.value = choices.map(choice => choice.id).join(', ');
  } else if (Object.hasOwn(picker.dataset, 'manualId')) {
    model.value = picker.dataset.manualId;
    delete picker.dataset.manualId;
  }
  model.readOnly = batch;
  document.getElementById('profileEditorName').disabled = batch;
  document.getElementById('profileModelCount').textContent = IexaI18n.t('model.picked', { count });
  document.getElementById('profileModelClear').disabled = !count;
  document.getElementById('profileEditorSave').textContent = batch
    ? IexaI18n.t('model.addPicked', { count }) : IexaI18n.t('ui.120');
  if (!picker.hidden) {
    document.getElementById('fetchModelsHint').textContent = batch ? IexaI18n.t('model.batchHint')
      : IexaI18n.t('model.found', { count: document.getElementById('profileModelOptions').childElementCount });
  }
}

function resetProfileModelChoices() {
  modelDiscoveryRequest?.abort();
  modelDiscoveryRequest = null;
  const picker = document.getElementById('profileEditorModelSelect');
  picker.hidden = true;
  picker.open = false;
  document.getElementById('profileModelOptions').replaceChildren();
  document.getElementById('profileModelNoMatches').hidden = true;
  document.getElementById('profileModelFilter').value = '';
  document.getElementById('fetchModelsBtn').disabled = false;
  document.getElementById('fetchModelsHint').textContent = '';
  syncProfileModelChoices();
}

function showProfileEditor(profile) {
  resetProfileModelChoices();
  const overlay = document.getElementById('profileEditorOverlay');
  const shell = document.querySelector('.workbench-shell');
  if (shell && overlay.parentElement !== shell) shell.appendChild(overlay);
  document.getElementById('profileEditorTitle').textContent = profile ? IexaI18n.t('model.editTitle') : IexaI18n.t('model.addTitle');
  document.getElementById('profileEditorId').value = profile ? profile.id : '';
  document.getElementById('profileEditorName').value = profile ? profile.name : '';
  document.getElementById('profileEditorProvider').value = profile ? profile.provider : 'anthropic';
  document.getElementById('profileEditorModel').value = profile ? profile.model : '';
  document.getElementById('profileEditorVisionCapability').value = ['native', 'text'].includes(profile?.visionCapability) ? profile.visionCapability : 'auto';
  const rates = profile?.tokenPrice || {};
  document.getElementById('profileEditorPriceInput').value = rates.input ?? '';
  document.getElementById('profileEditorPriceOutput').value = rates.output ?? '';
  document.getElementById('profileEditorPriceCacheRead').value = rates.cacheRead ?? '';
  document.getElementById('profileEditorPriceCacheCreation').value = rates.cacheCreation ?? '';
  document.getElementById('profileEditorApiKey').value = '';
  document.getElementById('profileEditorApiKey').placeholder = profile ? IexaI18n.t('model.keyPlaceholder') : 'sk-...';
  document.getElementById('profileEditorBaseURL').value = profile ? (profile.baseURL || '') : '';
  document.getElementById('profileEditorUserAgent').value = profile?.userAgent || '';
  document.getElementById('profileEditorFastMode').checked = !!(profile && profile.fastModeSupported);
  document.getElementById('profileEditorApiMode').value = profile?.apiMode === 'responses' ? 'responses' : 'chat_completions';
  overlay.style.display = 'flex';
  overlay.querySelector('.profile-editor-body').scrollTop = 0;
  updateEditorPlaceholders();
}

function hideProfileEditor() {
  if (savingModelProfile) return;
  resetProfileModelChoices();
  document.getElementById('profileEditorOverlay').style.display = 'none';
}

function editProfile(id) {
  const p = profilesCache.find(p => p.id === id);
  if (p) showProfileEditor(p);
}

function updateEditorPlaceholders() {
  const prov = document.getElementById('profileEditorProvider').value;
  const m = document.getElementById('profileEditorModel');
  const b = document.getElementById('profileEditorBaseURL');
  if (!m.value) m.placeholder = MODEL_PLACEHOLDERS[prov] || '';
  b.placeholder = BASE_URL_HINTS[prov] || '';
  const apiMode = document.getElementById('profileEditorApiMode');
  const isAnthropic = prov === 'anthropic';
  for (const option of apiMode.options) {
    const isNative = option.value === 'anthropic_messages';
    option.hidden = isAnthropic !== isNative;
    option.disabled = isAnthropic !== isNative;
  }
  if (isAnthropic) apiMode.value = 'anthropic_messages';
  else if (apiMode.value === 'anthropic_messages') apiMode.value = 'chat_completions';
  document.getElementById('profileEditorApiModeHint').textContent = isAnthropic
    ? IexaI18n.t('model.apiModeAnthropic')
    : IexaI18n.t('model.apiModeResponses');
}

function formatContextTokensForDisplay(tokens) {
  if (!tokens || tokens < 1000) return String(tokens);
  return (tokens / 1000).toFixed(tokens >= 100000 ? 0 : 1).replace(/\.0$/, '') + 'K';
}

async function fetchModels() {
  let baseURL = document.getElementById('profileEditorBaseURL').value.trim();
  const apiKey = document.getElementById('profileEditorApiKey').value.trim();
  const profileId = document.getElementById('profileEditorId').value;
  const btn = document.getElementById('fetchModelsBtn');
  const hint = document.getElementById('fetchModelsHint');
  const select = document.getElementById('profileEditorModelSelect');

  if (!baseURL) {
    const prov = document.getElementById('profileEditorProvider').value;
    baseURL = BASE_URL_HINTS[prov] || '';
  }
  if (!baseURL) {
    hint.textContent = IexaI18n.t('model.needBaseUrl');
    return;
  }
  if (!apiKey && !profileId) {
    hint.textContent = IexaI18n.t('model.needApiKey');
    return;
  }

  if (savingModelProfile || modelDiscoveryRequest) return;
  const request = new AbortController();
  modelDiscoveryRequest = request;
  hint.textContent = IexaI18n.t('model.fetching');
  btn.disabled = true;
  try {
    const resp = await fetch(`${API_BASE}/api/profiles/fetch-models`, {
      signal: request.signal,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseURL, apiKey, profileId, provider: document.getElementById('profileEditorProvider').value, userAgent: document.getElementById('profileEditorUserAgent').value }),
    });
    const data = await resp.json();
    if (request.signal.aborted) return;
    if (!resp.ok) throw new Error(data.error || IexaI18n.t('model.fetchFailed'));
    const previous = new Set(checkedProfileModels().map(item => item.id));
    const seen = new Set();
    const rows = document.createDocumentFragment();
    for (const item of data.models || []) {
      const id = (typeof item === 'string' ? item : item?.id)?.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const row = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.value = id;
      input.checked = previous.has(id);
      if (item.contextWindow > 0) input.dataset.contextWindow = String(item.contextWindow);
      if (item.maxOutputTokens > 0) input.dataset.maxOutputTokens = String(item.maxOutputTokens);
      const context = input.dataset.contextWindow;
      row.append(input, context ? `${id} (${formatContextTokensForDisplay(Number(context))})` : id);
      rows.appendChild(row);
    }
    if (!seen.size) throw new Error(IexaI18n.t('model.noMatches'));
    const options = document.getElementById('profileModelOptions');
    options.replaceChildren(rows);
    document.getElementById('profileModelFilter').value = '';
    document.getElementById('profileModelNoMatches').hidden = true;
    select.hidden = false;
    select.open = true;
    options.scrollTop = 0;
    syncProfileModelChoices();
    select.scrollIntoView({ block: 'nearest' });
  } catch (err) {
    if (!request.signal.aborted) hint.textContent = IexaI18n.t('model.fetchFailedDetail') + err.message + ' ' + IexaI18n.t('model.manualId');
  } finally {
    if (modelDiscoveryRequest === request) {
      modelDiscoveryRequest = null;
      btn.disabled = false;
    }
  }
}

async function saveProfile() {
  if (savingModelProfile) return;
  const id = document.getElementById('profileEditorId').value;
  const models = checkedProfileModels();
  const batch = models.length > 1;
  const model = models[0]?.id || document.getElementById('profileEditorModel').value.trim();
  if (!model) return window.IexaDialogs.alert(IexaI18n.t('model.needModelId'));
  const profile = {
    provider: document.getElementById('profileEditorProvider').value,
    visionCapability: document.getElementById('profileEditorVisionCapability').value,
    tokenPrice: (() => {
      const input = document.getElementById('profileEditorPriceInput').value.trim();
      const output = document.getElementById('profileEditorPriceOutput').value.trim();
      if (!input && !output) return null;
      return {
        input,
        output,
        cacheRead: document.getElementById('profileEditorPriceCacheRead').value.trim(),
        cacheCreation: document.getElementById('profileEditorPriceCacheCreation').value.trim(),
      };
    })(),
    apiKey: document.getElementById('profileEditorApiKey').value.trim(),
    baseURL: document.getElementById('profileEditorBaseURL').value.trim(),
    userAgent: document.getElementById('profileEditorUserAgent').value,
    fastModeSupported: !!document.getElementById('profileEditorFastMode').checked,
    apiMode: document.getElementById('profileEditorProvider').value === 'anthropic' ? 'anthropic_messages'
      : document.getElementById('profileEditorApiMode').value === 'responses' ? 'responses' : 'chat_completions',
  };

  const payload = batch ? { profile, models, sourceProfileId: id || undefined } : {
    ...profile, id: id || undefined, model,
    name: document.getElementById('profileEditorName').value.trim() || model,
    contextWindow: models[0]?.contextWindow,
    maxOutputTokens: models[0]?.maxOutputTokens,
  };
  // Keep the overlay intercepting clicks while its form is locked.
  const editor = document.querySelector('#profileEditorOverlay .profile-editor');
  const save = document.getElementById('profileEditorSave');
  savingModelProfile = true;
  save.disabled = true;
  editor.inert = true;
  let result;
  try {
    const response = await fetch(`${API_BASE}/api/profiles${batch ? '/batch' : ''}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    result = await response.json().catch(() => ({}));
    if (!response.ok || !result.ok) throw new Error(result.error || IexaI18n.t('model.saveProfileFailed'));
  } catch (error) {
    await window.IexaDialogs.alert(error.message || IexaI18n.t('model.saveProfileFailed'));
    return;
  } finally {
    editor.inert = false;
    save.disabled = false;
    savingModelProfile = false;
  }
  hideProfileEditor();
  renderProfileList();
  loadVisionProfileSetting();
  refreshModelSelector();
  if (batch && result.skipped) await window.IexaDialogs.alert(IexaI18n.t('model.batchResult', result));
}

// Every listener this module owns is installed from here, never at load time.
// The script is evaluated before app.js, so a top-level call could reach a
// binding that app.js has not initialised yet (temporal dead zone).
function initModelProfilesModule() {
  initModelSelectorControl();
  installPopoverHitGuard();
  const fastModeBtn = document.getElementById('fastModeBtn');
  if (fastModeBtn) fastModeBtn.addEventListener('click', () => toggleFastMode().catch((error) => addError(error?.message || String(error))));
  initThinkingLevelControl();
  initContextCompactionControl();
  const options = document.getElementById('profileModelOptions');
  if (options) {
    options.addEventListener('change', syncProfileModelChoices);
    const clear = () => {
      for (const box of options.querySelectorAll('input:checked')) box.checked = false;
      syncProfileModelChoices();
    };
    document.getElementById('profileModelClear').addEventListener('click', clear);
    document.getElementById('profileEditorModel').addEventListener('input', () => {
      const picker = document.getElementById('profileEditorModelSelect');
      if (!Object.hasOwn(picker.dataset, 'manualId')) return;
      delete picker.dataset.manualId;
      clear();
    });
    document.getElementById('profileModelFilter').addEventListener('input', event => {
      const query = event.target.value.trim().toLowerCase();
      let matches = 0;
      for (const row of options.children) {
        row.hidden = !row.firstElementChild.value.toLowerCase().includes(query);
        if (!row.hidden) matches++;
      }
      options.scrollTop = 0;
      document.getElementById('profileModelNoMatches').hidden = matches > 0;
    });
    for (const id of ['profileEditorBaseURL', 'profileEditorApiKey', 'profileEditorUserAgent']) {
      document.getElementById(id).addEventListener('input', () => {
        if (modelDiscoveryRequest || options.childElementCount) resetProfileModelChoices();
      });
    }
    document.getElementById('profileEditorProvider').addEventListener('change', resetProfileModelChoices);
    IexaI18n.onLocaleChange?.(syncProfileModelChoices);
  }
  document.getElementById('profileEditorProvider')?.addEventListener('change', updateEditorPlaceholders);
  // A pasted endpoint is unambiguous; a bare host still needs a user choice.
  document.getElementById('profileEditorBaseURL')?.addEventListener('change', event => {
    const path = event.target.value.trim().split(/[?#]/, 1)[0].replace(/\/+$/, '');
    const provider = document.getElementById('profileEditorProvider');
    if (!/\/(responses|chat\/completions)$/i.test(path)) return;
    if (provider.value === 'anthropic' || provider.value === 'gemini') {
      provider.value = 'custom';
      updateEditorPlaceholders();
    }
    document.getElementById('profileEditorApiMode').value = /\/responses$/i.test(path) ? 'responses' : 'chat_completions';
  });
}
