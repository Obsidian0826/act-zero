// ============================================================================
// 第零幕 (ActZero) - 单世界管理页
// 绑定世界书、多开场白配置、初始 NPC、新建/管理存档（单人/多人、任务/自由）
// ============================================================================

import { db } from '../db.js';
import { appState, loadActiveSave } from '../state.js';
import { createOpeningNodeForSave } from '../engine.js';
import { uid, deepClone, escapeHtml, formatTime } from '../utils.js';

let activeSubTab = 'saves';

/**
 * 渲染单世界管理页
 * @param {HTMLElement} container
 * @param {Object} ctx
 */
export async function renderWorldView(container, ctx) {
  const worldId = ctx.params?.worldId;
  if (!worldId) {
    ctx.navigate('#/hub');
    return;
  }

  if (ctx.params?.tab) {
    activeSubTab = ctx.params.tab;
  }

  await paintWorldPage(container, ctx, worldId);
}

async function paintWorldPage(container, ctx, worldId) {
  const world = await db.get('worlds', worldId);
  if (!world) {
    ctx.setTopbar({ title: '位面不存在', showBack: true, backHash: '#/hub' });
    container.innerHTML = `
      <div class="page-container">
        <div class="empty-state">
          <p class="empty-state-title">未找到该位面</p>
          <p class="empty-state-desc">它可能已被删除或备份尚未导入。</p>
          <a href="#/hub" class="btn btn-primary btn-sm">返回快穿大厅</a>
        </div>
      </div>
    `;
    return;
  }

  const [saves, worldbooks, personas] = await Promise.all([
    db.getByIndex('saves', 'worldId', world.id),
    db.getAll('worldbooks'),
    db.getAll('personas')
  ]);

  saves.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

  ctx.setTopbar({
    title: world.name,
    subtitle: world.genre || '单世界管理',
    showBack: true,
    backHash: '#/hub',
    actionsHtml: `
      <button type="button" class="btn btn-primary btn-xs" id="btn-topbar-new-save">+ 新建存档</button>
    `,
    onMountActions: (el) => {
      const btn = el.querySelector('#btn-topbar-new-save');
      if (btn) {
        btn.addEventListener('click', () => openCreateSaveModal(container, ctx, world, personas));
      }
    }
  });

  const tabs = [
    { key: 'saves', label: `存档管理 (${saves.length})` },
    { key: 'openings', label: `开场白 (${(world.openings || []).length})` },
    { key: 'worldbooks', label: `绑定世界书 (${(world.worldbookIds || []).length})` },
    { key: 'npcs', label: `初始 NPC (${(world.initialNpcs || []).length})` },
    { key: 'profile', label: '世界设定' }
  ];

  container.innerHTML = `
    <div class="page-container stack">
      <div class="tabs" role="tablist">
        ${tabs.map((t) => `
          <button type="button" class="tab-btn ${activeSubTab === t.key ? 'active' : ''}" data-world-tab="${t.key}">
            ${escapeHtml(t.label)}
          </button>
        `).join('')}
      </div>

      <div id="world-tab-body"></div>
    </div>
  `;

  container.querySelectorAll('[data-world-tab]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      activeSubTab = btn.getAttribute('data-world-tab') || 'saves';
      await paintWorldPage(container, ctx, worldId);
    });
  });

  const bodyEl = container.querySelector('#world-tab-body');
  if (activeSubTab === 'openings') {
    renderOpeningsTab(bodyEl, container, ctx, world);
  } else if (activeSubTab === 'worldbooks') {
    renderWorldbooksTab(bodyEl, container, ctx, world, worldbooks);
  } else if (activeSubTab === 'npcs') {
    renderInitialNpcsTab(bodyEl, container, ctx, world);
  } else if (activeSubTab === 'profile') {
    renderWorldProfileTab(bodyEl, container, ctx, world);
  } else {
    renderSavesTab(bodyEl, container, ctx, world, saves, personas);
  }
}

/* ============================================================================
   Tab 1: 存档管理 + 新建存档弹窗
   ============================================================================ */

function renderSavesTab(bodyEl, pageContainer, ctx, world, saves, personas) {
  bodyEl.innerHTML = `
    <div class="stack">
      <div class="card">
        <div class="row-between wrap">
          <div class="stack-sm" style="gap: 4px;">
            <div class="row gap-xs wrap">
              <strong style="font-size: 15px;">${escapeHtml(world.name)}</strong>
              ${world.genre ? `<span class="badge badge-accent">${escapeHtml(world.genre)}</span>` : ''}
            </div>
            <span class="text-sm text-secondary">${escapeHtml(world.summary || '暂无位面简介')}</span>
          </div>
          <button type="button" class="btn btn-primary btn-sm" id="btn-tab-new-save">+ 开启新存档</button>
        </div>
      </div>

      ${saves.length === 0 ? `
        <div class="empty-state">
          <p class="empty-state-title">该位面还没有存档</p>
          <p class="empty-state-desc">可选择单人/多人模式、任务/自由模式，搭配宿主本体与马甲开启冒险。</p>
          <button type="button" class="btn btn-primary btn-sm" id="btn-empty-new-save">+ 创建第一个存档</button>
        </div>
      ` : `
        <div class="stack">
          ${saves.map((sv) => {
            const identity = sv.identitySnapshot?.disguiseName
              ? `${sv.identitySnapshot.hostName || '宿主'} → ${sv.identitySnapshot.disguiseName}`
              : (sv.identitySnapshot?.hostName || '宿主');
            return `
              <div class="card stack-sm">
                <div class="row-between wrap">
                  <div class="row gap-xs wrap">
                    <strong style="font-size: 15px;">${escapeHtml(sv.name)}</strong>
                    <span class="badge ${sv.mode === 'multi' ? 'badge-info' : ''}">${sv.mode === 'multi' ? '多人模式' : '单人模式'}</span>
                    <span class="badge ${sv.playMode === 'task' ? 'badge-accent' : 'badge-success'}">${sv.playMode === 'task' ? '任务模式' : '自由探索'}</span>
                  </div>
                  <span class="card-meta">更新于 ${escapeHtml(formatTime(sv.updatedAt))}</span>
                </div>

                <div class="text-sm text-secondary">
                  身份：${escapeHtml(identity)} ｜ 场景：${escapeHtml(sv.hud?.time || '未知')} · ${escapeHtml(sv.hud?.location || '未知')}
                </div>
                ${sv.mainTask ? `<div class="text-xs text-muted">主线目标：${escapeHtml(sv.mainTask)}</div>` : ''}

                <div class="row-between wrap" style="padding-top: 8px; border-top: 1px solid var(--border-subtle);">
                  <span class="text-xs text-muted">
                    NPC ${Array.isArray(sv.npcs) ? sv.npcs.length : 0} 人 · 行囊 ${Array.isArray(sv.inventory) ? sv.inventory.length : 0} 件
                  </span>
                  <div class="row gap-xs">
                    <button type="button" class="btn btn-danger btn-xs" data-del-save="${escapeHtml(sv.id)}">删除</button>
                    <button type="button" class="btn btn-primary btn-sm" data-play-save="${escapeHtml(sv.id)}">进入游玩</button>
                  </div>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `}
    </div>
  `;

  const openModalHandler = () => openCreateSaveModal(pageContainer, ctx, world, personas);
  bodyEl.querySelector('#btn-tab-new-save')?.addEventListener('click', openModalHandler);
  bodyEl.querySelector('#btn-empty-new-save')?.addEventListener('click', openModalHandler);

  bodyEl.querySelectorAll('[data-play-save]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const saveId = btn.getAttribute('data-play-save');
      await loadActiveSave(saveId);
      ctx.navigate(`#/play/${saveId}`);
    });
  });

  bodyEl.querySelectorAll('[data-del-save]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const saveId = btn.getAttribute('data-del-save');
      const target = saves.find((s) => s.id === saveId);
      if (!target) return;
      const ok = await ctx.confirmModal({
        title: '删除存档',
        message: `确认删除存档「${target.name}」吗？该存档下的所有对话节点与记忆将被永久移除。`,
        confirmText: '确认删除',
        danger: true
      });
      if (!ok) return;
      await db.deleteSaveCascade(saveId);
      if (appState.activeSaveId === saveId) {
        await loadActiveSave('');
      }
      ctx.toast('存档已删除', 'success');
      await paintWorldPage(pageContainer, ctx, world.id);
    });
  });
}

function openCreateSaveModal(pageContainer, ctx, world, personas) {
  const hosts = personas.filter((p) => p.type === 'host');
  const disguises = personas.filter((p) => p.type === 'disguise');
  const teammates = personas.filter((p) => p.type === 'teammate');
  const openings = Array.isArray(world.openings) ? world.openings : [];

  const bodyHtml = `
    <div class="stack">
      <div class="field">
        <label class="field-label" for="save-name">存档名称 *</label>
        <input type="text" id="save-name" class="input" value="${escapeHtml(world.name)} · 档1" />
      </div>

      <div class="grid-2">
        <div class="field">
          <label class="field-label" for="save-mode">组队模式</label>
          <select id="save-mode" class="select">
            <option value="solo">单人模式（宿主独行）</option>
            <option value="multi">多人模式（携带队友）</option>
          </select>
        </div>
        <div class="field">
          <label class="field-label" for="save-playmode">剧情模式</label>
          <select id="save-playmode" class="select">
            <option value="task">任务模式（主线 + 原定结局）</option>
            <option value="free">自由模式（无强约束探索）</option>
          </select>
        </div>
      </div>

      <div id="save-teammates-box" class="field hidden">
        <label class="field-label">选择同行队友</label>
        ${teammates.length === 0 ? `
          <div class="text-xs text-muted">队友库暂无角色，可稍后前往「资产总库 → 队友库」添加。</div>
        ` : `
          <div class="stack-sm">
            ${teammates.map((tm) => `
              <label class="list-row" style="cursor: pointer;">
                <div>
                  <strong>${escapeHtml(tm.name)}</strong>
                  <span class="text-xs text-muted">${escapeHtml(tm.title || tm.relationship || '')}</span>
                </div>
                <input type="checkbox" value="${escapeHtml(tm.id)}" data-teammate-check />
              </label>
            `).join('')}
          </div>
        `}
      </div>

      <div class="grid-2">
        <div class="field">
          <label class="field-label" for="save-host">宿主本体</label>
          <select id="save-host" class="select">
            ${hosts.length > 0
              ? hosts.map((h) => `<option value="${escapeHtml(h.id)}">${escapeHtml(h.name)}${h.title ? ` · ${escapeHtml(h.title)}` : ''}</option>`).join('')
              : '<option value="">（无已建宿主，使用默认）</option>'}
          </select>
        </div>
        <div class="field">
          <label class="field-label" for="save-disguise">本位面马甲（可选）</label>
          <select id="save-disguise" class="select">
            <option value="">不使用马甲（本体切入）</option>
            ${disguises.map((d) => `<option value="${escapeHtml(d.id)}">${escapeHtml(d.name)}${d.title ? ` · ${escapeHtml(d.title)}` : ''}</option>`).join('')}
          </select>
        </div>
      </div>

      <div id="save-task-fields" class="stack">
        <div class="field">
          <label class="field-label" for="save-main-task">核心主线任务</label>
          <input type="text" id="save-main-task" class="input" placeholder="例如：在七日宴会结束前查明家主失踪真相" />
        </div>
        <div class="field">
          <label class="field-label" for="save-orig-ending">原定结局 / 既定命运</label>
          <input type="text" id="save-orig-ending" class="input" placeholder="例如：原身在第三夜被当作替罪羊逐出庄园" />
        </div>
      </div>

      <div class="grid-2">
        <div class="field">
          <label class="field-label" for="save-hud-time">初始时间（HUD）</label>
          <input type="text" id="save-hud-time" class="input" value="第 1 日 · 傍晚" />
        </div>
        <div class="field">
          <label class="field-label" for="save-hud-location">初始地点（HUD）</label>
          <input type="text" id="save-hud-location" class="input" value="切入锚点" />
        </div>
      </div>

      <div class="field">
        <label class="field-label" for="save-opening-select">选择开场白</label>
        <select id="save-opening-select" class="select">
          ${openings.map((op) => `<option value="${escapeHtml(op.id)}">${escapeHtml(op.title)}</option>`).join('')}
          <option value="__custom__">自定义临时开场白</option>
        </select>
      </div>

      <div class="field">
        <label class="field-label" for="save-opening-text">开场白正文预览（可微调）</label>
        <textarea id="save-opening-text" class="textarea" rows="4">${escapeHtml(openings[0]?.content || '一阵微弱的失重感掠过感官，你已抵达新的叙事位面。')}</textarea>
      </div>
    </div>
  `;

  const footerHtml = `
    <button type="button" class="btn btn-secondary btn-sm" data-modal-close>取消</button>
    <button type="button" class="btn btn-primary btn-sm" id="btn-confirm-create-save">创建并切入游玩</button>
  `;

  ctx.openModal({
    title: `新建存档 · ${world.name}`,
    bodyHtml,
    footerHtml,
    size: 'lg',
    onMount: (dialog) => {
      const modeSelect = dialog.querySelector('#save-mode');
      const playModeSelect = dialog.querySelector('#save-playmode');
      const teammatesBox = dialog.querySelector('#save-teammates-box');
      const taskFields = dialog.querySelector('#save-task-fields');
      const openingSelect = dialog.querySelector('#save-opening-select');
      const openingText = dialog.querySelector('#save-opening-text');

      modeSelect.addEventListener('change', () => {
        teammatesBox.classList.toggle('hidden', modeSelect.value !== 'multi');
      });

      playModeSelect.addEventListener('change', () => {
        taskFields.classList.toggle('hidden', playModeSelect.value !== 'task');
      });

      openingSelect.addEventListener('change', () => {
        const picked = openings.find((o) => o.id === openingSelect.value);
        if (picked) {
          openingText.value = picked.content;
        }
      });

      dialog.querySelector('#btn-confirm-create-save').addEventListener('click', async () => {
        const saveName = dialog.querySelector('#save-name').value.trim();
        if (!saveName) {
          ctx.toast('请填写存档名称', 'warning');
          return;
        }

        const hostId = dialog.querySelector('#save-host').value;
        const disguiseId = dialog.querySelector('#save-disguise').value;
        const host = hosts.find((h) => h.id === hostId) || null;
        const disguise = disguises.find((d) => d.id === disguiseId) || null;

        const teammateIds = modeSelect.value === 'multi'
          ? Array.from(dialog.querySelectorAll('[data-teammate-check]:checked')).map((el) => el.value)
          : [];

        const identitySnapshot = {
          hostId: host?.id || '',
          hostName: host?.name || '宿主',
          hostTitle: host?.title || '',
          hostDesc: host?.desc || '',
          hostAppearance: host?.appearanceTags || '',
          disguiseId: disguise?.id || '',
          disguiseName: disguise?.name || '',
          disguiseTitle: disguise?.title || '',
          disguiseDesc: disguise?.desc || '',
          disguiseAppearance: disguise?.appearanceTags || ''
        };

        // 按世界 statSchema 初始化数值
        const stats = {};
        if (Array.isArray(world.statSchema)) {
          world.statSchema.forEach((s) => {
            if (s && s.key) {
              stats[s.key] = Number.isFinite(Number(s.defaultVal)) ? Number(s.defaultVal) : 0;
            }
          });
        }

        const saveId = uid('save');
        // 拷贝世界初始 NPC 到本存档独立副本
        const initialNpcs = Array.isArray(world.initialNpcs) ? world.initialNpcs : [];
        const saveNpcs = initialNpcs.map((npc) => ({
          globalId: npc.globalId || uid('npc_g'),
          worldId: world.id,
          saveId,
          name: npc.name || '未知人物',
          role: npc.role || '位面人物',
          tier: npc.tier === 'main' ? 'main' : 'normal',
          desc: npc.desc || '',
          stats: deepClone(npc.stats || {}),
          impressions: Array.isArray(npc.impressions) ? deepClone(npc.impressions) : [],
          appearanceTags: npc.appearanceTags || ''
        }));

        const presentInit = [];
        if (modeSelect.value === 'multi' && teammateIds.length > 0) {
          teammates.forEach((tm) => {
            if (teammateIds.includes(tm.id)) {
              presentInit.push(tm.name);
            }
          });
        }

        const newSave = {
          id: saveId,
          worldId: world.id,
          name: saveName,
          mode: modeSelect.value === 'multi' ? 'multi' : 'solo',
          playMode: playModeSelect.value === 'free' ? 'free' : 'task',
          mainTask: dialog.querySelector('#save-main-task').value.trim(),
          originalEnding: dialog.querySelector('#save-orig-ending').value.trim(),
          identitySnapshot,
          teammateIds,
          activeNodeId: '',
          hud: {
            time: dialog.querySelector('#save-hud-time').value.trim() || '初入位面',
            location: dialog.querySelector('#save-hud-location').value.trim() || '未知地点',
            present: presentInit
          },
          stats,
          inventory: [],
          npcs: saveNpcs,
          updatedAt: Date.now()
        };

        await createOpeningNodeForSave(newSave, openingText.value.trim());
        await loadActiveSave(newSave.id);
        ctx.closeModal();
        ctx.toast(`存档「${newSave.name}」已创建`, 'success', 1600);
        ctx.navigate(`#/play/${newSave.id}`);
      });
    }
  });
}

/* ============================================================================
   Tab 2: 多开场白配置
   ============================================================================ */

function renderOpeningsTab(bodyEl, pageContainer, ctx, world) {
  const openings = Array.isArray(world.openings) ? world.openings : [];

  bodyEl.innerHTML = `
    <div class="stack">
      <div class="row-between">
        <span class="text-sm text-secondary">可为同一位面准备多条不同切入点或支线开场白。</span>
        <button type="button" class="btn btn-primary btn-sm" id="btn-add-opening">+ 新增开场白</button>
      </div>

      ${openings.length === 0 ? `
        <div class="empty-state">
          <p class="empty-state-title">尚未配置开场白</p>
          <p class="empty-state-desc">添加开场白后，新建存档时可直接一键选取。</p>
        </div>
      ` : `
        <div class="stack">
          ${openings.map((op) => `
            <div class="card stack-sm">
              <div class="row-between">
                <strong>${escapeHtml(op.title)}</strong>
                <div class="row gap-xs">
                  <button type="button" class="btn btn-secondary btn-xs" data-edit-op="${escapeHtml(op.id)}">编辑</button>
                  <button type="button" class="btn btn-danger btn-xs" data-del-op="${escapeHtml(op.id)}">删除</button>
                </div>
              </div>
              <p class="text-sm text-secondary" style="margin: 0; white-space: pre-wrap;">${escapeHtml(op.content)}</p>
            </div>
          `).join('')}
        </div>
      `}
    </div>
  `;

  bodyEl.querySelector('#btn-add-opening').addEventListener('click', () => {
    openOpeningEditorModal(pageContainer, ctx, world, null);
  });

  bodyEl.querySelectorAll('[data-edit-op]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = openings.find((o) => o.id === btn.getAttribute('data-edit-op'));
      if (target) openOpeningEditorModal(pageContainer, ctx, world, target);
    });
  });

  bodyEl.querySelectorAll('[data-del-op]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-del-op');
      world.openings = openings.filter((o) => o.id !== id);
      await db.put('worlds', world);
      ctx.toast('已删除开场白', 'success', 1400);
      await paintWorldPage(pageContainer, ctx, world.id);
    });
  });
}

function openOpeningEditorModal(pageContainer, ctx, world, existing) {
  ctx.openModal({
    title: existing ? '编辑开场白' : '新增开场白',
    bodyHtml: `
      <div class="stack">
        <div class="field">
          <label class="field-label" for="op-title">标题 *</label>
          <input type="text" id="op-title" class="input" value="${escapeHtml(existing?.title || '')}" placeholder="例如：雨夜古宅线 / 宴会截胡线" />
        </div>
        <div class="field">
          <label class="field-label" for="op-content">开场白正文 *</label>
          <textarea id="op-content" class="textarea" rows="8" placeholder="支持使用 <options>[...] 附带初始行动选项...">${escapeHtml(existing?.content || '')}</textarea>
        </div>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary btn-sm" data-modal-close>取消</button>
      <button type="button" class="btn btn-primary btn-sm" id="btn-save-opening">保存</button>
    `,
    onMount: (dialog) => {
      dialog.querySelector('#btn-save-opening').addEventListener('click', async () => {
        const title = dialog.querySelector('#op-title').value.trim();
        const content = dialog.querySelector('#op-content').value.trim();
        if (!title || !content) {
          ctx.toast('标题与正文均不能为空', 'warning');
          return;
        }
        if (!Array.isArray(world.openings)) world.openings = [];
        if (existing) {
          existing.title = title;
          existing.content = content;
        } else {
          world.openings.push({ id: uid('op'), title, content });
        }
        await db.put('worlds', world);
        ctx.closeModal();
        ctx.toast('开场白已保存', 'success', 1400);
        await paintWorldPage(pageContainer, ctx, world.id);
      });
    }
  });
}

/* ============================================================================
   Tab 3: 绑定世界书
   ============================================================================ */

function renderWorldbooksTab(bodyEl, pageContainer, ctx, world, worldbooks) {
  const boundSet = new Set(Array.isArray(world.worldbookIds) ? world.worldbookIds : []);

  bodyEl.innerHTML = `
    <div class="stack">
      <div class="row-between wrap">
        <span class="text-sm text-secondary">勾选需要注入该位面的世界书（支持蓝灯常驻与绿灯关键词自动触发）。</span>
        <a href="#/library/worldbooks" class="btn btn-secondary btn-xs">管理世界书总库</a>
      </div>

      ${worldbooks.length === 0 ? `
        <div class="empty-state">
          <p class="empty-state-title">世界书总库为空</p>
          <p class="empty-state-desc">可前往「资产总库 → 世界书」新建或一键导入酒馆世界书 JSON。</p>
          <a href="#/library/worldbooks" class="btn btn-primary btn-sm">前往世界书库</a>
        </div>
      ` : `
        <div class="stack-sm">
          ${worldbooks.map((wb) => {
            const entries = Array.isArray(wb.entries) ? wb.entries : [];
            const blueCount = entries.filter((e) => e.enabled !== false && e.constant).length;
            const greenCount = entries.filter((e) => e.enabled !== false && !e.constant).length;
            const checked = boundSet.has(wb.id);
            return `
              <label class="switch-row" style="cursor: pointer;">
                <div class="stack-sm" style="gap: 4px;">
                  <strong>${escapeHtml(wb.name)}</strong>
                  <div class="row gap-xs wrap">
                    <span class="badge">共 ${entries.length} 条</span>
                    <span class="badge badge-wb-blue">蓝灯 ${blueCount}</span>
                    <span class="badge badge-wb-green">绿灯 ${greenCount}</span>
                  </div>
                </div>
                <span class="switch">
                  <input type="checkbox" data-bind-wb="${escapeHtml(wb.id)}" ${checked ? 'checked' : ''} />
                  <span class="switch-slider"></span>
                </span>
              </label>
            `;
          }).join('')}
        </div>
      `}
    </div>
  `;

  bodyEl.querySelectorAll('[data-bind-wb]').forEach((input) => {
    input.addEventListener('change', async () => {
      const wbId = input.getAttribute('data-bind-wb');
      const nextSet = new Set(Array.isArray(world.worldbookIds) ? world.worldbookIds : []);
      if (input.checked) {
        nextSet.add(wbId);
      } else {
        nextSet.delete(wbId);
      }
      world.worldbookIds = Array.from(nextSet);
      await db.put('worlds', world);
      ctx.toast(input.checked ? '已绑定世界书' : '已解除世界书绑定', 'info', 1300);
      await paintWorldPage(pageContainer, ctx, world.id);
    });
  });
}

/* ============================================================================
   Tab 4: 初始 NPC 配置
   ============================================================================ */

function renderInitialNpcsTab(bodyEl, pageContainer, ctx, world) {
  const npcs = Array.isArray(world.initialNpcs) ? world.initialNpcs : [];

  bodyEl.innerHTML = `
    <div class="stack">
      <div class="row-between wrap">
        <span class="text-sm text-secondary">新建存档时会自动将此处的初始 NPC 复制进新存档。</span>
        <button type="button" class="btn btn-primary btn-sm" id="btn-add-init-npc">+ 新增初始 NPC</button>
      </div>

      ${npcs.length === 0 ? `
        <div class="empty-state">
          <p class="empty-state-title">尚未预设初始 NPC</p>
          <p class="empty-state-desc">添加核心人物后，他们会在开局即写入人物档案并参与主叙事与副 API 结算。</p>
        </div>
      ` : `
        <div class="grid-2">
          ${npcs.map((npc, idx) => `
            <div class="card stack-sm">
              <div class="row-between">
                <div class="row gap-xs">
                  <strong>${escapeHtml(npc.name)}</strong>
                  <span class="badge ${npc.tier === 'main' ? 'badge-accent' : ''}">${npc.tier === 'main' ? '主要' : '常驻'}</span>
                </div>
                <div class="row gap-xs">
                  <button type="button" class="btn btn-secondary btn-xs" data-edit-npc="${idx}">编辑</button>
                  <button type="button" class="btn btn-danger btn-xs" data-del-npc="${idx}">删</button>
                </div>
              </div>
              <div class="text-xs text-muted">${escapeHtml(npc.role || '位面人物')}</div>
              <p class="text-sm text-secondary" style="margin: 0;">${escapeHtml(npc.desc || '暂无简述')}</p>
              ${npc.appearanceTags ? `<div class="text-xs text-muted">外貌：${escapeHtml(npc.appearanceTags)}</div>` : ''}
            </div>
          `).join('')}
        </div>
      `}
    </div>
  `;

  bodyEl.querySelector('#btn-add-init-npc').addEventListener('click', () => {
    openInitialNpcModal(pageContainer, ctx, world, -1);
  });

  bodyEl.querySelectorAll('[data-edit-npc]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openInitialNpcModal(pageContainer, ctx, world, Number(btn.getAttribute('data-edit-npc')));
    });
  });

  bodyEl.querySelectorAll('[data-del-npc]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.getAttribute('data-del-npc'));
      world.initialNpcs.splice(idx, 1);
      await db.put('worlds', world);
      ctx.toast('已移除初始 NPC', 'success', 1400);
      await paintWorldPage(pageContainer, ctx, world.id);
    });
  });
}

function openInitialNpcModal(pageContainer, ctx, world, index) {
  const existing = index >= 0 ? world.initialNpcs[index] : null;
  const statsLines = existing && existing.stats
    ? Object.entries(existing.stats).map(([k, v]) => `${k}:${v}`).join(', ')
    : '好感:0';

  ctx.openModal({
    title: existing ? '编辑初始 NPC' : '新增初始 NPC',
    bodyHtml: `
      <div class="stack">
        <div class="grid-2">
          <div class="field">
            <label class="field-label" for="npc-name">人物姓名 *</label>
            <input type="text" id="npc-name" class="input" value="${escapeHtml(existing?.name || '')}" />
          </div>
          <div class="field">
            <label class="field-label" for="npc-role">身份 / 职位</label>
            <input type="text" id="npc-role" class="input" value="${escapeHtml(existing?.role || '')}" />
          </div>
        </div>

        <div class="grid-2">
          <div class="field">
            <label class="field-label" for="npc-tier">人物层级</label>
            <select id="npc-tier" class="select">
              <option value="main" ${existing?.tier === 'main' ? 'selected' : ''}>主要角色 (main)</option>
              <option value="normal" ${existing?.tier !== 'main' ? 'selected' : ''}>普通角色 (normal)</option>
            </select>
          </div>
          <div class="field">
            <label class="field-label" for="npc-stats">初始关系数值（键:值，逗号分隔）</label>
            <input type="text" id="npc-stats" class="input" value="${escapeHtml(statsLines)}" placeholder="好感:10, 警惕:40" />
          </div>
        </div>

        <div class="field">
          <label class="field-label" for="npc-appearance">外貌特征标签</label>
          <input type="text" id="npc-appearance" class="input" value="${escapeHtml(existing?.appearanceTags || '')}" placeholder="银框眼镜, 黑色大衣, 语调温和" />
        </div>

        <div class="field">
          <label class="field-label" for="npc-desc">性格、立场与背景简介</label>
          <textarea id="npc-desc" class="textarea" rows="4">${escapeHtml(existing?.desc || '')}</textarea>
        </div>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary btn-sm" data-modal-close>取消</button>
      <button type="button" class="btn btn-primary btn-sm" id="btn-save-init-npc">保存</button>
    `,
    onMount: (dialog) => {
      dialog.querySelector('#btn-save-init-npc').addEventListener('click', async () => {
        const name = dialog.querySelector('#npc-name').value.trim();
        if (!name) {
          ctx.toast('请填写人物姓名', 'warning');
          return;
        }
        const statsObj = {};
        dialog.querySelector('#npc-stats').value
          .split(/[,，]+/)
          .forEach((pair) => {
            const [k, v] = pair.split(/[:：]/).map((s) => (s || '').trim());
            if (k) {
              const num = Number(v);
              statsObj[k] = Number.isFinite(num) ? num : (v || 0);
            }
          });

        const record = {
          globalId: existing?.globalId || uid('npc_g'),
          name,
          role: dialog.querySelector('#npc-role').value.trim() || '位面人物',
          tier: dialog.querySelector('#npc-tier').value === 'main' ? 'main' : '
