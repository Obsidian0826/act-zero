// ============================================================================
// 第零幕 (ActZero) - 独立档案页 & 游玩页右侧档案抽屉
// 当前存档状态栏、行囊（点击挂载使用）、NPC 列表、记忆事件轴（点击跳转正文）
// 全部数据均支持「上帝模式」直接手动增删改，并同步更新节点快照
// ============================================================================

import { db } from '../db.js';
import {
  appState,
  emit,
  loadActiveSave,
  getLastActiveSaveId,
  mountItem,
  getMountedCount,
  reconcileMountedItemsWithInventory,
  notifySaveMutated
} from '../state.js';
import { getBranchNodes, getBranchMemories } from '../prompt.js';
import { consolidateMemoryManually, createSnapshotFromSave } from '../engine.js';
import { uid, escapeHtml, formatDateTime } from '../utils.js';

let currentArchiveTab = 'status';
let showOtherBranchMemories = false;

/**
 * 渲染独立全屏位面档案页
 * @param {HTMLElement} container
 * @param {Object} ctx
 */
export async function renderArchivesView(container, ctx) {
  if (ctx.params?.tab) {
    currentArchiveTab = ctx.params.tab;
  }

  if (!appState.currentSave) {
    const lastId = getLastActiveSaveId();
    if (lastId) {
      await loadActiveSave(lastId);
    }
  }

  const curSave = appState.currentSave;
  const curWorld = appState.currentWorld;

  ctx.setTopbar({
    title: '位面档案',
    subtitle: curSave ? `${curWorld?.name || '未知位面'} · ${curSave.name}` : '未加载存档',
    showBack: false,
    actionsHtml: curSave ? `<a href="#/play/${encodeURIComponent(curSave.id)}" class="btn btn-primary btn-xs">返回游玩</a>` : ''
  });

  await renderArchiveShell(container, ctx, false);
}

/**
 * 渲染游玩页右侧滑出档案抽屉内容
 * @param {HTMLElement} container
 * @param {Object} ctx
 */
export async function renderArchiveDrawerContent(container, ctx) {
  if (ctx.params?.tab) {
    currentArchiveTab = ctx.params.tab;
  }
  await renderArchiveShell(container, ctx, true);
}

/**
 * 将上帝模式改动持久化到 saves 表，并同步写回当前活跃节点的 stateSnapshot
 */
async function commitSaveGodMode(save) {
  save.updatedAt = Date.now();
  await db.put('saves', save);

  if (save.activeNodeId) {
    const activeNode = appState.currentNodes.find((n) => n.id === save.activeNodeId);
    if (activeNode) {
      activeNode.stateSnapshot = createSnapshotFromSave(save);
      await db.put('nodes', activeNode);
    }
  }

  reconcileMountedItemsWithInventory();
  notifySaveMutated();
}

/**
 * 档案核心容器渲染器（全屏与抽屉共享）
 */
async function renderArchiveShell(container, ctx, isDrawer) {
  const save = appState.currentSave;
  const world = appState.currentWorld;

  if (!save) {
    container.innerHTML = `
      <div class="${isDrawer ? '' : 'page-container'}">
        <div class="empty-state">
          <p class="empty-state-title">尚未加载任何存档</p>
          <p class="empty-state-desc">进入任意快穿位面并开启存档后，即可在此查看与编辑实时状态、行囊、NPC 与事件轴。</p>
          <a href="#/hub" class="btn btn-primary btn-sm">返回快穿大厅</a>
        </div>
      </div>
    `;
    return;
  }

  const branchNodes = getBranchNodes(appState.currentNodes, save.activeNodeId);
  const branchMemories = getBranchMemories(appState.currentMemories, branchNodes);

  const tabs = [
    { key: 'status', label: '状态栏' },
    { key: 'inventory', label: `行囊 (${(save.inventory || []).length})` },
    { key: 'npcs', label: `NPC (${(save.npcs || []).length})` },
    { key: 'memories', label: `记忆轴 (${branchMemories.length})` }
  ];

  const wrapClass = isDrawer ? 'stack' : 'page-container stack';

  container.innerHTML = `
    <div class="${wrapClass}">
      <div class="tabs" role="tablist">
        ${tabs.map((t) => `
          <button type="button" class="tab-btn ${currentArchiveTab === t.key ? 'active' : ''}" data-arc-tab="${t.key}">
            ${escapeHtml(t.label)}
          </button>
        `).join('')}
      </div>
      <div id="archive-tab-body"></div>
    </div>
  `;

  container.querySelectorAll('[data-arc-tab]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      currentArchiveTab = btn.getAttribute('data-arc-tab') || 'status';
      await renderArchiveShell(container, ctx, isDrawer);
    });
  });

  const bodyEl = container.querySelector('#archive-tab-body');
  const rerender = () => renderArchiveShell(container, ctx, isDrawer);

  if (currentArchiveTab === 'inventory') {
    renderInventoryTab(bodyEl, ctx, save, isDrawer, rerender);
  } else if (currentArchiveTab === 'npcs') {
    renderNpcsTab(bodyEl, ctx, save, rerender);
  } else if (currentArchiveTab === 'memories') {
    renderMemoriesTab(bodyEl, ctx, save, branchNodes, branchMemories, isDrawer, rerender);
  } else {
    renderStatusTab(bodyEl, ctx, save, world, rerender);
  }
}

/* ============================================================================
   Tab 1: 状态栏（HUD / 任务 / 身份快照 / 数值上帝模式）
   ============================================================================ */

function renderStatusTab(bodyEl, ctx, save, world, rerender) {
  const hud = save.hud || { time: '', location: '', present: [] };
  const snap = save.identitySnapshot || {};
  const stats = save.stats && typeof save.stats === 'object' ? save.stats : {};

  const labelMap = new Map();
  if (world && Array.isArray(world.statSchema)) {
    world.statSchema.forEach((s) => {
      if (s && s.key) labelMap.set(s.key, s.label || s.key);
    });
  }
  const statEntries = Object.entries(stats);

  bodyEl.innerHTML = `
    <div class="stack">
      <!-- 环境 HUD 上帝模式 -->
      <section class="card stack-sm">
        <div class="row-between">
          <h3 class="card-title">当前环境 HUD</h3>
          <button type="button" class="btn btn-secondary btn-xs" id="btn-edit-hud">上帝模式编辑</button>
        </div>
        <div class="text-sm text-secondary"><strong>时间：</strong>${escapeHtml(hud.time || '未记录')}</div>
        <div class="text-sm text-secondary"><strong>地点：</strong>${escapeHtml(hud.location || '未记录')}</div>
        <div class="text-sm text-secondary">
          <strong>在场人物：</strong>${escapeHtml((hud.present || []).length > 0 ? hud.present.join('、') : '暂无')}
        </div>
      </section>

      <!-- 宿主数值面板 -->
      <section class="card stack">
        <div class="row-between">
          <h3 class="card-title">宿主当前数值</h3>
          <button type="button" class="btn btn-primary btn-xs" id="btn-add-stat">+ 新增数值</button>
        </div>

        ${statEntries.length === 0 ? `
          <div class="text-sm text-muted">暂无数值记录，点击右上角可手动添加。</div>
        ` : `
          <div class="stat-grid">
            ${statEntries.map(([key, val]) => `
              <div class="stat-box">
                <div class="row-between">
                  <span class="stat-label truncate" title="${escapeHtml(key)}">${escapeHtml(labelMap.get(key) || key)}</span>
                  <button type="button" class="btn-icon btn-icon-sm text-muted" style="width:22px;height:22px;" data-edit-stat="${escapeHtml(key)}" title="编辑或删除">✎</button>
                </div>
                <span class="stat-value">${escapeHtml(String(val))}</span>
                <div class="row gap-xs">
                  <button type="button" class="btn btn-secondary btn-xs flex-1" data-stat-step="${escapeHtml(key)}" data-step="-5">-5</button>
                  <button type="button" class="btn btn-secondary btn-xs flex-1" data-stat-step="${escapeHtml(key)}" data-step="5">+5</button>
                </div>
              </div>
            `).join('')}
          </div>
        `}
      </section>

      <!-- 位面模式、主线与身份快照 -->
      <section class="card stack-sm">
        <div class="row-between">
          <h3 class="card-title">身份与任务档案</h3>
          <button type="button" class="btn btn-secondary btn-xs" id="btn-edit-task-id">编辑</button>
        </div>
        <div class="row gap-xs wrap">
          <span class="badge badge-accent">${save.playMode === 'task' ? '任务模式' : '自由探索'}</span>
          <span class="badge">${save.mode === 'multi' ? '多人同行' : '单人独行'}</span>
        </div>
        <div class="text-sm text-secondary">
          <strong>宿主本体：</strong>${escapeHtml(snap.hostName || '宿主')}${snap.hostTitle ? ` · ${escapeHtml(snap.hostTitle)}` : ''}
        </div>
        ${snap.disguiseName ? `
          <div class="text-sm text-secondary">
            <strong>位面马甲：</strong>${escapeHtml(snap.disguiseName)}${snap.disguiseTitle ? ` · ${escapeHtml(snap.disguiseTitle)}` : ''}
          </div>
        ` : ''}
        ${save.mainTask ? `<div class="text-sm text-secondary"><strong>主线任务：</strong>${escapeHtml(save.mainTask)}</div>` : ''}
        ${save.originalEnding ? `<div class="text-sm text-secondary"><strong>原定结局：</strong>${escapeHtml(save.originalEnding)}</div>` : ''}
      </section>
    </div>
  `;

  // HUD 编辑弹窗
  bodyEl.querySelector('#btn-edit-hud')?.addEventListener('click', () => {
    ctx.openModal({
      title: '上帝模式 · 编辑环境 HUD',
      bodyHtml: `
        <div class="stack">
          <div class="field">
            <label class="field-label" for="gm-hud-time">当前时间</label>
            <input type="text" id="gm-hud-time" class="input" value="${escapeHtml(hud.time || '')}" />
          </div>
          <div class="field">
            <label class="field-label" for="gm-hud-loc">当前地点</label>
            <input type="text" id="gm-hud-loc" class="input" value="${escapeHtml(hud.location || '')}" />
          </div>
          <div class="field">
            <label class="field-label" for="gm-hud-present">在场人物（逗号或顿号分隔）</label>
            <input type="text" id="gm-hud-present" class="input" value="${escapeHtml((hud.present || []).join('、'))}" />
          </div>
        </div>
      `,
      footerHtml: `
        <button type="button" class="btn btn-secondary btn-sm" data-modal-close>取消</button>
        <button type="button" class="btn btn-primary btn-sm" id="btn-gm-hud-save">保存</button>
      `,
      onMount: (dialog) => {
        dialog.querySelector('#btn-gm-hud-save').addEventListener('click', async () => {
          save.hud = {
            time: dialog.querySelector('#gm-hud-time').value.trim(),
            location: dialog.querySelector('#gm-hud-loc').value.trim(),
            present: dialog.querySelector('#gm-hud-present').value
              .split(/[,，、\n]+/)
              .map((s) => s.trim())
              .filter(Boolean)
          };
          await commitSaveGodMode(save);
          ctx.closeModal();
          ctx.toast('环境 HUD 已更新', 'success', 1400);
          await rerender();
        });
      }
    });
  });

  // 快捷步进加减数值
  bodyEl.querySelectorAll('[data-stat-step]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const key = btn.getAttribute('data-stat-step');
      const step = Number(btn.getAttribute('data-step')) || 0;
      if (!key) return;
      const cur = Number(save.stats[key]) || 0;
      save.stats[key] = Number((cur + step).toFixed(2));
      await commitSaveGodMode(save);
      await rerender();
    });
  });

  // 新增或编辑单个数值
  const openStatModal = (existingKey) => {
    const isEdit = Boolean(existingKey);
    const curVal = isEdit ? save.stats[existingKey] : 0;
    ctx.openModal({
      title: isEdit ? `编辑数值：${labelMap.get(existingKey) || existingKey}` : '新增数值项',
      bodyHtml: `
        <div class="stack">
          <div class="field">
            <label class="field-label" for="gm-stat-key">属性键名 *</label>
            <input type="text" id="gm-stat-key" class="input text-mono" value="${escapeHtml(existingKey || '')}" ${isEdit ? 'readonly' : ''} placeholder="例如：sanity / 气运 / 积分" />
          </div>
          <div class="field">
            <label class="field-label" for="gm-stat-val">当前数值</label>
            <input type="number" step="any" id="gm-stat-val" class="input text-mono" value="${escapeHtml(String(curVal ?? 0))}" />
          </div>
        </div>
      `,
      footerHtml: `
        ${isEdit ? '<button type="button" class="btn btn-danger btn-sm" id="btn-gm-stat-del" style="margin-right:auto;">删除此项</button>' : ''}
        <button type="button" class="btn btn-secondary btn-sm" data-modal-close>取消</button>
        <button type="button" class="btn btn-primary btn-sm" id="btn-gm-stat-save">保存</button>
      `,
      onMount: (dialog) => {
        dialog.querySelector('#btn-gm-stat-save').addEventListener('click', async () => {
          const key = dialog.querySelector('#gm-stat-key').value.trim();
          const val = Number(dialog.querySelector('#gm-stat-val').value);
          if (!key) {
            ctx.toast('属性键名不能为空', 'warning');
            return;
          }
          if (!save.stats || typeof save.stats !== 'object') save.stats = {};
          save.stats[key] = Number.isFinite(val) ? val : 0;
          await commitSaveGodMode(save);
          ctx.closeModal();
          await rerender();
        });

        dialog.querySelector('#btn-gm-stat-del')?.addEventListener('click', async () => {
          delete save.stats[existingKey];
          await commitSaveGodMode(save);
          ctx.closeModal();
          ctx.toast(`已移除数值项 ${existingKey}`, 'info', 1400);
          await rerender();
        });
      }
    });
  };

  bodyEl.querySelector('#btn-add-stat')?.addEventListener('click', () => openStatModal(''));
  bodyEl.querySelectorAll('[data-edit-stat]').forEach((btn) => {
    btn.addEventListener('click', () => openStatModal(btn.getAttribute('data-edit-stat')));
  });

  // 任务与身份快照编辑
  bodyEl.querySelector('#btn-edit-task-id')?.addEventListener('click', () => {
    ctx.openModal({
      title: '上帝模式 · 编辑任务与身份快照',
      bodyHtml: `
        <div class="stack">
          <div class="field">
            <label class="field-label" for="gm-playmode">剧情模式</label>
            <select id="gm-playmode" class="select">
              <option value="task" ${save.playMode === 'task' ? 'selected' : ''}>任务模式</option>
              <option value="free" ${save.playMode === 'free' ? 'selected' : ''}>自由探索模式</option>
            </select>
          </div>
          <div class="field">
            <label class="field-label" for="gm-main-task">核心主线任务</label>
            <input type="text" id="gm-main-task" class="input" value="${escapeHtml(save.mainTask || '')}" />
          </div>
          <div class="field">
            <label class="field-label" for="gm-orig-end">原定结局</label>
            <input type="text" id="gm-orig-end" class="input" value="${escapeHtml(save.originalEnding || '')}" />
          </div>
          <div class="grid-2">
            <div class="field">
              <label class="field-label" for="gm-host-name">宿主本体名</label>
              <input type="text" id="gm-host-name" class="input" value="${escapeHtml(snap.hostName || '')}" />
            </div>
            <div class="field">
              <label class="field-label" for="gm-disguise-name">位面马甲名（可选）</label>
              <input type="text" id="gm-disguise-name" class="input" value="${escapeHtml(snap.disguiseName || '')}" />
            </div>
          </div>
          <div class="field">
            <label class="field-label" for="gm-disguise-desc">马甲 / 当前身份补充设定</label>
            <textarea id="gm-disguise-desc" class="textarea" rows="3">${escapeHtml(snap.disguiseDesc || '')}</textarea>
          </div>
        </div>
      `,
      footerHtml: `
        <button type="button" class="btn btn-secondary btn-sm" data-modal-close>取消</button>
        <button type="button" class="btn btn-primary btn-sm" id="btn-gm-task-save">保存</button>
      `,
      onMount: (dialog) => {
        dialog.querySelector('#btn-gm-task-save').addEventListener('click', async () => {
          save.playMode = dialog.querySelector('#gm-playmode').value === 'free' ? 'free' : 'task';
          save.mainTask = dialog.querySelector('#gm-main-task').value.trim();
          save.originalEnding = dialog.querySelector('#gm-orig-end').value.trim();
          save.identitySnapshot = Object.assign({}, save.identitySnapshot || {}, {
            hostName: dialog.querySelector('#gm-host-name').value.trim() || '宿主',
            disguiseName: dialog.querySelector('#gm-disguise-name').value.trim(),
            disguiseDesc: dialog.querySelector('#gm-disguise-desc').value.trim()
          });
          await commitSaveGodMode(save);
          ctx.closeModal();
          ctx.toast('任务与身份已保存', 'success', 1400);
          await rerender();
        });
      }
    });
  });
}

/* ============================================================================
   Tab 2: 当前行囊（点击「使用」挂载至游玩页输入栏胶囊 + 上帝模式编辑）
   ============================================================================ */

function renderInventoryTab(bodyEl, ctx, save, isDrawer, rerender) {
  const inventory = Array.isArray(save.inventory) ? save.inventory : [];
  const typeMeta = {
    consumable: { label: '消耗品', cls: 'badge-warning' },
    key: { label: '关键道具', cls: 'badge-accent' },
    passive: { label: '被动效果', cls: 'badge-info' }
  };

  bodyEl.innerHTML = `
    <div class="stack">
      <div class="row-between wrap">
        <span class="text-xs text-muted">点击「使用」会将道具挂载到输入栏上方胶囊，发送瞬间执行前端硬扣并注入系统介入指令。</span>
        <button type="button" class="btn btn-primary btn-xs" id="btn-gm-add-item">+ 新增道具</button>
      </div>

      ${inventory.length === 0 ? `
        <div class="empty-state" style="padding: 26px;">
          <p class="empty-state-title">当前行囊空空如也</p>
          <p class="empty-state-desc">剧情中获得的道具会由副 API 自动入库，你也可以点击「+ 新增道具」手动发放。</p>
        </div>
      ` : `
        <div class="stack-sm">
          ${inventory.map((item) => {
            const tm = typeMeta[item.type] || typeMeta.consumable;
            const mountedQty = getMountedCount(item.id);
            return `
              <div class="card stack-sm" style="padding: 13px 14px;">
                <div class="row-between wrap">
                  <div class="row gap-xs wrap">
                    <strong>${escapeHtml(item.name)}</strong>
                    <span class="badge ${tm.cls}">${tm.label}</span>
                    ${item.type === 'consumable' ? `<span class="badge text-mono">×${escapeHtml(String(item.count ?? 1))}</span>` : ''}
                    ${mountedQty > 0 ? `<span class="badge badge-success">已挂载 ${mountedQty}</span>` : ''}
                  </div>
                  <div class="row gap-xs">
                    <button type="button" class="btn btn-primary btn-xs" data-use-item="${escapeHtml(item.id)}">使用</button>
                    <button type="button" class="btn btn-secondary btn-xs" data-edit-item="${escapeHtml(item.id)}">编辑</button>
                    <button type="button" class="btn btn-danger btn-xs" data-del-item="${escapeHtml(item.id)}">删</button>
                  </div>
                </div>
                <p class="text-sm text-secondary" style="margin: 0;">${escapeHtml(item.desc || '暂无效果说明')}</p>
              </div>
            `;
          }).join('')}
        </div>
      `}
    </div>
  `;

  bodyEl.querySelector('#btn-gm-add-item')?.addEventListener('click', () => {
    openItemModal(ctx, save, null, rerender);
  });

  bodyEl.querySelectorAll('[data-use-item]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-use-item');
      const target = inventory.find((it) => it.id === id);
      if (!target) return;
      const res = mountItem(target);
      ctx.toast(res.message, res.ok ? 'success' : 'warning', 1600);
      if (res.ok && !isDrawer) {
        ctx.navigate(`#/play/${save.id}`);
        return;
      }
      await rerender();
    });
  });

  bodyEl.querySelectorAll('[data-edit-item]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = inventory.find((it) => it.id === btn.getAttribute('data-edit-item'));
      if (target) openItemModal(ctx, save, target, rerender);
    });
  });

  bodyEl.querySelectorAll('[data-del-item]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-del-item');
      save.inventory = inventory.filter((it) => it.id !== id);
      await commitSaveGodMode(save);
      ctx.toast('已移除道具', 'info', 1300);
      await rerender();
    });
  });
}

function openItemModal(ctx, save, existing, rerender) {
  ctx.openModal({
    title: existing ? '上帝模式 · 编辑道具' : '上帝模式 · 新增道具',
    bodyHtml: `
      <div class="stack">
        <div class="field">
          <label class="field-label" for="it-name">道具名称 *</label>
          <input type="text" id="it-name" class="input" value="${escapeHtml(existing?.name || '')}" placeholder="例如：银质怀表 / 镇定药剂" />
        </div>
        <div class="grid-2">
          <div class="field">
            <label class="field-label" for="it-type">道具类型</label>
            <select id="it-type" class="select">
              <option value="consumable" ${(!existing || existing.type === 'consumable') ? 'selected' : ''}>消耗品 (consumable)</option>
              <option value="key" ${existing?.type === 'key' ? 'selected' : ''}>关键道具 (key)</option>
              <option value="passive" ${existing?.type === 'passive' ? 'selected' : ''}>被动道具 (passive)</option>
            </select>
          </div>
          <div class="field">
            <label class="field-label" for="it-count">数量</label>
            <input type="number" min="1" id="it-count" class="input text-mono" value="${escapeHtml(String(existing?.count ?? 1))}" />
          </div>
        </div>
        <div class="field">
          <label class="field-label" for="it-desc">效果与剧情用途说明</label>
          <textarea id="it-desc" class="textarea" rows="3" placeholder="该说明会在使用时直接注入主 API 的系统介入指令中...">${escapeHtml(existing?.desc || '')}</textarea>
        </div>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary btn-sm" data-modal-close>取消</button>
      <button type="button" class="btn btn-primary btn-sm" id="btn-save-item">保存</button>
    `,
    onMount: (dialog) => {
      dialog.querySelector('#btn-save-item').addEventListener('click', async () => {
        const name = dialog.querySelector('#it-name').value.trim();
        if (!name) {
          ctx.toast('请填写道具名称', 'warning');
          return;
        }
        const type = dialog.querySelector('#it-type').value;
        const countNum = Math.max(1, Number(dialog.querySelector('#it-count').value) || 1);
        const desc = dialog.querySelector('#it-desc').value.trim();

        if (!Array.isArray(save.inventory)) save.inventory = [];
        if (existing) {
          existing.name = name;
          existing.type = type;
          existing.count = type === 'consumable' ? countNum : 1;
          existing.desc = desc;
          existing.active = type === 'passive';
        } else {
          save.inventory.push({
            id: uid('item'),
            name,
            type,
            count: type === 'consumable' ? countNum : 1,
            desc,
            active: type === 'passive'
          });
        }
        await commitSaveGodMode(save);
        ctx.closeModal();
        ctx.toast('行囊已更新', 'success', 1400);
        await rerender();
      });
    }
  });
}

/* ============================================================================
   Tab 3: NPC 人物列表（上帝模式增删改）
   ============================================================================ */

function renderNpcsTab(bodyEl, ctx, save, rerender) {
  const npcs = Array.isArray(save.npcs) ? save.npcs : [];

  bodyEl.innerHTML = `
    <div class="stack">
      <div class="row-between wrap">
        <span class="text-xs text-muted">副 API 会自动收录新登场人物与关系变动，也可随时以「上帝模式」修正。</span>
        <button type="button" class="btn btn-primary btn-xs" id="btn-gm-add-npc">+ 新增 NPC</button>
      </div>

      ${npcs.length === 0 ? `
        <div class="empty-state" style="padding: 26px;">
          <p class="empty-state-title">暂无位面人物档案</p>
          <p class="empty-state-desc">剧情中出现关键人物后会自动归档于此。</p>
        </div>
      ` : `
        <div class="stack-sm">
          ${npcs.map((npc, idx) => {
            const statTags = Object.entries(npc.stats || {})
              .map(([k, v]) => `<span class="badge badge-accent text-mono">${escapeHtml(k)}: ${escapeHtml(String(v))}</span>`)
              .join('');
            const imps = Array.isArray(npc.impressions) ? npc.impressions : [];
            return `
              <div class="card stack-sm" style="padding: 13px 14px;">
                <div class="row-between wrap">
                  <div class="row gap-xs wrap">
                    <strong>${escapeHtml(npc.name)}</strong>
                    <span class="badge ${npc.tier === 'main' ? 'badge-accent' : ''}">${npc.tier === 'main' ? '主要角色' : '普通角色'}</span>
                    ${npc.role ? `<span class="text-xs text-muted">${escapeHtml(npc.role)}</span>` : ''}
                  </div>
                  <div class="row gap-xs">
                    <button type="button" class="btn btn-secondary btn-xs" data-edit-snpc="${idx}">编辑</button>
                    <button type="button" class="btn btn-danger btn-xs" data-del-snpc="${idx}">删</button>
                  </div>
                </div>
                ${npc.desc ? `<p class="text-sm text-secondary" style="margin: 0;">${escapeHtml(npc.desc)}</p>` : ''}
                ${npc.appearanceTags ? `<div class="text-xs text-muted">外貌：${escapeHtml(npc.appearanceTags)}</div>` : ''}
                ${statTags ? `<div class="row gap-xs wrap">${statTags}</div>` : ''}
                ${imps.length > 0 ? `
                  <div class="text-xs text-secondary" style="padding-top: 4px; border-top: 1px dashed var(--border-subtle);">
                    <strong>印象记录：</strong>${escapeHtml(imps.join(' ｜ '))}
                  </div>
                ` : ''}
              </div>
            `;
          }).join('')}
        </div>
      `}
    </div>
  `;

  bodyEl.querySelector('#btn-gm-add-npc')?.addEventListener('click', () => {
    openSaveNpcModal(ctx, save, -1, rerender);
  });

  bodyEl.querySelectorAll('[data-edit-snpc]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openSaveNpcModal(ctx, save, Number(btn.getAttribute('data-edit-snpc')), rerender);
    });
  });

  bodyEl.querySelectorAll('[data-del-snpc]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.getAttribute('data-del-snpc'));
      save.npcs.splice(idx, 1);
      await commitSaveGodMode(save);
      ctx.toast('已删除 NPC 档案', 'info', 1300);
      await rerender();
    });
  });
}

function openSaveNpcModal(ctx, save, index, rerender) {
  const existing = index >= 0 ? save.npcs[index] : null;
  const statsStr = existing && existing.stats
    ? Object.entries(existing.stats).map(([k, v]) => `${k}:${v}`).join(', ')
    : '好感:0';
  const impStr = Array.isArray(existing?.impressions) ? existing.impressions.join('\n') : '';

  ctx.openModal({
    title: existing ? '上帝模式 · 编辑 NPC' : '上帝模式 · 新增 NPC',
    bodyHtml: `
      <div class="stack">
        <div class="grid-2">
          <div class="field">
            <label class="field-label" for="snpc-name">姓名 *</label>
            <input type="text" id="snpc-name" class="input" value="${escapeHtml(existing?.name || '')}" />
          </div>
          <div class="field">
            <label class="field-label" for="snpc-role">身份 / 称谓</label>
            <input type="text" id="snpc-role" class="input" value="${escapeHtml(existing?.role || '')}" />
          </div>
        </div>
        <div class="grid-2">
          <div class="field">
            <label class="field-label" for="snpc-tier">角色层级</label>
            <select id="snpc-tier" class="select">
              <option value="main" ${existing?.tier === 'main' ? 'selected' : ''}>主要角色 (main)</option>
              <option value="normal" ${existing?.tier !== 'main' ? 'selected' : ''}>普通角色 (normal)</option>
            </select>
          </div>
          <div class="field">
            <label class="field-label" for="snpc-stats">关系数值（键:值，逗号分隔）</label>
            <input type="text" id="snpc-stats" class="input" value="${escapeHtml(statsStr)}" />
          </div>
        </div>
        <div class="field">
          <label class="field-label" for="snpc-app">外貌特征标签</label>
          <input type="text" id="snpc-app" class="input" value="${escapeHtml(existing?.appearanceTags || '')}" />
        </div>
        <div class="field">
          <label class="field-label" for="snpc-desc">人物简介</label>
          <textarea id="snpc-desc" class="textarea" rows="3">${escapeHtml(existing?.desc || '')}</textarea>
        </div>
        <div class="field">
          <label class="field-label" for="snpc-imps">对宿主印象记录（每行一条）</label>
          <textarea id="snpc-imps" class="textarea" rows="3">${escapeHtml(impStr)}</textarea>
        </div>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary btn-sm" data-modal-close>取消</button>
      <button type="button" class="btn btn-primary btn-sm" id="btn-save-snpc">保存</button>
    `,
    onMount: (dialog) => {
      dialog.querySelector('#btn-save-snpc').addEventListener('click', async () => {
        const name = dialog.querySelector('#snpc-name').value.trim();
        if (!name) {
          ctx.toast('请填写人物姓名', 'warning');
          return;
        }
        const statsObj = {};
        dialog.querySelector('#snpc-stats').value.split(/[,，]+/).forEach((pair) => {
          const [k, v] = pair.split(/[:：]/).map((s) => (s || '').trim());
          if (!k) return;
          const num = Number(v);
          statsObj[k] = Number.isFinite(num) ? num : (v || 0);
        });
        const impressions = dialog.querySelector('#snpc-imps').value
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean);

        const record = {
          globalId: existing?.globalId || uid('npc_g'),
          worldId: save.worldId,
          saveId: save.id,
          name,
          role: dialog.querySelector('#snpc-role').value.trim() || '位面人物',
          tier: dialog.querySelector('#snpc-tier').value === 'main' ? 'main' : 'normal',
          desc: dialog.querySelector('#snpc-desc').value.trim(),
          stats: statsObj,
          impressions,
          appearanceTags: dialog.querySelector('#snpc-app').value.trim()
        };

        if (!Array.isArray(save.npcs)) save.npcs = [];
        if (index >= 0) {
          save.npcs[index] = record;
        } else {
          save.npcs.push(record);
        }
        await commitSaveGodMode(save);
        ctx.closeModal();
        ctx.toast('NPC 档案已保存', 'success', 1400);
        await rerender();
      });
    }
  });
}

/* ============================================================================
   Tab 4: 记忆与剧情事件轴（点击跳转正文 + AI 整理记忆 + 手动编辑）
   ============================================================================ */

function renderMemoriesTab(bodyEl, ctx, save, branchNodes, branchMemories, isDrawer, rerender) {
  const branchNodeIdSet = new Set(branchNodes.map((n) => n.id));
  const otherBranchCount = Math.max(0, (appState.currentMemories || []).length - branchMemories.length);
  const displayList = showOtherBranchMemories
    ? [...(appState.currentMemories || [])].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
    : branchMemories;

  bodyEl.innerHTML = `
    <div class="stack">
      <div class="row-between wrap">
        <span class="text-xs text-muted">每推进 5 轮自动归纳，或随时手动整理。点击记忆条目可直达对应正文节点。</span>
        <div class="row gap-xs wrap">
          <button type="button" class="btn btn-secondary btn-xs" id="btn-ai-consolidate" ${appState.isAuxRunning ? 'disabled' : ''}>
            ${appState.isAuxRunning ? '整理中...' : 'AI 整理记忆'}
          </button>
          <button type="button" class="btn btn-primary btn-xs" id="btn-gm-add-mem">+ 手动新增</button>
        </div>
      </div>

      ${otherBranchCount > 0 ? `
        <div class="row-between text-xs text-muted" style="padding: 6px 10px; border-radius: var(--radius-xs); background: var(--bg-surface-2);">
          <span>SL 回档已自动隐藏 ${otherBranchCount} 条来自其它/未来分支的记忆</span>
          <button type="button" class="btn btn-ghost btn-xs" id="btn-toggle-other-mem">
            ${showOtherBranchMemories ? '仅看当前分支' : '显示全部'}
          </button>
        </div>
      ` : ''}

      ${displayList.length === 0 ? `
        <div class="empty-state" style="padding: 26px;">
          <p class="empty-state-title">当前分支还没有归档记忆</p>
          <p class="empty-state-desc">剧情推进满 5 轮将自动生成事件记忆，也可点击上方「AI 整理记忆」立即提炼。</p>
        </div>
      ` : `
        <div class="timeline">
          ${displayList.map((mem) => {
            const inBranch = !mem.nodeId || branchNodeIdSet.has(mem.nodeId);
            const canJump = Boolean(mem.nodeId && branchNodeIdSet.has(mem.nodeId));
            return `
              <div class="timeline-item stack-sm" style="${inBranch ? '' : 'opacity: 0.6;'}">
                <div class="row-between wrap">
                  <div class="row gap-xs wrap">
                    <strong>${escapeHtml(mem.title || '剧情记忆')}</strong>
                    ${!inBranch ? '<span class="badge badge-warning">非当前分支</span>' : ''}
                  </div>
                  <span class="card-meta">${escapeHtml(formatDateTime(mem.createdAt))}</span>
                </div>

                <p class="text-sm text-secondary" style="margin: 0; white-space: pre-wrap;">${escapeHtml(mem.summary || '')}</p>

                <div class="row gap-xs wrap">
                  ${(mem.characters || []).map((c) => `<span class="badge badge-info">${escapeHtml(c)}</span>`).join('')}
                  ${(mem.keywords || []).map((k) => `<span class="badge">#${escapeHtml(k)}</span>`).join('')}
                </div>

                <div class="row-between wrap" style="padding-top: 6px; border-top: 1px solid var(--border-subtle);">
                  <div>
                    ${canJump ? `<button type="button" class="btn btn-ghost btn-xs text-accent" data-jump-node="${escapeHtml(mem.nodeId)}">↗ 跳转至正文节点</button>` : '<span class="text-xs text-muted">全局记忆</span>'}
                  </div>
                  <div class="row gap-xs">
                    <button type="button" class="btn btn-secondary btn-xs" data-edit-mem="${escapeHtml(mem.id)}">编辑</button>
                    <button type="button" class="btn btn-danger btn-xs" data-del-mem="${escapeHtml(mem.id)}">删</button>
                  </div>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `}
    </div>
  `;

  bodyEl.querySelector('#btn-ai-consolidate')?.addEventListener('click', async () => {
    await consolidateMemoryManually();
    await rerender();
  });

  bodyEl.querySelector('#btn-gm-add-mem')?.addEventListener('click', () => {
    openMemoryModal(ctx, save, null, rerender);
  });

  bodyEl.querySelector('#btn-toggle-other-mem')?.addEventListener('click', async () => {
    showOtherBranchMemories = !showOtherBranchMemories;
    await rerender();
  });

  bodyEl.querySelectorAll('[data-jump-node]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nodeId = btn.getAttribute('data-jump-node');
      if (!nodeId) return;
      if (isDrawer) {
        ctx.closeArchiveDrawer();
        emit('play:scrollToNode', nodeId);
      } else {
        appState.pendingScrollNodeId = nodeId;
        ctx.navigate(`#/play/${save.id}`);
      }
    });
  });

  bodyEl.querySelectorAll('[data-edit-mem]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = (appState.currentMemories || []).find((m) => m.id === btn.getAttribute('data-edit-mem'));
      if (target) openMemoryModal(ctx, save, target, rerender);
    });
  });

  bodyEl.querySelectorAll('[data-del-mem]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-del-mem');
      await db.delete('memories', id);
      appState.currentMemories = (appState.currentMemories || []).filter((m) => m.id !== id);
      notifySaveMutated();
      ctx.toast('已删除记忆条目', 'info', 1300);
      await rerender();
    });
  });
}

function openMemoryModal(ctx, save, existing, rerender) {
  ctx.openModal({
    title: existing ? '上帝模式 · 编辑记忆条目' : '上帝模式 · 新增记忆条目',
    bodyHtml: `
      <div class="stack">
        <div class="field">
          <label class="field-label" for="mem-title">事件标题 *</label>
          <input type="text" id="mem-title" class="input" value="${escapeHtml(existing?.title || '')}" placeholder="例如：雨夜密谈达成同盟" />
        </div>
        <div class="field">
          <label class="field-label" for="mem-summary">剧情摘要 *</label>
          <textarea id="mem-summary" class="textarea" rows="4">${escapeHtml(existing?.summary || '')}</textarea>
        </div>
        <div class="grid-2">
          <div class="field">
            <label class="field-label" for="mem-keywords">召回关键词（逗号分隔）</label>
            <input type="text" id="mem-keywords" class="input" value="${escapeHtml((existing?.keywords || []).join(', '))}" placeholder="密室, 契约, 钥匙" />
          </div>
          <div class="field">
            <label class="field-label" for="mem-chars">涉及人物（逗号分隔）</label>
            <input type="text" id="mem-chars" class="input" value="${escapeHtml((existing?.characters || []).join(', '))}" placeholder="沈砚, 林管家" />
          </div>
        </div>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary btn-sm" data-modal-close>取消</button>
      <button type="button" class="btn btn-primary btn-sm" id="btn-save-mem">保存记忆</button>
    `,
    onMount: (dialog) => {
      dialog.querySelector('#btn-save-mem').addEventListener('click', async () => {
        const title = dialog.querySelector('#mem-title').value.trim();
        const summary = dialog.querySelector('#mem-summary').value.trim();
        if (!title || !summary) {
          ctx.toast('标题与摘要均不能为空', 'warning');
          return;
        }
        const splitList = (val) => val.split(/[,，、\n]+/).map((s) => s.trim()).filter(Boolean);
        const record = {
          id: existing?.id || uid('mem'),
          saveId: save.id,
          nodeId: existing ? existing.nodeId : (save.activeNodeId || null),
          title,
          summary,
          keywords: splitList(dialog.querySelector('#mem-keywords').value),
          characters: splitList(dialog.querySelector('#mem-chars').value),
          embedding: existing?.embedding || null,
          embeddingModel: existing?.embeddingModel || null,
          createdAt: existing?.createdAt || Date.now()
        };

        await db.put('memories', record);
        const idx = appState.currentMemories.findIndex((m) => m.id === record.id);
        if (idx >= 0) {
          appState.currentMemories[idx] = record;
        } else {
          appState.currentMemories.push(record);
        }
        notifySaveMutated();
        ctx.closeModal();
        ctx.toast('记忆条目已保存', 'success', 1400);
        await rerender();
      });
    }
  });
}
