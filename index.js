/**
 * 重Roll破局器 (Swipe Innovator) - 全端适配悬浮球 + 弹出面板版
 *
 * 1. 平时收起为一个 40px 可拖拽悬浮球（默认自动贴合 #sheld 聊天主框右侧边缘，完美适配电脑宽屏与手机端；z-index 9990 不被侧边栏遮挡，内置内联 SVG 图标不依赖外部字体）；
 * 2. 点击悬浮球展开破局面板，勾选不满原因（剧情/文风/人设/节奏/复读/篇幅）或输入自定义吐槽；
 * 3. 发起重 Roll 时自动摘录前几次被否决的候选摘要 + 所选原因指导语，仅当次生成瞬时注入，结束后自动销毁。
 */

const EXT_ID = 'swipe-innovator';
const SETTINGS_KEY = 'swipe_innovator';
const PROMPT_ID = 'swipe_innovator_ephemeral_hint';

/** 内置纯矢量星芒魔棒 SVG，不依赖 FontAwesome 字体或主题图标覆盖 */
const FAB_ICON_SVG = `<svg class="swi-fab-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 4-1 2-2 1 2 1 1 2 1-2 2-1-2-1Z"/><path d="m6 9-.5 1.5L4 11l1.5.5L6 13l.5-1.5L8 11l-1.5-.5Z"/><path d="m3 21 9-9"/><path d="m12.2 6.2 5.6 5.6"/></svg>`;

/** 预设的不满维度标签与对应的破局指导语 */
const REASON_PRESETS = [
  {
    id: 'plot',
    label: '剧情套路',
    directive: '【剧情走向】：前几次的事件发展、行动选择或转折太容易预测/落入俗套。请果断抛弃上述旧版本的行动路线，换一个意料之外但合乎情理的新切入点、新动作或新话题来推进局面。',
  },
  {
    id: 'style',
    label: '文风油腻/干瘪',
    directive: '【文风笔触】：用户对前几次的修辞腔调不满意（例如过于煽情油腻、网文套话连篇、形容词堆砌，或过于干巴巴像流水账）。请彻底洗掉之前的行文腔调，改用自然、克制、有具体生活质感与呼吸感的笔触重写。',
  },
  {
    id: 'ooc',
    label: '人设OOC',
    directive: '【角色还原】：前几次回复偏离了角色的核心性格、说话口吻或与用户的真实边界感（太顺从讨好、太端着、或反应太模板化）。请重新贴合角色底色，写出只有她/他才会做出的独特微反应与台词。',
  },
  {
    id: 'pacing',
    label: '节奏拖沓/抢戏',
    directive: '【叙事节奏】：调整推进速度——如果前几次一直在原地打转水字数，请直接往前迈一步给出实质互动；如果前几次推进太快甚至替用户做决定/抢话，请立刻收住边界，把回应空间留给用户。',
  },
  {
    id: 'repetitive',
    label: '句式复读',
    directive: '【破除复读】：严禁再次使用前几次候选回复里相同的开头动作、相同的比喻意象、口头禅或段落结构，首句和收尾必须完全换一种写法。',
  },
  {
    id: 'length',
    label: '篇幅不对',
    directive: '【篇幅调整】：明显改变回复体量——若前几次长篇大论让人疲惫，请精简凝练、短促有力；若前几次过于敷衍简短，请展开细腻的场景交互与细节描写。',
  },
];

const defaultSettings = {
  enabled: true,
  showBarMode: 'always',     // 'always': 最后一楼为AI消息时显示悬浮球 | 'after_first_swipe': 重Roll过1次后再显示悬浮球 | 'hidden': 隐藏悬浮球（仅后台自动破局）
  autoTriggerCount: 2,
  maxSwipesToInclude: 3,
  snippetMaxChars: 240,
  injectDepth: 0,
  injectRole: 0,             // 0 = system, 1 = user
  autoClearTagsAfterRoll: false,
  showToastOnInject: true,
  fabCustomized: false,      // 用户是否手动拖放过位置（未手动拖放前默认自动吸附在 #sheld 聊天框右内侧，兼容电脑宽屏）
  fabBottom: 126,
  fabSide: 'right',          // 'left' | 'right'
  fabOffset: 14,
};

const runtime = {
  targetMesId: -1,
  selectedReasons: new Set(),
  customNote: '',
  panelOpen: false,
  armedForCurrentGen: false,
  fabEl: null,
  popoverEl: null,
  justDragged: false,
};

function getCtx() {
  return globalThis.SillyTavern?.getContext?.();
}

function getSettings() {
  const ctx = getCtx();
  if (!ctx?.extensionSettings) return { ...defaultSettings };
  if (!ctx.extensionSettings[SETTINGS_KEY]) {
    ctx.extensionSettings[SETTINGS_KEY] = { ...defaultSettings };
  }
  return Object.assign({}, defaultSettings, ctx.extensionSettings[SETTINGS_KEY]);
}

function saveSetting(key, value) {
  const ctx = getCtx();
  if (!ctx?.extensionSettings) return;
  if (!ctx.extensionSettings[SETTINGS_KEY]) {
    ctx.extensionSettings[SETTINGS_KEY] = { ...defaultSettings };
  }
  ctx.extensionSettings[SETTINGS_KEY][key] = value;
  ctx.saveSettingsDebounced?.();
}

function resetFeedbackState(newMesId = -1) {
  runtime.targetMesId = newMesId;
  runtime.selectedReasons.clear();
  runtime.customNote = '';
}

function getFeedbackCount() {
  return runtime.selectedReasons.size + (runtime.customNote.trim().length > 0 ? 1 : 0);
}

function hasManualFeedback() {
  return getFeedbackCount() > 0;
}

function summarizeRejectedSwipe(rawText, maxChars = 240) {
  if (!rawText || typeof rawText !== 'string') return '';
  const text = rawText
    .replace(/<(think|thinking|thought)>[\s\S]*?<\/\1>/gi, '')
    .replace(/```[\s\S]*?```/g, '[代码块已省略]')
    .replace(/<(style|script)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!text || text === '...') return '';
  if (text.length <= maxChars) return text;

  const headLen = Math.max(60, Math.floor(maxChars * 0.65));
  const tailLen = Math.max(40, maxChars - headLen);
  return `${text.slice(0, headLen)} …… ${text.slice(-tailLen)}`;
}

function clearInjectedPrompt() {
  runtime.armedForCurrentGen = false;
  const ctx = getCtx();
  if (typeof ctx?.setExtensionPrompt === 'function') {
    ctx.setExtensionPrompt(PROMPT_ID, '', -1, 0, false, 0);
  }
}

function buildInnovatorPrompt(rejectedSwipes, totalRejectedCount) {
  const labels = ['候选A', '候选B', '候选C', '候选D', '候选E', '候选F'];
  const summaryLines = rejectedSwipes.map((item, idx) => {
    const tag = labels[idx] || `候选#${idx + 1}`;
    return `- ${tag}（第 ${item.index + 1} 版）：「${item.summary}」`;
  });

  const reasonDirectives = [];
  for (const preset of REASON_PRESETS) {
    if (runtime.selectedReasons.has(preset.id)) {
      reasonDirectives.push(`- ${preset.directive}`);
    }
  }
  const custom = runtime.customNote.trim();
  if (custom) {
    reasonDirectives.push(`- 【用户额外指定的修改/避雷要求（最高优先级）】：${custom}`);
  }

  const lines = [
    '[系统重Roll破局提醒 / 仅本次生成生效]',
    `注意：用户刚刚对当前这一轮回复连续发起了重生成（目前已否决了前 ${totalRejectedCount} 个候选版本）。`,
  ];

  if (summaryLines.length > 0) {
    lines.push('以下是刚被用户刷掉的旧版本摘要（请勿复读它们的套路）：');
    lines.push(...summaryLines);
  }

  if (reasonDirectives.length > 0) {
    lines.push('');
    lines.push('用户明确指出了对上述旧版本不满意的原因与改进方向：');
    lines.push(...reasonDirectives);
  } else {
    lines.push('');
    lines.push('用户未指定具体原因，说明前几个版本整体缺乏新意或未戳中预期。请你主动跳出上述旧版本的构思惯性，在【开场切入角度、人物互动细节、对话切入点或叙事节奏】上做出鲜明的变化，给出一个让人眼前一亮的全新版本。');
  }

  lines.push('');
  lines.push('硬性要求：直接在故事/对话内自然输出新回复即可，严禁在正文中提及“重Roll”“候选版本”“破局指令”等任何元信息。');

  return lines.join('\n');
}

function getEligibleLastAiMessage() {
  const ctx = getCtx();
  if (!ctx?.chat || ctx.chat.length === 0) return null;
  const mesId = ctx.chat.length - 1;
  if (mesId <= 0) return null;
  const message = ctx.chat[mesId];
  if (!message || message.is_user || message.is_system) return null;
  return { mesId, message };
}

function closePopover() {
  runtime.panelOpen = false;
  runtime.popoverEl?.classList.remove('open');
  runtime.fabEl?.classList.remove('is-open');
}

function sanitizeCorruptedSwipes(message) {
  if (!message || !Array.isArray(message.swipes)) return;
  while (message.swipes.length > 1 && typeof message.swipes[message.swipes.length - 1] !== 'string') {
    message.swipes.pop();
    if (Array.isArray(message.swipe_info) && message.swipe_info.length > message.swipes.length) {
      message.swipe_info.length = message.swipes.length;
    }
  }
  for (let i = 0; i < message.swipes.length; i++) {
    if (typeof message.swipes[i] !== 'string') {
      message.swipes[i] = '';
    }
  }
  if (typeof message.swipe_id === 'number' && message.swipe_id >= message.swipes.length) {
    message.swipe_id = Math.max(0, message.swipes.length - 1);
    message.mes = message.swipes[message.swipe_id] ?? message.mes;
  }
}

async function triggerSwipeRollNow() {
  if (document.body.dataset.generating === 'true' || document.body.dataset.swiping === 'true') return;
  closePopover();

  const ctx = getCtx();
  const lastInfo = getEligibleLastAiMessage();
  if (!ctx || !lastInfo) return;

  const { mesId, message } = lastInfo;
  sanitizeCorruptedSwipes(message);

  // 若用户当前正停在前面的旧页（如 1/3），先无动画切到最后一页（3/3），再点击原生 .swipe_right 触发标准 overswipe
  if (Array.isArray(message.swipes) && message.swipes.length > 1 && message.swipe_id < message.swipes.length - 1) {
    if (typeof ctx.swipe?.to === 'function') {
      await ctx.swipe.to(null, 'right', {
        source: 'swipe_picker',
        forceMesId: mesId,
        forceSwipeId: message.swipes.length - 1,
        forceDuration: 0,
      });
    } else {
      message.swipe_id = message.swipes.length - 1;
      message.mes = message.swipes[message.swipe_id] ?? message.mes;
    }
  }

  const rightSwipeBtn = document.querySelector('#chat > .mes.last_mes .swipe_right');
  if (rightSwipeBtn instanceof HTMLElement) {
    rightSwipeBtn.click();
    return;
  }
  if (typeof ctx.swipe?.right === 'function') {
    await ctx.swipe.right(null, { message });
  }
}

/**
 * 全端自适应定位：
 * - 若用户未手动拖拽过位置：自动沿着 `#sheld`（酒馆居中聊天主容器）的右内侧边缘放置！
 *   这样在电脑端宽屏（#sheld 只占屏幕中间 50vw，两侧常驻角色面板/预设面板）时，悬浮球会稳稳停在聊天框右下角，既不会跑到屏幕最右边被侧边栏吃掉，也不用鼠标横跨半个屏幕去点。
 * - 若用户手动拖拽过位置：尊重用户保存的坐标，并限制在可视窗口安全范围内。
 */
function applyFabPosition() {
  const fab = runtime.fabEl;
  if (!fab) return;
  const s = getSettings();
  const vw = window.innerWidth || document.documentElement.clientWidth || 360;
  const vh = window.innerHeight || document.documentElement.clientHeight || 640;

  const maxBottom = Math.max(60, vh - 56);
  const clampedBottom = Math.min(maxBottom, Math.max(58, Number(s.fabBottom) || 126));

  fab.style.bottom = `${clampedBottom}px`;
  fab.style.top = 'auto';

  if (!s.fabCustomized) {
    const sheld = document.getElementById('sheld');
    const sheldRect = sheld?.getBoundingClientRect?.();
    if (sheldRect && sheldRect.width > 160 && sheldRect.right <= vw + 4) {
      const rightFromSheld = Math.max(12, Math.round(vw - sheldRect.right + 14));
      fab.style.right = `${Math.min(vw - 50, rightFromSheld)}px`;
      fab.style.left = 'auto';
      return;
    }
  }

  const clampedOffset = Math.min(Math.max(8, Number(s.fabOffset) || 14), Math.max(8, vw - 50));
  if (s.fabSide === 'left') {
    fab.style.left = `${clampedOffset}px`;
    fab.style.right = 'auto';
  } else {
    fab.style.right = `${clampedOffset}px`;
    fab.style.left = 'auto';
  }
}

function positionPopoverNearFab() {
  const fab = runtime.fabEl;
  const pop = runtime.popoverEl;
  if (!fab || !pop || !runtime.panelOpen) return;

  const rect = fab.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const popWidth = Math.min(330, vw - 24);

  if (rect.left + rect.width / 2 >= vw / 2) {
    const rightPx = Math.max(12, Math.min(vw - popWidth - 12, vw - rect.right));
    pop.style.right = `${rightPx}px`;
    pop.style.left = 'auto';
  } else {
    const leftPx = Math.max(12, Math.min(vw - popWidth - 12, rect.left));
    pop.style.left = `${leftPx}px`;
    pop.style.right = 'auto';
  }

  const popRect = pop.getBoundingClientRect();
  const popHeight = popRect.height || 230;
  if (rect.top >= popHeight + 18) {
    pop.style.bottom = `${Math.max(12, vh - rect.top + 8)}px`;
    pop.style.top = 'auto';
  } else {
    pop.style.top = `${Math.min(vh - popHeight - 12, rect.bottom + 8)}px`;
    pop.style.bottom = 'auto';
  }
}

function installFabDrag(fab) {
  let pointerId = null;
  let startX = 0;
  let startY = 0;
  let origLeft = 0;
  let origBottom = 0;
  let moved = false;

  fab.addEventListener('pointerdown', (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    pointerId = e.pointerId;
    const rect = fab.getBoundingClientRect();
    startX = e.clientX;
    startY = e.clientY;
    origLeft = rect.left;
    origBottom = window.innerHeight - rect.bottom;
    moved = false;
    fab.setPointerCapture?.(pointerId);
  });

  fab.addEventListener('pointermove', (e) => {
    if (pointerId === null || e.pointerId !== pointerId) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;

    if (!moved && Math.hypot(dx, dy) > 7) {
      moved = true;
      runtime.justDragged = true;
      fab.classList.add('is-dragging');
      if (runtime.panelOpen) closePopover();
    }
    if (!moved) return;

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const newLeft = Math.max(8, Math.min(vw - 48, origLeft + dx));
    const newBottom = Math.max(58, Math.min(vh - 56, origBottom - dy));

    fab.style.left = `${newLeft}px`;
    fab.style.right = 'auto';
    fab.style.bottom = `${newBottom}px`;
    fab.style.top = 'auto';
  });

  const finishDrag = (e) => {
    if (pointerId === null || e.pointerId !== pointerId) return;
    fab.releasePointerCapture?.(pointerId);
    pointerId = null;
    fab.classList.remove('is-dragging');

    if (moved) {
      const rect = fab.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const centerX = rect.left + rect.width / 2;
      const side = centerX < vw / 2 ? 'left' : 'right';
      const offset = side === 'left'
        ? Math.max(8, Math.round(rect.left))
        : Math.max(8, Math.round(vw - rect.right));
      const bottom = Math.max(58, Math.min(vh - 56, Math.round(vh - rect.bottom)));

      saveSetting('fabCustomized', true);
      saveSetting('fabSide', side);
      saveSetting('fabOffset', offset);
      saveSetting('fabBottom', bottom);
      applyFabPosition();

      setTimeout(() => {
        runtime.justDragged = false;
      }, 80);
    }
  };

  fab.addEventListener('pointerup', finishDrag);
  fab.addEventListener('pointercancel', finishDrag);
}

function ensureFloatingNodes() {
  document.querySelectorAll('.swi-bar').forEach((el) => el.remove());

  if (!runtime.fabEl || !document.body.contains(runtime.fabEl)) {
    const fab = document.createElement('div');
    fab.className = 'swi-fab is-hidden';
    fab.title = '重Roll破局器（点击选择不满原因，按住可拖动位置）';
    fab.innerHTML = `${FAB_ICON_SVG}<span class="swi-fab-badge" style="display:none"></span>`;
    document.body.appendChild(fab);
    runtime.fabEl = fab;

    installFabDrag(fab);

    fab.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (runtime.justDragged) return;
      runtime.panelOpen = !runtime.panelOpen;
      renderFloatingUI();
      if (runtime.panelOpen) {
        requestAnimationFrame(() => positionPopoverNearFab());
      }
    });

    applyFabPosition();
  }

  if (!runtime.popoverEl || !document.body.contains(runtime.popoverEl)) {
    const pop = document.createElement('div');
    pop.className = 'swi-popover';
    document.body.appendChild(pop);
    runtime.popoverEl = pop;

    pop.addEventListener('click', (e) => e.stopPropagation());
  }
}

function renderFloatingUI() {
  ensureFloatingNodes();
  const fab = runtime.fabEl;
  const pop = runtime.popoverEl;
  if (!fab || !pop) return;

  const settings = getSettings();
  const lastInfo = getEligibleLastAiMessage();

  if (!settings.enabled || settings.showBarMode === 'hidden' || !lastInfo) {
    fab.classList.add('is-hidden');
    closePopover();
    return;
  }

  const { mesId, message } = lastInfo;
  if (runtime.targetMesId !== mesId) {
    resetFeedbackState(mesId);
    closePopover();
  }

  const swipeCount = Array.isArray(message.swipes) ? message.swipes.length : 1;
  if (settings.showBarMode === 'after_first_swipe' && swipeCount < 2) {
    fab.classList.add('is-hidden');
    closePopover();
    return;
  }

  fab.classList.remove('is-hidden');
  applyFabPosition();

  const fbCount = getFeedbackCount();
  const manualActive = fbCount > 0;
  const autoReady = swipeCount >= settings.autoTriggerCount;

  fab.classList.toggle('has-feedback', manualActive);
  fab.classList.toggle('is-auto-ready', !manualActive && autoReady);
  fab.classList.toggle('is-open', runtime.panelOpen);

  const badge = fab.querySelector('.swi-fab-badge');
  if (badge) {
    if (fbCount > 0) {
      badge.textContent = String(fbCount);
      badge.style.display = 'block';
    } else {
      badge.style.display = 'none';
    }
  }

  if (!runtime.panelOpen) {
    pop.classList.remove('open');
    return;
  }

  pop.classList.add('open');

  const subStatus = manualActive
    ? `已选 ${fbCount} 项 · 当前共 ${swipeCount} 版`
    : autoReady
      ? `已刷 ${swipeCount} 版 · 再滑自动破局`
      : `当前第 ${swipeCount} 版`;

  const chipsHtml = REASON_PRESETS.map((preset) => {
    const activeClass = runtime.selectedReasons.has(preset.id) ? 'active' : '';
    return `<button type="button" class="swi-chip ${activeClass}" data-reason="${preset.id}">${preset.label}</button>`;
  }).join('');

  pop.innerHTML = `
    <div class="swi-pop-header">
      <div class="swi-pop-title">
        ${FAB_ICON_SVG}
        <span>重Roll破局</span>
        <span class="swi-pop-sub">(${subStatus})</span>
      </div>
      <button type="button" class="swi-close-btn" data-action="close" title="收起">✕</button>
    </div>
    <div class="swi-tags">
      ${chipsHtml}
    </div>
    <input type="text" class="text_pole swi-custom-input" placeholder="补充具体哪里不满意（如：别再端茶叹气 / 让她主动反击）..." />
    <div class="swi-pop-footer">
      ${manualActive ? `<button type="button" class="swi-action-btn" data-action="clear">清空</button>` : ''}
      <button type="button" class="swi-action-btn ${manualActive ? 'primary' : ''}" data-action="roll-now">
        换个思路重Roll ↻
      </button>
    </div>
  `;

  pop.querySelector('[data-action="close"]')?.addEventListener('click', () => closePopover());

  pop.querySelectorAll('.swi-chip[data-reason]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-reason');
      if (!id) return;
      if (runtime.selectedReasons.has(id)) {
        runtime.selectedReasons.delete(id);
      } else {
        runtime.selectedReasons.add(id);
      }
      renderFloatingUI();
      positionPopoverNearFab();
    });
  });

  const customInput = pop.querySelector('.swi-custom-input');
  if (customInput) {
    customInput.value = runtime.customNote;
    customInput.addEventListener('input', (e) => {
      runtime.customNote = e.target.value;
      const count = getFeedbackCount();
      fab.classList.toggle('has-feedback', count > 0);
      if (badge) {
        badge.textContent = String(count);
        badge.style.display = count > 0 ? 'block' : 'none';
      }
      pop.querySelector('[data-action="roll-now"]')?.classList.toggle('primary', count > 0);
    });
    customInput.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        void triggerSwipeRollNow();
      }
    });
  }

  pop.querySelector('[data-action="clear"]')?.addEventListener('click', () => {
    resetFeedbackState(mesId);
    renderFloatingUI();
    positionPopoverNearFab();
  });

  pop.querySelector('[data-action="roll-now"]')?.addEventListener('click', () => {
    void triggerSwipeRollNow();
  });

  positionPopoverNearFab();
}

function preparePromptBeforeGeneration(type, _options, dryRun) {
  if (dryRun) return;

  const settings = getSettings();
  if (!settings.enabled || type !== 'swipe') {
    clearInjectedPrompt();
    return;
  }

  const lastInfo = getEligibleLastAiMessage();
  if (!lastInfo) {
    clearInjectedPrompt();
    return;
  }

  const { mesId, message } = lastInfo;
  if (runtime.targetMesId !== mesId) {
    resetFeedbackState(mesId);
  }

  const allSwipes = Array.isArray(message.swipes) ? message.swipes : [];
  const validOldSwipes = [];
  for (let i = 0; i < allSwipes.length; i++) {
    const raw = allSwipes[i];
    if (!raw || raw === '...') continue;
    const summary = summarizeRejectedSwipe(raw, settings.snippetMaxChars);
    if (summary) {
      validOldSwipes.push({ index: i, summary });
    }
  }

  const manual = hasManualFeedback();
  const totalRejected = validOldSwipes.length;

  if (!manual && totalRejected < settings.autoTriggerCount) {
    clearInjectedPrompt();
    return;
  }

  const recentRejected = validOldSwipes.slice(-Math.max(1, settings.maxSwipesToInclude));
  const promptText = buildInnovatorPrompt(recentRejected, totalRejected);

  const ctx = getCtx();
  if (typeof ctx?.setExtensionPrompt === 'function') {
    ctx.setExtensionPrompt(
      PROMPT_ID,
      promptText,
      1,
      Number(settings.injectDepth) || 0,
      false,
      Number(settings.injectRole) || 0,
    );
    runtime.armedForCurrentGen = true;

    if (settings.showToastOnInject && globalThis.toastr) {
      const pickedNames = REASON_PRESETS
        .filter((p) => runtime.selectedReasons.has(p.id))
        .map((p) => p.label);
      if (runtime.customNote.trim()) pickedNames.push('自定义要求');
      const reasonDesc = pickedNames.length > 0
        ? `方向：${pickedNames.join(' / ')}`
        : `已自动附带前 ${recentRejected.length} 版摘要要求换思路`;
      globalThis.toastr.info(reasonDesc, '重Roll破局器已介入', { timeOut: 2200 });
    }

    if (settings.autoClearTagsAfterRoll) {
      resetFeedbackState(mesId);
    }
  }
}

function mountSettingsPanel() {
  if (document.getElementById('swi-settings-root')) return;
  const container = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
  if (!container) return;

  const s = getSettings();
  const wrapper = document.createElement('div');
  wrapper.id = 'swi-settings-root';
  wrapper.className = 'extension_block';
  wrapper.innerHTML = `
    <div class="inline-drawer">
      <div class="inline-drawer-toggle inline-drawer-header">
        <b>重Roll破局器 (Swipe Innovator)</b>
        <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
      </div>
      <div class="inline-drawer-content">
        <label class="checkbox_label marginTop5">
          <input type="checkbox" id="swi-cfg-enabled" ${s.enabled ? 'checked' : ''} />
          <span>启用重Roll破局器</span>
        </label>

        <div class="swi-grid marginTop10">
          <label>
            <span>悬浮球显示时机</span>
            <select id="swi-cfg-barmode" class="text_pole">
              <option value="always" ${s.showBarMode === 'always' ? 'selected' : ''}>最后一楼始终显示悬浮球</option>
              <option value="after_first_swipe" ${s.showBarMode === 'after_first_swipe' ? 'selected' : ''}>重Roll过1次后再显示悬浮球</option>
              <option value="hidden" ${s.showBarMode === 'hidden' ? 'selected' : ''}>隐藏悬浮球（仅后台自动破局）</option>
            </select>
          </label>

          <label>
            <span>无标签自动破局阈值（已刷几版后介入）</span>
            <input type="number" id="swi-cfg-autotrig" class="text_pole" min="1" max="10" value="${s.autoTriggerCount}" />
          </label>

          <label>
            <span>最多附带最近几版旧摘要</span>
            <input type="number" id="swi-cfg-maxswipes" class="text_pole" min="1" max="6" value="${s.maxSwipesToInclude}" />
          </label>

          <label>
            <span>每版摘要字数上限</span>
            <input type="number" id="swi-cfg-maxchars" class="text_pole" min="80" max="800" step="20" value="${s.snippetMaxChars}" />
          </label>

          <label>
            <span>提示词注入身份与深度</span>
            <div style="display:flex; gap:6px;">
              <select id="swi-cfg-role" class="text_pole" style="flex:1;">
                <option value="0" ${Number(s.injectRole) === 0 ? 'selected' : ''}>System</option>
                <option value="1" ${Number(s.injectRole) === 1 ? 'selected' : ''}>User</option>
              </select>
              <input type="number" id="swi-cfg-depth" class="text_pole" min="0" max="5" value="${s.injectDepth}" style="width:72px;" title="深度 0 为紧贴最新消息末尾" />
            </div>
          </label>
        </div>

        <label class="checkbox_label marginTop5">
          <input type="checkbox" id="swi-cfg-toast" ${s.showToastOnInject ? 'checked' : ''} />
          <span>触发破局时右上角轻提示</span>
        </label>

        <label class="checkbox_label marginTop5">
          <input type="checkbox" id="swi-cfg-autoclear" ${s.autoClearTagsAfterRoll ? 'checked' : ''} />
          <span>每次重Roll后自动清空已选原因标签</span>
        </label>

        <div class="marginTop5">
          <button type="button" class="menu_button" id="swi-cfg-resetpos">重置悬浮球默认位置</button>
        </div>

        <div class="swi-hint">
          提示：默认自动吸附在聊天主框右侧边缘（适配电脑宽屏与手机屏），也可按住自由拖动位置；破局提示仅当次生成有效，结束后自动销毁。
        </div>
      </div>
    </div>
  `;

  container.appendChild(wrapper);

  wrapper.querySelector('#swi-cfg-enabled')?.addEventListener('change', (e) => {
    saveSetting('enabled', e.target.checked);
    renderFloatingUI();
  });
  wrapper.querySelector('#swi-cfg-barmode')?.addEventListener('change', (e) => {
    saveSetting('showBarMode', e.target.value);
    renderFloatingUI();
  });
  wrapper.querySelector('#swi-cfg-autotrig')?.addEventListener('change', (e) => {
    saveSetting('autoTriggerCount', Math.max(1, parseInt(e.target.value, 10) || 2));
    renderFloatingUI();
  });
  wrapper.querySelector('#swi-cfg-maxswipes')?.addEventListener('change', (e) => {
    saveSetting('maxSwipesToInclude', Math.max(1, Math.min(6, parseInt(e.target.value, 10) || 3)));
  });
  wrapper.querySelector('#swi-cfg-maxchars')?.addEventListener('change', (e) => {
    saveSetting('snippetMaxChars', Math.max(80, Math.min(800, parseInt(e.target.value, 10) || 240)));
  });
  wrapper.querySelector('#swi-cfg-role')?.addEventListener('change', (e) => {
    saveSetting('injectRole', parseInt(e.target.value, 10) || 0);
  });
  wrapper.querySelector('#swi-cfg-depth')?.addEventListener('change', (e) => {
    saveSetting('injectDepth', Math.max(0, parseInt(e.target.value, 10) || 0));
  });
  wrapper.querySelector('#swi-cfg-toast')?.addEventListener('change', (e) => {
    saveSetting('showToastOnInject', e.target.checked);
  });
  wrapper.querySelector('#swi-cfg-autoclear')?.addEventListener('change', (e) => {
    saveSetting('autoClearTagsAfterRoll', e.target.checked);
  });
  wrapper.querySelector('#swi-cfg-resetpos')?.addEventListener('click', () => {
    saveSetting('fabCustomized', false);
    saveSetting('fabBottom', 126);
    saveSetting('fabSide', 'right');
    saveSetting('fabOffset', 14);
    applyFabPosition();
    if (globalThis.toastr) {
      globalThis.toastr.success('悬浮球已恢复默认贴合聊天框位置');
    }
  });
}

function init() {
  const ctx = getCtx();
  if (!ctx?.eventSource || !ctx?.eventTypes) {
    setTimeout(init, 300);
    return;
  }

  const { eventSource, eventTypes } = ctx;

  document.addEventListener('click', (e) => {
    if (!runtime.panelOpen) return;
    const t = e.target;
    if (t instanceof Node) {
      if (runtime.popoverEl?.contains(t) || runtime.fabEl?.contains(t)) return;
    }
    closePopover();
  });

  window.addEventListener('resize', () => {
    applyFabPosition();
    if (runtime.panelOpen) positionPopoverNearFab();
  });

  if (eventTypes.GENERATION_AFTER_COMMANDS) {
    eventSource.on(eventTypes.GENERATION_AFTER_COMMANDS, preparePromptBeforeGeneration);
  } else {
    eventSource.on(eventTypes.GENERATION_STARTED, preparePromptBeforeGeneration);
  }

  eventSource.on(eventTypes.GENERATION_STARTED, () => {
    if (runtime.panelOpen) closePopover();
  });

  const onGenFinish = () => {
    clearInjectedPrompt();
    requestAnimationFrame(() => renderFloatingUI());
  };
  eventSource.on(eventTypes.GENERATION_ENDED, onGenFinish);
  eventSource.on(eventTypes.GENERATION_STOPPED, onGenFinish);

  eventSource.on(eventTypes.CHAT_CHANGED, () => {
    clearInjectedPrompt();
    resetFeedbackState(-1);
    closePopover();
    setTimeout(renderFloatingUI, 80);
  });
  eventSource.on(eventTypes.CHARACTER_MESSAGE_RENDERED, () => requestAnimationFrame(renderFloatingUI));
  eventSource.on(eventTypes.USER_MESSAGE_RENDERED, () => requestAnimationFrame(renderFloatingUI));
  eventSource.on(eventTypes.MESSAGE_SWIPED, () => requestAnimationFrame(renderFloatingUI));
  eventSource.on(eventTypes.MESSAGE_DELETED, () => requestAnimationFrame(renderFloatingUI));
  if (eventTypes.MESSAGE_SWIPE_DELETED) {
    eventSource.on(eventTypes.MESSAGE_SWIPE_DELETED, () => requestAnimationFrame(renderFloatingUI));
  }
  if (eventTypes.MOVABLE_PANELS_RESET) {
    eventSource.on(eventTypes.MOVABLE_PANELS_RESET, () => requestAnimationFrame(applyFabPosition));
  }
  if (eventTypes.SETTINGS_UPDATED) {
    eventSource.on(eventTypes.SETTINGS_UPDATED, () => requestAnimationFrame(applyFabPosition));
  }

  mountSettingsPanel();
  setTimeout(mountSettingsPanel, 1500);
  setTimeout(renderFloatingUI, 300);

  console.info(`[${EXT_ID}] v1.0.3 已加载：全端自适应悬浮球重Roll破局器`);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}