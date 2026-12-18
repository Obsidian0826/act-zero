// ============================================================================
// 第零幕 (ActZero) - 核心游玩页
// 环境 HUD、正文流（Swipe / 编辑 / 续写 / 打断 / SL 分支回档 / 重新结算）、
// CoT 折叠块、道具轻量系统条、选项提取点击、自由输入、OOC 导演指令与道具挂载胶囊
// ============================================================================

import {
  appState,
  subscribe,
  loadActiveSave,
  getLastActiveSaveId,
  unmountItem
} from '../state.js';
import {
  getBranchNodes,
  parseAssistantOutput
} from '../prompt.js';
import {
  sendPlayerTurn,
  stopGeneration,
  swipeAssistantNode,
  continueAssistantNode,
  editNodeContent,
  rollbackToNode,
  runAuxSettlement,
  consolidateMemoryManually
} from '../engine.js';
import {
  escapeHtml,
  renderMarkdown,
  saveDraft,
  loadDraft,
  clearDraft,
  debounce
} from '../utils.js';

/**
 * 渲染核心游玩页
 * @param {HTMLElement} container
 * @param {Object} ctx
 * @returns {Promise<Function>} cleanup
 */
export async function renderPlayView(container, ctx) {
  const targetSaveId = ctx.params?.saveId || appState.activeSaveId || getLastActiveSaveId();

  if (targetSaveId && (!appState.currentSave || appState.currentSave.id !== targetSaveId)) {
    await loadActiveSave(targetSaveId);
  }

  if (!appState.currentSave) {
    ctx.setTopbar({
      title: '当前位面',
      subtitle: '未选择存档',
      showBack: false
    });
    container.innerHTML = `
      <div class="page-container" style="padding: 24px 16px;">
        <div class="empty-state">
          <p class="empty-state-title">当前没有正在游玩的存档</p>
          <p class="empty-state-desc">请前往快穿大厅进入某个位面，创建或选择一个存档后再开始推演。</p>
          <a href="#/hub" class="btn btn-primary btn-sm">前往快穿大厅</a>
        </div>
      </div>
    `;
    return () => {};
  }

  let editingNodeId = '';
  let hudExpanded = false;
  let unsubscribers = [];

  const save = () => appState.currentSave;
  const world = () => appState.currentWorld;

  // 配置游玩页顶部栏
  const updateTopbar = () => {
    const curSave = save();
    const curWorld = world();
    ctx.setTopbar({
      title: curWorld ? curWorld.name : '未知位面',
      subtitle: curSave ? curSave.name : '',
      showBack: false,
      actionsHtml: `
        <button type="button" class="btn-icon" id="btn-play-memory" title="整理阶段记忆" aria-label="整理阶段记忆">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 2a7 7 0 0 1 7 7c0 2.38-1.19 4.47-3 5.74V17a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1v-2.26C6.19 13.47 5 11.38 5 9a7 7 0 0 1 7-7z"></path>
            <line x1="9" y1="21" x2="15" y2="21"></line>
          </svg>
        </button>
        <button type="button" class="btn btn-secondary btn-xs" id="btn-play-archives">档案</button>
      `,
      onMountActions: (el) => {
        el.querySelector('#btn-play-archives')?.addEventListener('click', () => {
          void ctx.openArchiveDrawer('status');
        });
        el.querySelector('#btn-play-memory')?.addEventListener('click', async () => {
          await consolidateMemoryManually();
        });
      }
    });
  };

  updateTopbar();

  // 挂载静态游玩壳层，避免流式更新或输入时重建输入框丢失焦点
  container.innerHTML = `
    <div class="play-shell">
      <section id="play-hud-bar" class="hud-bar"></section>
      <section id="play-story-stream" class="story-stream">
        <div id="play-story-inner" class="story-stream-inner"></div>
      </section>
      <section class="composer-wrap">
        <div class="composer-inner">
          <div id="play-mounted-bar" class="mounted-items-bar hidden"></div>

          <div id="play-ooc-row" class="ooc-row ${appState.ui.oocOpen ? '' : 'hidden'}">
            <span class="ooc-badge">OOC</span>
            <input type="text" id="play-ooc-input" class="ooc-input" placeholder="输入导演指令（控制氛围、走向或人物反应，不会直接念出）..." />
            <button type="button" class="btn-icon btn-icon-sm" id="btn-ooc-close" title="收起 OOC" aria-label="收起 OOC">×</button>
          </div>

          <div class="composer-box">
            <div class="composer-tools">
              <button type="button" class="composer-tool-btn" id="btn-open-bag" title="打开行囊挂载道具" aria-label="打开行囊">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"></path>
                  <line x1="3" y1="6" x2="21" y2="6"></line>
                  <path d="M16 10a4 4 0 0 1-8 0"></path>
                </svg>
              </button>
              <button type="button" class="composer-tool-btn ${appState.ui.oocOpen ? 'active' : ''}" id="btn-toggle-ooc" title="切换 OOC 导演指令" aria-label="OOC 导演指令">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path>
                  <line x1="8" y1="10" x2="16" y2="10"></line>
                  <line x1="8" y1="14" x2="13" y2="14"></line>
                </svg>
              </button>
            </div>

            <textarea id="play-input" class="composer-input" rows="1" placeholder="描述你的行动、对话或心理活动..."></textarea>

            <button type="button" class="btn-send" id="btn-play-send">发送</button>
            <button type="button" class="btn-stop hidden" id="btn-play-stop">停止</button>
          </div>
        </div>
      </section>
    </div>
  `;

  const hudBarEl = container.querySelector('#play-hud-bar');
  const streamEl = container.querySelector('#play-story-stream');
  const streamInnerEl = container.querySelector('#play-story-inner');
  const mountedBarEl = container.querySelector('#play-mounted-bar');
  const oocRowEl = container.querySelector('#play-ooc-row');
  const oocInputEl = container.querySelector('#play-ooc-input');
  const btnOocToggle = container.querySelector('#btn-toggle-ooc');
  const btnOocClose = container.querySelector('#btn-ooc-close');
  const btnOpenBag = container.querySelector('#btn-open-bag');
  const textInputEl = container.querySelector('#play-input');
  const btnSendEl = container.querySelector('#btn-play-send');
  const btnStopEl = container.querySelector('#btn-play-stop');

  // 恢复本存档草稿（防吞字）
  const initialDraft = loadDraft(appState.currentSave.id);
  if (initialDraft.text) {
    textInputEl.value = initialDraft.text;
  }
  if (initialDraft.ooc) {
    oocInputEl.value = initialDraft.ooc;
    appState.ui.oocOpen = true;
    oocRowEl.classList.remove('hidden');
    btnOocToggle.classList.add('active');
  }

  const autoResizeTextarea = () => {
    textInputEl.style.height = 'auto';
    textInputEl.style.height = `${Math.min(textInputEl.scrollHeight, 150)}px`;
  };
  autoResizeTextarea();

  const persistDraftDebounced = debounce(() => {
    if (!appState.currentSave) return;
    saveDraft(appState.currentSave.id, {
      text: textInputEl.value,
      ooc: oocInputEl.value
    });
  }, 180);

  const isNearBottom = () => {
    return streamEl.scrollHeight - streamEl.scrollTop - streamEl.clientHeight < 140;
  };

  const scrollToBottom = (smooth = false) => {
    streamEl.scrollTo({
      top: streamEl.scrollHeight,
      behavior: smooth ? 'smooth' : 'auto'
    });
  };

  const scrollToSpecificNode = (nodeId) => {
    if (!nodeId) return;
    const target = streamInnerEl.querySelector(`[data-node-id="${CSS.escape(nodeId)}"]`);
    if (!target) {
      ctx.toast('该记忆关联的节点不在当前分支中', 'warning', 2000);
      return;
    }
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    target.classList.remove('node-highlight-flash');
    void target.offsetWidth;
    target.classList.add('node-highlight-flash');
  };

  /* --------------------------------------------------------------------------
     局部重绘 1：顶部环境 HUD 条
     -------------------------------------------------------------------------- */
  const renderHud = () => {
    const curSave = save();
    const curWorld = world();
    if (!curSave) return;

    const hud = curSave.hud || { time: '', location: '', present: [] };
    const presentText = Array.isArray(hud.present) && hud.present.length > 0
      ? hud.present.join('、')
      : '暂无';

    const labelMap = new Map();
    if (curWorld && Array.isArray(curWorld.statSchema)) {
      curWorld.statSchema.forEach((s) => {
        if (s && s.key) labelMap.set(s.key, s.label || s.key);
      });
    }
    const statItems = Object.entries(curSave.stats || {});

    hudBarEl.innerHTML = `
      <div class="hud-bar-inner">
        <div class="hud-chips">
          <span class="hud-chip" title="当前时间">
            <span class="hud-chip-label">时</span>
            <span class="hud-chip-value">${escapeHtml(hud.time || '未记录')}</span>
          </span>
          <span class="hud-chip" title="当前地点">
            <span class="hud-chip-label">地</span>
            <span class="hud-chip-value">${escapeHtml(hud.location || '未记录')}</span>
          </span>
          <span class="hud-chip" title="在场人物：${escapeHtml(presentText)}">
            <span class="hud-chip-label">人</span>
            <span class="hud-chip-value">${escapeHtml(presentText)}</span>
          </span>
        </div>
        <div class="hud-actions">
          ${appState.isAuxRunning ? '<span class="aux-status-chip running"><span class="spinner" style="width:11px;height:11px;border-width:1.6px;"></span>结算中</span>' : ''}
          <button type="button" class="btn-icon btn-icon-sm" id="btn-hud-expand" title="展开/收起实时数值与任务" aria-label="展开状态栏">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="transform: rotate(${hudExpanded ? '180deg' : '0deg'}); transition: transform 150ms ease;">
              <polyline points="6 9 12 15 18 9"></polyline>
            </svg>
          </button>
        </div>
      </div>

      ${hudExpanded ? `
        <div class="hud-drawer">
          <div class="hud-drawer-grid">
            <span><strong>模式：</strong>${curSave.playMode === 'task' ? '任务模式' : '自由探索'} · ${curSave.mode === 'multi' ? '多人' : '单人'}</span>
            ${curSave.mainTask ? `<span><strong>目标：</strong>${escapeHtml(curSave.mainTask)}</span>` : ''}
            ${statItems.map(([k, v]) => `<span><strong>${escapeHtml(labelMap.get(k) || k)}：</strong><span class="text-accent text-mono">${escapeHtml(String(v))}</span></span>`).join('')}
          </div>
        </div>
      ` : ''}
    `;

    hudBarEl.querySelector('#btn-hud-expand')?.addEventListener('click', () => {
      hudExpanded = !hudExpanded;
      renderHud();
    });
  };

  /* --------------------------------------------------------------------------
     局部重绘 2：输入栏上方待使用道具挂载胶囊
     -------------------------------------------------------------------------- */
  const renderMountedBar = () => {
    const items = appState.mountedItems || [];
    if (items.length === 0) {
      mountedBarEl.classList.add('hidden');
      mountedBarEl.innerHTML = '';
      return;
    }

    mountedBarEl.classList.remove('hidden');
    mountedBarEl.innerHTML = items.map((item) => `
      <span class="mounted-capsule" title="${escapeHtml(item.desc || item.name)}">
        <span>使用：${escapeHtml(item.name)}${item.count > 1 ? ` ×${item.count}` : ''}</span>
        <button type="button" class="mounted-capsule-remove" data-unmount-id="${escapeHtml(item.id)}" aria-label="卸载道具">×</button>
      </span>
    `).join('');

    mountedBarEl.querySelectorAll('[data-unmount-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-unmount-id');
        if (id) unmountItem(id, false);
      });
    });
  };

  /* --------------------------------------------------------------------------
     局部重绘 3：发送 / 停止按钮态
     -------------------------------------------------------------------------- */
  const syncComposerControls = () => {
    const busy = appState.isGenerating;
    btnSendEl.classList.toggle('hidden', busy);
    btnStopEl.classList.toggle('hidden', !busy);
    textInputEl.disabled = false;
  };

  /* --------------------------------------------------------------------------
     局部重绘 4：正文流节点渲染
     -------------------------------------------------------------------------- */
  const renderStream = (shouldScrollBottom = false) => {
    const curSave = save();
    if (!curSave) return;

    const branchNodes = getBranchNodes(appState.currentNodes, curSave.activeNodeId);
    const settings = appState.settings;
    const lastNode = branchNodes.length > 0 ? branchNodes[branchNodes.length - 1] : null;

    const htmlParts = branchNodes.map((node, index) => {
      const isOpening = index === 0 && node.role === 'assistant' && !node.parentId;
      const isLast = lastNode && node.id === lastNode.id;

      if (node.role === 'user') {
        return renderUserNodeHtml(node, editingNodeId === node.id, isLast);
      }
      return renderAssistantNodeHtml(node, settings, {
        isOpening,
        isLast,
        isEditing: editingNodeId === node.id
      });
    });

    // 若最新节点为助手且有可用选项且不在流式生成中，渲染行动选项面板
    let optionsHtml = '';
    if (lastNode && lastNode.role === 'assistant' && !appState.isGenerating && editingNodeId !== lastNode.id) {
      const activeSw = lastNode.swipes?.[lastNode.activeSwipe || 0];
      const opts = Array.isArray(activeSw?.options) ? activeSw.options : [];
      if (opts.length > 0) {
        optionsHtml = `
          <div class="options-panel" id="play-options-panel">
            <div class="options-panel-label">行动建议（点击直接推进，或在下方自由输入）</div>
            ${opts.map((optText, idx) => `
              <button type="button" class="option-btn" data-option-idx="${idx}">
                <span class="option-index">${idx + 1}</span>
                <span>${escapeHtml(optText)}</span>
              </button>
            `).join('')}
          </div>
        `;
      }
    }

    streamInnerEl.innerHTML = htmlParts.join('') + optionsHtml;
    bindStreamEvents(branchNodes);

    if (shouldScrollBottom) {
      scrollToBottom(false);
    }
  };

  /* --------------------------------------------------------------------------
     流式增量更新（不重建整个 DOM，保持零抖动阅读）
     -------------------------------------------------------------------------- */
  const updateStreamingNodeDom = (nodeId, rawText) => {
    const cardEl = streamInnerEl.querySelector(`[data-node-id="${CSS.escape(nodeId)}"] .story-card`);
    if (!cardEl) {
      renderStream(true);
      return;
    }

    const wasBottom = isNearBottom();
    const parsed = parseAssistantOutput(rawText, appState.settings, true);
    const cotHost = cardEl.querySelector('[data-stream-cot]');
    const bodyHost = cardEl.querySelector('[data-stream-body]');

    if (cotHost) {
      if (parsed.thinks.length > 0) {
        const cotText = parsed.thinks.join('\n\n---\n\n');
        let details = cotHost.querySelector('details');
        if (!details) {
          cotHost.innerHTML = `
            <details class="cot-details">
              <summary class="cot-summary">
                <span>思维链推演（CoT）</span>
                <span class="text-xs text-muted">${parsed.hasOpenThink ? '推演中...' : '点击展开'}</span>
              </summary>
              <div class="cot-body"></div>
            </details>
          `;
          details = cotHost.querySelector('details');
        }
        const statusSpan = details.querySelector('.cot-summary span:last-child');
        if (statusSpan) {
          statusSpan.textContent = parsed.hasOpenThink ? '推演中...' : '点击展开';
        }
        const cotBody = details.querySelector('.cot-body');
        if (cotBody) {
          cotBody.textContent = cotText;
        }
      } else {
        cotHost.innerHTML = '';
      }
    }

    if (bodyHost) {
      const rendered = parsed.text ? renderMarkdown(parsed.text) : '';
      bodyHost.innerHTML = `${rendered}<span class="stream-cursor" aria-hidden="true"></span>`;
    }

    if (wasBottom) {
      scrollToBottom(false);
    }
  };

  /* --------------------------------------------------------------------------
     绑定正文流内全部节点操作按钮
     -------------------------------------------------------------------------- */
  const bindStreamEvents = (branchNodes) => {
    const nodeMap = new Map(branchNodes.map((n) => [n.id, n]));

    // 点击行动选项
    streamInnerEl.querySelectorAll('[data-option-idx]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const lastNode = branchNodes[branchNodes.length - 1];
        const sw = lastNode?.swipes?.[lastNode.activeSwipe || 0];
        const idx = Number(btn.getAttribute('data-option-idx'));
        const chosen = sw?.options?.[idx];
        if (!chosen) return;

        const oocVal = oocInputEl.value.trim();
        oocInputEl.value = '';
        textInputEl.value = '';
        autoResizeTextarea();
        if (appState.currentSave) {
          clearDraft(appState.currentSave.id);
        }
        await sendPlayerTurn({ text: chosen, ooc: oocVal });
      });
    });

    // Swipe 切换 & 重 roll
    streamInnerEl.querySelectorAll('[data-swipe-action]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const nodeId = btn.getAttribute('data-node-target');
        const action = btn.getAttribute('data-swipe-action');
        if (nodeId && action) {
          await swipeAssistantNode(nodeId, action);
        }
      });
    });

    // 续写
    streamInnerEl.querySelectorAll('[data-node-continue]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const nodeId = btn.getAttribute('data-node-continue');
        if (nodeId) {
          await continueAssistantNode(nodeId);
        }
      });
    });

    // 进入行内编辑
    streamInnerEl.querySelectorAll('[data-node-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        editingNodeId = btn.getAttribute('data-node-edit') || '';
        renderStream(false);
      });
    });

    // 取消行内编辑
    streamInnerEl.querySelectorAll('[data-edit-cancel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        editingNodeId = '';
        renderStream(false);
      });
    });

    // 保存行内编辑
    streamInnerEl.querySelectorAll('[data-edit-save]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const nodeId = btn.getAttribute('data-edit-save');
        const nodeEl = streamInnerEl.querySelector(`[data-node-id="${CSS.escape(nodeId)}"]`);
        const textArea = nodeEl?.querySelector('[data-edit-textarea]');
        const oocField = nodeEl?.querySelector('[data-edit-ooc]');
        if (!nodeId || !textArea) return;

        editingNodeId = '';
        await editNodeContent(nodeId, {
          text: textArea.value,
          ooc: oocField ? oocField.value : undefined
        });
      });
    });

    // SL 回档到此节点
    streamInnerEl.querySelectorAll('[data-node-sl]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const nodeId = btn.getAttribute('data-node-sl');
        const target = nodeMap.get(nodeId);
        if (!target) return;
        const ok = await ctx.confirmModal({
          title: 'SL 分支回档',
          message: '确认将当前进度回档至该节点吗？\n系统将从该节点的状态快照精准还原 HUD、数值、行囊与 NPC，并自动过滤掉该节点之后生成的记忆（原历史节点仍保留在数据库中）。',
          confirmText: '回档至此节点'
        });
        if (!ok) return;
        editingNodeId = '';
        await rollbackToNode(nodeId);
      });
    });

    // 单轮重新结算副 API
    streamInnerEl.querySelectorAll('[data-node-resettled]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const nodeId = btn.getAttribute('data-node-resettled');
        const target = nodeMap.get(nodeId);
        if (!target) return;
        await runAuxSettlement(nodeId, target.activeSwipe || 0, { isManualRetry: true });
      });
    });
  };

  /* --------------------------------------------------------------------------
     输入栏事件绑定
     -------------------------------------------------------------------------- */
  const handleSend = async () => {
    const textVal = textInputEl.value.trim();
    const oocVal = oocInputEl.value.trim();
    if (!textVal && !oocVal && (!appState.mountedItems || appState.mountedItems.length === 0)) {
      ctx.toast('请输入行动内容或挂载道具', 'warning', 1600);
      textInputEl.focus();
      return;
    }

    textInputEl.value = '';
    oocInputEl.value = '';
    autoResizeTextarea();
    if (appState.currentSave) {
      clearDraft(appState.currentSave.id);
    }

    await sendPlayerTurn({ text: textVal, ooc: oocVal });
  };

  textInputEl.addEventListener('input', () => {
    autoResizeTextarea();
    persistDraftDebounced();
  });

  oocInputEl.addEventListener('input', () => {
    persistDraftDebounced();
  });

  textInputEl.addEventListener('keydown', (e) => {
    // 桌面端 Ctrl/Cmd + Enter 快捷发送，移动端回车保留换行体验
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      if (!appState.isGenerating) {
        void handleSend();
      }
    }
  });

  btnSendEl.addEventListener('click', () => {
    void handleSend();
  });

  btnStopEl.addEventListener('click', () => {
    stopGeneration();
  });

  btnOpenBag.addEventListener('click', () => {
    void ctx.openArchiveDrawer('inventory');
  });

  const setOocVisible = (visible) => {
    appState.ui.oocOpen = Boolean(visible);
    oocRowEl.classList.toggle('hidden', !appState.ui.oocOpen);
    btnOocToggle.classList.toggle('active', appState.ui.oocOpen);
    if (appState.ui.oocOpen) {
      oocInputEl.focus();
    }
  };

  btnOocToggle.addEventListener('click', () => setOocVisible(!appState.ui.oocOpen));
  btnOocClose.addEventListener('click', () => setOocVisible(false));

  /* --------------------------------------------------------------------------
     订阅全局状态事件
     -------------------------------------------------------------------------- */
  unsubscribers.push(
    subscribe('mounted:changed', renderMountedBar),
    subscribe('save:mutated', () => {
      updateTopbar();
      renderHud();
      renderMountedBar();
      syncComposerControls();
      if (!appState.streaming.active) {
        renderStream(isNearBottom());
      }
    }),
    subscribe('stream:start', () => {
      syncComposerControls();
      renderStream(true);
    }),
    subscribe('stream:delta', ({ nodeId, rawText }) => {
      updateStreamingNodeDom(nodeId, rawText);
    }),
    subscribe('stream:end', () => {
      syncComposerControls();
      renderHud();
      renderStream(true);
    }),
    subscribe('stream:error', () => {
      syncComposerControls();
      renderStream(false);
    }),
    subscribe('aux:start', renderHud),
    subscribe('aux:end', () => {
      renderHud();
      if (!appState.streaming.active) {
        renderStream(false);
      }
    }),
    subscribe('play:scrollToNode', (nodeId) => {
      scrollToSpecificNode(nodeId);
    })
  );

  // 首次绘制
  renderHud();
  renderMountedBar();
  syncComposerControls();
  renderStream(true);

  // 若是从档案页记忆事件轴跳转过来，定位并高亮对应正文节点
  if (appState.pendingScrollNodeId) {
    const targetId = appState.pendingScrollNodeId;
    appState.pendingScrollNodeId = '';
    setTimeout(() => scrollToSpecificNode(targetId), 80);
  }

  return () => {
    unsubscribers.forEach((off) => off());
    unsubscribers = [];
  };
}

/**
 * 渲染玩家行动节点 HTML
 */
function renderUserNodeHtml(node, isEditing, isLast) {
  const usedItems = Array.isArray(node.usedItems) ? node.usedItems : [];
  const itemStripHtml = usedItems.length > 0 ? `
    <div class="item-use-strip">
      <span class="item-use-strip-tag">系统介入</span>
      <span>本回合已使用道具：${usedItems.map((it) => `<strong>【${escapeHtml(it.name)}${it.count > 1 ? ` ×${it.count}` : ''}】</strong>`).join('、')}</span>
    </div>
  ` : '';

  if (isEditing) {
    return `
      <article class="turn-node" data-node-id="${escapeHtml(node.id)}">
        ${itemStripHtml}
        <div class="card node-editor">
          <div class="field">
            <label class="field-label">编辑玩家行动</label>
            <textarea class="textarea" data-edit-textarea rows="4">${escapeHtml(node.userInput || '')}</textarea>
          </div>
          <div class="field">
            <label class="field-label">OOC 导演指令（可选）</label>
            <input type="text" class="input" data-edit-ooc value="${escapeHtml(node.ooc || '')}" />
          </div>
          <div class="row gap-xs" style="justify-content: flex-end;">
            <button type="button" class="btn btn-secondary btn-xs" data-edit-cancel>取消</button>
            <button type="button" class="btn btn-primary btn-xs" data-edit-save="${escapeHtml(node.id)}">保存修改</button>
          </div>
        </div>
      </article>
    `;
  }

  const hasText = Boolean(node.userInput && String(node.userInput).trim());
  const hasOoc = Boolean(node.ooc && String(node.ooc).trim());

  return `
    <article class="turn-node" data-node-id="${escapeHtml(node.id)}">
      ${itemStripHtml}
      ${(hasText || hasOoc) ? `
        <div class="user-node-card">
          ${hasText ? `<div class="user-node-text">${escapeHtml(node.userInput)}</div>` : ''}
          ${hasOoc ? `<div class="user-ooc-pill">OOC：${escapeHtml(node.ooc)}</div>` : ''}
        </div>
      ` : ''}
      <div class="user-node-actions">
        <button type="button" class="node-tool-btn" data-node-edit="${escapeHtml(node.id)}">编辑</button>
        ${!isLast ? `<button type="button" class="node-tool-btn" data-node-sl="${escapeHtml(node.id)}">SL 回档到此</button>` : ''}
      </div>
    </article>
  `;
}

/**
 * 渲染 AI 叙事正文节点 HTML
 */
function renderAssistantNodeHtml(node, settings, { isOpening, isLast, isEditing }) {
  const swipes = Array.isArray(node.swipes) ? node.swipes : [];
  const activeIdx = Math.min(Math.max(0, node.activeSwipe || 0), Math.max(0, swipes.length - 1));
  const currentSwipe = swipes[activeIdx] || { text: '', rawText: '', options: [], auxSettled: false };
  const isStreamingThis = Boolean(appState.streaming.active && appState.streaming.nodeId === node.id);

  if (isEditing) {
    return `
      <article class="turn-node" data-node-id="${escapeHtml(node.id)}">
        <div class="story-card node-editor">
          <div class="field">
            <label class="field-label">编辑剧情正文（支持 Markdown 与 &lt;options&gt; 标签）</label>
            <textarea class="textarea" data-edit-textarea rows="10">${escapeHtml(currentSwipe.rawText || currentSwipe.text || '')}</textarea>
          </div>
          <div class="row gap-xs" style="justify-content: flex-end;">
            <button type="button" class="btn btn-secondary btn-xs" data-edit-cancel>取消</button>
            <button type="button" class="btn btn-primary btn-xs" data-edit-save="${escapeHtml(node.id)}">保存正文</button>
          </div>
        </div>
      </article>
    `;
  }

  const sourceText = isStreamingThis
    ? (appState.streaming.rawText || '')
    : (currentSwipe.rawText || currentSwipe.text || '');
  const parsed = parseAssistantOutput(sourceText, settings, isStreamingThis);

  const cotHtml = parsed.thinks.length > 0 ? `
    <details class="cot-details">
      <summary class="cot-summary">
        <span>思维链推演（CoT）</span>
        <span class="text-xs text-muted">${parsed.hasOpenThink ? '推演中...' : '点击展开'}</span>
      </summary>
      <div class="cot-body">${escapeHtml(parsed.thinks.join('\n\n---\n\n'))}</div>
    </details>
  ` : '';

  const renderedBody = parsed.text
    ? renderMarkdown(parsed.text)
    : (isStreamingThis ? '' : '<p class="text-muted">（暂无正文内容，可点击重 roll 或编辑）</p>');

  const isAuxThis = Boolean(appState.isAuxRunning && appState.auxRunningNodeId === node.id);
  const auxBadge = isOpening
    ? '<span class="aux-status-chip">开场白</span>'
    : (isAuxThis
      ? '<span class="aux-status-chip running"><span class="spinner" style="width:10px;height:10px;border-width:1.5px;"></span>结算中</span>'
      : (currentSwipe.auxSettled
        ? '<span class="aux-status-chip settled">已结算</span>'
        : '<span class="aux-status-chip">待结算</span>'));

  return `
    <article class="turn-node" data-node-id="${escapeHtml(node.id)}">
      <div class="story-card ${isOpening ? 'is-opening' : ''}">
        <div data-stream-cot>${cotHtml}</div>
        <div class="story-prose" data-stream-body>
          ${renderedBody}${isStreamingThis ? '<span class="stream-cursor" aria-hidden="true"></span>' : ''}
        </div>

        ${!isStreamingThis ? `
          <div class="node-toolbar">
            <div class="node-toolbar-left">
              ${!isOpening ? `
                <div class="swipe-nav">
                  <button type="button" data-node-target="${escapeHtml(node.id)}" data-swipe-action="prev" ${activeIdx <= 0 ? 'disabled' : ''} title="上一条重 roll">‹</button>
                  <span>${activeIdx + 1}/${Math.max(1, swipes.length)}</span>
                  <button type="button" data-node-target="${escapeHtml(node.id)}" data-swipe-action="next" ${activeIdx >= swipes.length - 1 ? 'disabled' : ''} title="下一条重 roll">›</button>
                </div>
                <button type="button" class="node-tool-btn" data-node-target="${escapeHtml(node.id)}" data-swipe-action="new" title="重 roll 新回复（不重复扣减道具）">重 roll</button>
              ` : ''}
              <button type="button" class="node-tool-btn" data-node-continue="${escapeHtml(node.id)}" title="紧接末尾续写">续写</button>
              <button type="button" class="node-tool-btn" data-node-edit="${escapeHtml(node.id)}">编辑</button>
              ${!isLast ? `<button type="button" class="node-tool-btn" data-node-sl="${escapeHtml(node.id)}" title="回档到此节点并还原当时状态快照">SL 分支回档</button>` : ''}
            </div>

            <div class="node-toolbar-right">
              ${auxBadge}
              ${!isOpening ? `
                <button type="button" class="node-tool-btn" data-node-resettled="${escapeHtml(node.id)}" ${isAuxThis ? 'disabled' : ''} title="使用副 API 重新结算本回合状态">重新结算</button>
              ` : ''}
            </div>
          </div>
        ` : ''}
      </div>
    </article>
  `;
}
