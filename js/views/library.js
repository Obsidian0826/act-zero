// ============================================================================
// 第零幕 (ActZero) - 全局资产总库
// 宿主本体与马甲库、队友库、世界书总库（兼容酒馆 JSON 导入）、预设与槽位编排器
// ============================================================================

import { db, createDefaultPreset } from '../db.js';
import { getActivePresetId, setActivePresetId } from '../state.js';
import {
  uid,
  deepClone,
  escapeHtml,
  parseTavernWorldbook,
  downloadJson,
  readFileAsText
} from '../utils.js';

let currentLibTab = 'personas';
let selectedWorldbookId = '';
let selectedPresetId = '';

const SLOT_TYPE_LABELS = {
  custom: '自定义文本',
  worldbook: '世界书动态注入',
  persona: '宿主与马甲身份',
  teammates: '同行队友档案',
  hud: '环境 HUD 与状态',
  memory: '召回的位面记忆',
  history: '剧情对话历史',
  directive: '道具介入与 OOC 指令'
};

/**
 * 渲染全局资产总库
 * @param {HTMLElement} container
 * @param {Object} ctx
 */
export async function renderLibraryView(container, ctx) {
  if (ctx.params?.tab) {
    currentLibTab = ctx.params.tab;
  }

  ctx.setTopbar({
    title: '资产总库',
    subtitle: '跨位面通用角色、世界书与叙事预设',
    showBack: false
  });

  await paintLibrary(container, ctx);
}

async function paintLibrary(container, ctx) {
  const [personas, worldbooks, presets] = await Promise.all([
    db.getAll('personas'),
    db.getAll('worldbooks'),
    db.getAll('presets')
  ]);

  const hostsAndDisguises = personas.filter((p) => p.type === 'host' || p.type === 'disguise');
  const teammates = personas.filter((p) => p.type === 'teammate');

  const tabs = [
    { key: 'personas', label: `宿主与马甲 (${hostsAndDisguises.length})` },
    { key: 'teammates', label: `队友库 (${teammates.length})` },
    { key: 'worldbooks', label: `世界书总库 (${worldbooks.length})` },
    { key: 'presets', label: `预设编排 (${presets.length})` }
  ];

  container.innerHTML = `
    <div class="page-container stack">
      <div class="tabs" role="tablist">
        ${tabs.map((t) => `
          <button type="button" class="tab-btn ${currentLibTab === t.key ? 'active' : ''}" data-lib-tab="${t.key}">
            ${escapeHtml(t.label)}
          </button>
        `).join('')}
      </div>
      <div id="library-tab-body"></div>
    </div>
  `;

  container.querySelectorAll('[data-lib-tab]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      currentLibTab = btn.getAttribute('data-lib-tab') || 'personas';
      await paintLibrary(container, ctx);
    });
  });

  const bodyEl = container.querySelector('#library-tab-body');
  if (currentLibTab === 'teammates') {
    renderPersonasPanel(bodyEl, container, ctx, teammates, 'teammate');
  } else if (currentLibTab === 'worldbooks') {
    renderWorldbooksPanel(bodyEl, container, ctx, worldbooks);
  } else if (currentLibTab === 'presets') {
    renderPresetsPanel(bodyEl, container, ctx, presets);
  } else {
    renderPersonasPanel(bodyEl, container, ctx, hostsAndDisguises, 'host_or_disguise');
  }
}

/* ============================================================================
   Tab 1 & 2: 宿主本体 / 马甲库 / 队友库
   ============================================================================ */

function renderPersonasPanel(bodyEl, pageContainer, ctx, list, mode) {
  const isTeammateMode = mode === 'teammate';
  const sorted = [...list].sort((a, b) => {
    if (a.type === 'host' && b.type !== 'host') return -1;
    if (b.type === 'host' && a.type !== 'host') return 1;
    return (a.name || '').localeCompare(b.name || '');
  });

  bodyEl.innerHTML = `
    <div class="stack">
      <div class="row-between wrap">
        <span class="text-sm text-secondary">
          ${isTeammateMode
            ? '多人模式下可携带同行队友，队友设定会在每轮对话中自动注入上下文。'
            : '宿主本体代表你的核心灵魂身份；马甲用于在特定位面套用的表层身份。'}
        </span>
        <div class="row gap-xs">
          ${isTeammateMode
            ? '<button type="button" class="btn btn-primary btn-sm" id="btn-add-teammate">+ 新建队友</button>'
            : `
              <button type="button" class="btn btn-secondary btn-sm" id="btn-add-host">+ 新建宿主本体</button>
              <button type="button" class="btn btn-primary btn-sm" id="btn-add-disguise">+ 新建位面马甲</button>
            `}
        </div>
      </div>

      ${sorted.length === 0 ? `
        <div class="empty-state">
          <p class="empty-state-title">${isTeammateMode ? '队友库为空' : '暂无宿主或马甲档案'}</p>
          <p class="empty-state-desc">点击右上角按钮创建档案，新建位面存档时即可直接调用。</p>
        </div>
      ` : `
        <div class="grid-2">
          ${sorted.map((p) => {
            const typeBadge = p.type === 'host'
              ? '<span class="badge badge-accent">宿主本体</span>'
              : (p.type === 'teammate'
                ? '<span class="badge badge-info">同行队友</span>'
                : '<span class="badge">位面马甲</span>');
            return `
              <div class="card stack-sm">
                <div class="row-between">
                  <div class="row gap-xs">
                    <strong>${escapeHtml(p.name)}</strong>
                    ${typeBadge}
                  </div>
                  <div class="row gap-xs">
                    <button type="button" class="btn btn-secondary btn-xs" data-edit-persona="${escapeHtml(p.id)}">编辑</button>
                    <button type="button" class="btn btn-danger btn-xs" data-del-persona="${escapeHtml(p.id)}">删</button>
                  </div>
                </div>
                ${(p.title || p.relationship) ? `
                  <div class="text-xs text-muted">
                    ${escapeHtml([p.title, p.relationship].filter(Boolean).join(' · '))}
                  </div>
                ` : ''}
                <p class="text-sm text-secondary" style="margin: 0; white-space: pre-wrap;">${escapeHtml(p.desc || '暂无详细设定')}</p>
                ${p.appearanceTags ? `<div class="text-xs text-muted">外貌标签：${escapeHtml(p.appearanceTags)}</div>` : ''}
              </div>
            `;
          }).join('')}
        </div>
      `}
    </div>
  `;

  bodyEl.querySelector('#btn-add-host')?.addEventListener('click', () => {
    openPersonaModal(pageContainer, ctx, null, 'host');
  });
  bodyEl.querySelector('#btn-add-disguise')?.addEventListener('click', () => {
    openPersonaModal(pageContainer, ctx, null, 'disguise');
  });
  bodyEl.querySelector('#btn-add-teammate')?.addEventListener('click', () => {
    openPersonaModal(pageContainer, ctx, null, 'teammate');
  });

  bodyEl.querySelectorAll('[data-edit-persona]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = sorted.find((p) => p.id === btn.getAttribute('data-edit-persona'));
      if (target) openPersonaModal(pageContainer, ctx, target, target.type);
    });
  });

  bodyEl.querySelectorAll('[data-del-persona]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const target = sorted.find((p) => p.id === btn.getAttribute('data-del-persona'));
      if (!target) return;
      const ok = await ctx.confirmModal({
        title: '删除角色档案',
        message: `确认删除档案「${target.name}」吗？（已有存档内的身份快照不受影响）`,
        confirmText: '确认删除',
        danger: true
      });
      if (!ok) return;
      await db.delete('personas', target.id);
      ctx.toast('档案已删除', 'success', 1400);
      await paintLibrary(pageContainer, ctx);
    });
  });
}

function openPersonaModal(pageContainer, ctx, existing, defaultType) {
  const personaType = existing?.type || defaultType || 'disguise';
  const typeTitle = personaType === 'host' ? '宿主本体' : (personaType === 'teammate' ? '同行队友' : '位面马甲');

  ctx.openModal({
    title: existing ? `编辑${typeTitle}` : `新建${typeTitle}`,
    bodyHtml: `
      <div class="stack">
        <div class="grid-2">
          <div class="field">
            <label class="field-label" for="p-name">名称 *</label>
            <input type="text" id="p-name" class="input" value="${escapeHtml(existing?.name || '')}" />
          </div>
          <div class="field">
            <label class="field-label" for="p-title">头衔 / 定位</label>
            <input type="text" id="p-title" class="input" value="${escapeHtml(existing?.title || '')}" placeholder="例如：界外观测者 / 落魄画师" />
          </div>
        </div>

        <div class="grid-2">
          <div class="field">
            <label class="field-label" for="p-type">档案分类</label>
            <select id="p-type" class="select">
              <option value="host" ${personaType === 'host' ? 'selected' : ''}>宿主本体 (host)</option>
              <option value="disguise" ${personaType === 'disguise' ? 'selected' : ''}>位面马甲 (disguise)</option>
              <option value="teammate" ${personaType === 'teammate' ? 'selected' : ''}>同行队友 (teammate)</option>
            </select>
          </div>
          <div class="field">
            <label class="field-label" for="p-rel">与宿主关系 / 备注</label>
            <input type="text" id="p-rel" class="input" value="${escapeHtml(existing?.relationship || '')}" placeholder="例如：搭档 / 宿敌 / 宿主本体" />
          </div>
        </div>

        <div class="field">
          <label class="field-label" for="p-appearance">外貌特征标签</label>
          <input type="text" id="p-appearance" class="input" value="${escapeHtml(existing?.appearanceTags || '')}" placeholder="黑发, 灰眸, 习惯戴左手银戒" />
        </div>

        <div class="field">
          <label class="field-label" for="p-desc">性格、能力与背景设定</label>
          <textarea id="p-desc" class="textarea" rows="5" placeholder="越清晰具体，AI 越能保持角色一致性...">${escapeHtml(existing?.desc || '')}</textarea>
        </div>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary btn-sm" data-modal-close>取消</button>
      <button type="button" class="btn btn-primary btn-sm" id="btn-save-persona">保存档案</button>
    `,
    onMount: (dialog) => {
      dialog.querySelector('#btn-save-persona').addEventListener('click', async () => {
        const name = dialog.querySelector('#p-name').value.trim();
        if (!name) {
          ctx.toast('名称不能为空', 'warning');
          return;
        }
        const record = {
          id: existing?.id || uid('persona'),
          type: dialog.querySelector('#p-type').value,
          name,
          title: dialog.querySelector('#p-title').value.trim(),
          desc: dialog.querySelector('#p-desc').value.trim(),
          appearanceTags: dialog.querySelector('#p-appearance').value.trim(),
          relationship: dialog.querySelector('#p-rel').value.trim(),
          avatar: existing?.avatar || null,
          reserved: existing?.reserved || { cocSheet: null }
        };
        await db.put('personas', record);
        ctx.closeModal();
        ctx.toast(`已保存「${record.name}」`, 'success', 1400);
        await paintLibrary(pageContainer, ctx);
      });
    }
  });
}

/* ============================================================================
   Tab 3: 世界书总库（含酒馆 JSON 兼容导入）
   ============================================================================ */

function renderWorldbooksPanel(bodyEl, pageContainer, ctx, worldbooks) {
  if (worldbooks.length > 0 && !worldbooks.some((w) => w.id === selectedWorldbookId)) {
    selectedWorldbookId = worldbooks[0].id;
  }
  const activeBook = worldbooks.find((w) => w.id === selectedWorldbookId) || null;

  bodyEl.innerHTML = `
    <div class="stack">
      <div class="row-between wrap">
        <span class="text-sm text-secondary">支持新建世界书，或直接导入 SillyTavern 酒馆世界书 JSON（自动映射蓝灯常驻与绿灯关键词）。</span>
        <div class="row gap-xs wrap">
          <input type="file" id="input-import-wb" accept=".json,application/json" class="hidden" />
          <button type="button" class="btn btn-secondary btn-sm" id="btn-import-wb">导入酒馆 JSON</button>
          <button type="button" class="btn btn-primary btn-sm" id="btn-new-wb">+ 新建世界书</button>
        </div>
      </div>

      ${worldbooks.length === 0 ? `
        <div class="empty-state">
          <p class="empty-state-title">尚未收录任何世界书</p>
          <p class="empty-state-desc">可点击「导入酒馆 JSON」直接迁入现有世界书，或手动创建新世界书。</p>
        </div>
      ` : `
        <div class="row gap-xs wrap">
          ${worldbooks.map((wb) => `
            <button type="button" class="btn btn-sm ${wb.id === activeBook?.id ? 'btn-primary' : 'btn-secondary'}" data-pick-wb="${escapeHtml(wb.id)}">
              ${escapeHtml(wb.name)} (${(wb.entries || []).length})
            </button>
          `).join('')}
        </div>

        ${activeBook ? renderActiveWorldbookCard(activeBook) : ''}
      `}
    </div>
  `;

  const fileInput = bodyEl.querySelector('#input-import-wb');
  bodyEl.querySelector('#btn-import-wb').addEventListener('click', () => fileInput.click());

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    try {
      const text = await readFileAsText(file);
      const parsed = JSON.parse(text);
      const book = parseTavernWorldbook(parsed, file.name.replace(/\.json$/i, ''));
      await db.put('worldbooks', book);
      selectedWorldbookId = book.id;
      ctx.toast(`成功导入世界书「${book.name}」（共 ${book.entries.length} 条）`, 'success', 2400);
      await paintLibrary(pageContainer, ctx);
    } catch (err) {
      ctx.toast(`导入失败：${err instanceof Error ? err.message : String(err)}`, 'error', 3600);
    }
  });

  bodyEl.querySelector('#btn-new-wb').addEventListener('click', () => {
    ctx.openModal({
      title: '新建世界书',
      bodyHtml: `
        <div class="field">
          <label class="field-label" for="new-wb-name">世界书名称 *</label>
          <input type="text" id="new-wb-name" class="input" placeholder="例如：现代物价与社会常识 / 豪门设定集" />
        </div>
      `,
      footerHtml: `
        <button type="button" class="btn btn-secondary btn-sm" data-modal-close>取消</button>
        <button type="button" class="btn btn-primary btn-sm" id="btn-create-wb-ok">创建</button>
      `,
      onMount: (dialog) => {
        dialog.querySelector('#btn-create-wb-ok').addEventListener('click', async () => {
          const name = dialog.querySelector('#new-wb-name').value.trim();
          if (!name) {
            ctx.toast('请填写世界书名称', 'warning');
            return;
          }
          const book = { id: uid('wb'), name, entries: [] };
          await db.put('worldbooks', book);
          selectedWorldbookId = book.id;
          ctx.closeModal();
          ctx.toast(`已创建世界书「${name}」`, 'success', 1400);
          await paintLibrary(pageContainer, ctx);
        });
      }
    });
  });

  bodyEl.querySelectorAll('[data-pick-wb]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      selectedWorldbookId = btn.getAttribute('data-pick-wb') || '';
      await paintLibrary(pageContainer, ctx);
    });
  });

  if (activeBook) {
    bindWorldbookActions(bodyEl, pageContainer, ctx, activeBook);
  }
}

function renderActiveWorldbookCard(book) {
  const entries = [...(book.entries || [])].sort((a, b) => (Number(a.order) || 100) - (Number(b.order) || 100));
  return `
    <div class="card stack">
      <div class="row-between wrap">
        <div class="row gap-xs wrap">
          <h3 class="card-title">${escapeHtml(book.name)}</h3>
          <span class="badge">${entries.length} 条目</span>
        </div>
        <div class="row gap-xs wrap">
          <button type="button" class="btn btn-primary btn-xs" id="btn-wb-add-entry">+ 新增条目</button>
          <button type="button" class="btn btn-secondary btn-xs" id="btn-wb-rename">重命名</button>
          <button type="button" class="btn btn-secondary btn-xs" id="btn-wb-export">导出 JSON</button>
          <button type="button" class="btn btn-danger btn-xs" id="btn-wb-delete">删除书本</button>
        </div>
      </div>

      ${entries.length === 0 ? `
        <div class="empty-state" style="padding: 24px;">
          <p class="empty-state-title">该世界书还没有条目</p>
          <p class="empty-state-desc">点击「+ 新增条目」添加蓝灯常驻规则或绿灯关键词触发设定。</p>
        </div>
      ` : `
        <div class="stack-sm">
          ${entries.map((entry) => {
            const isEnabled = entry.enabled !== false;
            const lampBadge = entry.constant
              ? '<span class="badge badge-wb-blue">蓝灯 · 常驻</span>'
              : '<span class="badge badge-wb-green">绿灯 · 关键词</span>';
            const keysText = Array.isArray(entry.keys) && entry.keys.length > 0
              ? entry.keys.join(' / ')
              : '（无关键词）';
            return `
              <div class="slot-item ${isEnabled ? '' : 'disabled'}" style="align-items: flex-start; flex-direction: column;">
                <div class="row-between wrap" style="width: 100%;">
                  <div class="row gap-xs wrap">
                    ${lampBadge}
                    <span class="badge text-mono">序 ${escapeHtml(String(entry.order ?? 100))}</span>
                    ${!entry.constant ? `<span class="text-xs text-secondary">触发词：${escapeHtml(keysText)}</span>` : ''}
                  </div>
                  <div class="row gap-xs">
                    <button type="button" class="btn btn-ghost btn-xs" data-wb-toggle="${escapeHtml(String(entry.uid))}">${isEnabled ? '已启用' : '已禁用'}</button>
                    <button type="button" class="btn btn-secondary btn-xs" data-wb-edit-entry="${escapeHtml(String(entry.uid))}">编辑</button>
                    <button type="button" class="btn btn-danger btn-xs" data-wb-del-entry="${escapeHtml(String(entry.uid))}">删</button>
                  </div>
                </div>
                <div class="text-sm text-secondary line-clamp-3" style="width: 100%; white-space: pre-wrap;">${escapeHtml(entry.content)}</div>
              </div>
            `;
          }).join('')}
        </div>
      `}
    </div>
  `;
}

function bindWorldbookActions(bodyEl, pageContainer, ctx, book) {
  bodyEl.querySelector('#btn-wb-add-entry')?.addEventListener('click', () => {
    openWorldbookEntryModal(pageContainer, ctx, book, null);
  });

  bodyEl.querySelector('#btn-wb-rename')?.addEventListener('click', () => {
    ctx.openModal({
      title: '重命名世界书',
      bodyHtml: `
        <div class="field">
          <label class="field-label" for="rename-wb-input">新名称</label>
          <input type="text" id="rename-wb-input" class="input" value="${escapeHtml(book.name)}" />
        </div>
      `,
      footerHtml: `
        <button type="button" class="btn btn-secondary btn-sm" data-modal-close>取消</button>
        <button type="button" class="btn btn-primary btn-sm" id="btn-rename-wb-ok">保存</button>
      `,
      onMount: (dialog) => {
        dialog.querySelector('#btn-rename-wb-ok').addEventListener('click', async () => {
          const next = dialog.querySelector('#rename-wb-input').value.trim();
          if (!next) return;
          book.name = next;
          await db.put('worldbooks', book);
          ctx.closeModal();
          await paintLibrary(pageContainer, ctx);
        });
      }
    });
  });

  bodyEl.querySelector('#btn-wb-export')?.addEventListener('click', () => {
    downloadJson(`${book.name || 'worldbook'}.json`, book);
    ctx.toast('世界书 JSON 已导出', 'success', 1500);
  });

  bodyEl.querySelector('#btn-wb-delete')?.addEventListener('click', async () => {
    const ok = await ctx.confirmModal({
      title: '删除世界书',
      message: `确认删除世界书「${book.name}」吗？`,
      confirmText: '确认删除',
      danger: true
    });
    if (!ok) return;
    await db.delete('worldbooks', book.id);
    selectedWorldbookId = '';
    ctx.toast('已删除世界书', 'success');
    await paintLibrary(pageContainer, ctx);
  });

  bodyEl.querySelectorAll('[data-wb-toggle]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const targetUid = btn.getAttribute('data-wb-toggle');
      const entry = (book.entries || []).find((e) => String(e.uid) === targetUid);
      if (!entry) return;
      entry.enabled = entry.enabled === false;
      await db.put('worldbooks', book);
      await paintLibrary(pageContainer, ctx);
    });
  });

  bodyEl.querySelectorAll('[data-wb-edit-entry]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetUid = btn.getAttribute('data-wb-edit-entry');
      const entry = (book.entries || []).find((e) => String(e.uid) === targetUid);
      if (entry) openWorldbookEntryModal(pageContainer, ctx, book, entry);
    });
  });

  bodyEl.querySelectorAll('[data-wb-del-entry]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const targetUid = btn.getAttribute('data-wb-del-entry');
      book.entries = (book.entries || []).filter((e) => String(e.uid) !== targetUid);
      await db.put('worldbooks', book);
      ctx.toast('已删除条目', 'success', 1300);
      await paintLibrary(pageContainer, ctx);
    });
  });
}

function openWorldbookEntryModal(pageContainer, ctx, book, existing) {
  ctx.openModal({
    title: existing ? '编辑世界书条目' : '新增世界书条目',
    bodyHtml: `
      <div class="stack">
        <div class="grid-2">
          <div class="field">
            <label class="field-label" for="wbe-mode">触发灯模式</label>
            <select id="wbe-mode" class="select">
              <option value="green" ${!existing?.constant ? 'selected' : ''}>绿灯 · 关键词触发</option>
              <option value="blue" ${existing?.constant ? 'selected' : ''}>蓝灯 · 常驻注入</option>
            </select>
          </div>
          <div class="field">
            <label class="field-label" for="wbe-order">注入优先级 (order)</label>
            <input type="number" id="wbe-order" class="input" value="${escapeHtml(String(existing?.order ?? 100))}" />
          </div>
        </div>

        <div class="field">
          <label class="field-label" for="wbe-keys">触发关键词（逗号分隔，绿灯模式生效）</label>
          <input type="text" id="wbe-keys" class="input" value="${escapeHtml((existing?.keys || []).join(', '))}" placeholder="例如：黑市, 地下拍卖, 货币" />
        </div>

        <div class="field">
          <label class="field-label" for="wbe-content">设定正文 *</label>
          <textarea id="wbe-content" class="textarea" rows="7" placeholder="输入世界观细则、物价表、势力背景等...">${escapeHtml(existing?.content || '')}</textarea>
        </div>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary btn-sm" data-modal-close>取消</button>
      <button type="button" class="btn btn-primary btn-sm" id="btn-save-wbe">保存条目</button>
    `,
    size: 'lg',
    onMount: (dialog) => {
      dialog.querySelector('#btn-save-wbe').addEventListener('click', async () => {
        const content = dialog.querySelector('#wbe-content').value.trim();
        if (!content) {
          ctx.toast('设定正文不能为空', 'warning');
          return;
        }
        const isConstant = dialog.querySelector('#wbe-mode').value === 'blue';
        const orderVal = Number(dialog.querySelector('#wbe-order').value);
        const keys = dialog.querySelector('#wbe-keys').value
          .split(/[,，、\n]+/)
          .map((s) => s.trim())
          .filter(Boolean);

        if (!Array.isArray(book.entries)) book.entries = [];
        if (existing) {
          existing.constant = isConstant;
          existing.order = Number.isFinite(orderVal) ? orderVal : 100;
          existing.keys = keys;
          existing.content = content;
        } else {
          book.entries.push({
            uid: uid('wbe'),
            keys,
            constant: isConstant,
            content,
            enabled: true,
            order: Number.isFinite(orderVal) ? orderVal : 100
          });
        }
        await db.put('worldbooks', book);
        ctx.closeModal();
        ctx.toast('世界书条目已保存', 'success', 1400);
        await paintLibrary(pageContainer, ctx);
      });
    }
  });
}

/* ============================================================================
   Tab 4: 预设与上下文槽位编排器
   ============================================================================ */

function renderPresetsPanel(bodyEl, pageContainer, ctx, presets) {
  const activeGlobalId = getActivePresetId() || presets[0]?.id || '';
  if (!presets.some((p) => p.id === selectedPresetId)) {
    selectedPresetId = activeGlobalId || presets[0]?.id || '';
  }
  const preset = presets.find((p) => p.id === selectedPresetId) || null;

  bodyEl.innerHTML = `
    <div class="stack">
      <div class="row-between wrap">
        <span class="text-sm text-secondary">自由编排发送给主 API 的上下文槽位顺序、角色与提示词内容。</span>
        <button type="button" class="btn btn-primary btn-sm" id="btn-new-preset">+ 新建预设</button>
      </div>

      <div class="row gap-xs wrap">
        ${presets.map((p) => `
          <button type="button" class="btn btn-sm ${p.id === preset?.id ? 'btn-primary' : 'btn-secondary'}" data-pick-preset="${escapeHtml(p.id)}">
            ${escapeHtml(p.name)}${p.id === activeGlobalId ? ' ✓' : ''}
          </button>
        `).join('')}
      </div>

      ${preset ? `
        <div class="card stack">
          <div class="row-between wrap">
            <div class="row gap-xs wrap">
              <h3 class="card-title">${escapeHtml(preset.name)}</h3>
              ${preset.id === activeGlobalId
                ? '<span class="badge badge-success">当前启用中</span>'
                : `<button type="button" class="btn btn-primary btn-xs" id="btn-activate-preset">设为当前生效预设</button>`}
            </div>
            <div class="row gap-xs wrap">
              <button type="button" class="btn btn-secondary btn-xs" id="btn-add-slot">+ 新增槽位</button>
              <button type="button" class="btn btn-secondary btn-xs" id="btn-rename-preset">重命名</button>
              ${presets.length > 1 ? '<button type="button" class="btn btn-danger btn-xs" id="btn-delete-preset">删除预设</button>' : ''}
            </div>
          </div>

          <div class="stack-sm">
            ${(preset.slots || []).map((slot, idx) => `
              <div class="slot-item ${slot.enabled === false ? 'disabled' : ''}">
                <div class="stack-sm" style="gap: 2px;">
                  <button type="button" class="btn-icon btn-icon-sm" data-slot-up="${idx}" ${idx === 0 ? 'disabled' : ''} title="上移">↑</button>
                  <button type="button" class="btn-icon btn-icon-sm" data-slot-down="${idx}" ${idx === preset.slots.length - 1 ? 'disabled' : ''} title="下移">↓</button>
                </div>

                <div class="flex-1 stack-sm" style="gap: 4px; min-width: 0;">
                  <div class="row gap-xs wrap">
                    <strong>${escapeHtml(slot.name || '未命名槽位')}</strong>
                    <span class="badge badge-accent">${escapeHtml(SLOT_TYPE_LABELS[slot.type] || slot.type)}</span>
                    <span class="badge text-mono">${escapeHtml(slot.role || 'system')}</span>
                  </div>
                  ${slot.type === 'custom'
                    ? `<div class="text-xs text-muted line-clamp-2" style="white-space: pre-wrap;">${escapeHtml(slot.content || '（空文本）')}</div>`
                    : `<div class="text-xs text-muted">动态插槽：运行时自动按当前存档数据注入。</div>`}
                </div>

                <div class="row gap-xs">
                  <label class="switch" title="启用/禁用此槽位">
                    <input type="checkbox" data-slot-toggle="${idx}" ${slot.enabled !== false ? 'checked' : ''} />
                    <span class="switch-slider"></span>
                  </label>
                  <button type="button" class="btn btn-secondary btn-xs" data-slot-edit="${idx}">编辑</button>
                  <button type="button" class="btn btn-danger btn-xs" data-slot-del="${idx}">删</button>
                </div>
              </div>
            `).join('')}
          </div>
        </div>
      ` : ''}
    </div>
  `;

  bodyEl.querySelector('#btn-new-preset').addEventListener('click', async () => {
    const base = createDefaultPreset();
    const copy = {
      ...deepClone(base),
      id: uid('preset'),
      name: `自定义预设 ${presets.length + 1}`
    };
    await db.put('presets', copy);
    selectedPresetId = copy.id;
    ctx.toast('已基于标准模板新建预设', 'success', 1500);
    await paintLibrary(pageContainer, ctx);
  });

  bodyEl.querySelectorAll('[data-pick-preset]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      selectedPresetId = btn.getAttribute('data-pick-preset') || '';
      await paintLibrary(pageContainer, ctx);
    });
  });

  if (!preset) return;

  bodyEl.querySelector('#btn-activate-preset')?.addEventListener('click', async () => {
    setActivePresetId(preset.id);
    ctx.toast(`已切换生效预设：${preset.name}`, 'success', 1500);
    await paintLibrary(pageContainer, ctx);
  });

  bodyEl.querySelector('#btn-rename-preset')?.addEventListener('click', () => {
    ctx.openModal({
      title: '重命名预设',
      bodyHtml: `
        <div class="field">
          <label class="field-label" for="rename-preset-in">预设名称</label>
          <input type="text" id="rename-preset-in" class="input" value="${escapeHtml(preset.name)}" />
        </div>
      `,
      footerHtml: `
        <button type="button" class="btn btn-secondary btn-sm" data-modal-close>取消</button>
        <button type="button" class="btn btn-primary btn-sm" id="btn-rename-preset-ok">保存</button>
      `,
      onMount: (dialog) => {
        dialog.querySelector('#btn-rename-preset-ok').addEventListener('click', async () => {
          const val = dialog.querySelector('#rename-preset-in').value.trim();
          if (!val) return;
          preset.name = val;
          await db.put('presets', preset);
          ctx.closeModal();
          await paintLibrary(pageContainer, ctx);
        });
      }
    });
  });

  bodyEl.querySelector('#btn-delete-preset')?.addEventListener('click', async () => {
    const ok = await ctx.confirmModal({
      title: '删除预设',
      message: `确认删除预设「${preset.name}」吗？`,
      confirmText: '确认删除',
      danger: true
    });
    if (!ok) return;
    await db.delete('presets', preset.id);
    if (getActivePresetId() === preset.id) {
      setActivePresetId('');
    }
    selectedPresetId = '';
    ctx.toast('预设已删除', 'success');
    await paintLibrary(pageContainer, ctx);
  });

  bodyEl.querySelector('#btn-add-slot')?.addEventListener('click', () => {
    openSlotEditorModal(pageContainer, ctx, preset, -1);
  });

  bodyEl.querySelectorAll('[data-slot-up]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.getAttribute('data-slot-up'));
      if (idx <= 0) return;
      const tmp = preset.slots[idx - 1];
      preset.slots[idx - 1] = preset.slots[idx];
      preset.slots[idx] = tmp;
      await db.put('presets', preset);
      await paintLibrary(pageContainer, ctx);
    });
  });

  bodyEl.querySelectorAll('[data-slot-down]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.getAttribute('data-slot-down'));
      if (idx >= preset.slots.length - 1) return;
      const tmp = preset.slots[idx + 1];
      preset.slots[idx + 1] = preset.slots[idx];
      preset.slots[idx] = tmp;
      await db.put('presets', preset);
      await paintLibrary(pageContainer, ctx);
    });
  });

  bodyEl.querySelectorAll('[data-slot-toggle]').forEach((input) => {
    input.addEventListener('change', async () => {
      const idx = Number(input.getAttribute('data-slot-toggle'));
      if (!preset.slots[idx]) return;
      preset.slots[idx].enabled = input.checked;
      await db.put('presets', preset);
      await paintLibrary(pageContainer, ctx);
    });
  });

  bodyEl.querySelectorAll('[data-slot-edit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openSlotEditorModal(pageContainer, ctx, preset, Number(btn.getAttribute('data-slot-edit')));
    });
  });

  bodyEl.querySelectorAll('[data-slot-del]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.getAttribute('data-slot-del'));
      preset.slots.splice(idx, 1);
      await db.put('presets', preset);
      ctx.toast('已移除槽位', 'info', 1200);
      await paintLibrary(pageContainer, ctx);
    });
  });
}

function openSlotEditorModal(pageContainer, ctx, preset, index) {
  const existing = index >= 0 ? preset.slots[index] : null;
  const curType = existing?.type || 'custom';
  const curRole = existing?.role || 'system';

  ctx.openModal({
    title: existing ? '编辑上下文槽位' : '新增上下文槽位',
    size: 'lg',
    bodyHtml: `
      <div class="stack">
        <div class="field">
          <label class="field-label" for="slot-name">槽位名称 *</label>
          <input type="text" id="slot-name" class="input" value="${escapeHtml(existing?.name || '')}" placeholder="例如：文风与破限模块 / 思考链引导" />
        </div>

        <div class="grid-2">
          <div class="field">
            <label class="field-label" for="slot-type">槽位类型</label>
            <select id="slot-type" class="select">
              ${Object.entries(SLOT_TYPE_LABELS).map(([k, label]) => `
                <option value="${k}" ${curType === k ? 'selected' : ''}>${escapeHtml(label)} (${k})</option>
              `).join('')}
            </select>
          </div>
          <div class="field">
            <label class="field-label" for="slot-role">消息角色 (role)</label>
            <select id="slot-role" class="select">
              <option value="system" ${curRole === 'system' ? 'selected' : ''}>system</option>
              <option value="user" ${curRole === 'user' ? 'selected' : ''}>user</option>
              <option value="assistant" ${curRole === 'assistant' ? 'selected' : ''}>assistant</option>
            </select>
          </div>
        </div>

        <div class="field" id="slot-content-wrap">
          <label class="field-label" for="slot-content">提示词内容（custom 类型生效）</label>
          <textarea id="slot-content" class="textarea textarea-mono" rows="9" placeholder="填写该模块的系统提示词、文风要求或思维链格式...">${escapeHtml(existing?.content || '')}</textarea>
        </div>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary btn-sm" data-modal-close>取消</button>
      <button type="button" class="btn btn-primary btn-sm" id="btn-save-slot">保存槽位</button>
    `,
    onMount: (dialog) => {
      const typeSel = dialog.querySelector('#slot-type');
      const contentWrap = dialog.querySelector('#slot-content-wrap');
      const syncVisibility = () => {
        contentWrap.classList.toggle('hidden', typeSel.value !== 'custom');
      };
      syncVisibility();
      typeSel.addEventListener('change', syncVisibility);

      dialog.querySelector('#btn-save-slot').addEventListener('click', async () => {
        const name = dialog.querySelector('#slot-name').value.trim();
        if (!name) {
          ctx.toast('请填写槽位名称', 'warning');
          return;
        }
        const slotData = {
          id: existing?.id || uid('slot'),
          name,
          type: typeSel.value,
          role: dialog.querySelector('#slot-role').value,
          content: typeSel.value === 'custom' ? dialog.querySelector('#slot-content').value : '',
          enabled: existing ? existing.enabled !== false : true
        };
        if (!Array.isArray(preset.slots)) preset.slots = [];
        if (index >= 0) {
          preset.slots[index] = slotData;
        } else {
          preset.slots.push(slotData);
        }
        await db.put('presets', preset);
        ctx.closeModal();
        ctx.toast('槽位已保存', 'success', 1400);
        await paintLibrary(pageContainer, ctx);
      });
    }
  });
}
