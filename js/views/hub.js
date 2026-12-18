// ============================================================================
// 第零幕 (ActZero) - 快穿大厅首页
// 继续游玩入口、世界列表、新建世界弹窗（含 AI 辅助生成草稿）
// ============================================================================

import { db } from '../db.js';
import { appState, getLastActiveSaveId, loadActiveSave } from '../state.js';
import { resolveApiProfile } from '../api.js';
import { generateWorldDraftWithAI } from '../engine.js';
import { uid, escapeHtml, formatTime } from '../utils.js';

/**
 * 渲染快穿大厅首页
 * @param {HTMLElement} container
 * @param {Object} ctx
 */
export async function renderHubView(container, ctx) {
  ctx.setTopbar({
    title: '第零幕 · 快穿大厅',
    subtitle: 'ActZero 叙事位面中枢',
    showBack: false,
    actionsHtml: `
      <button type="button" class="btn btn-primary btn-xs" id="btn-topbar-new-world">
        + 新建位面
      </button>
    `,
    onMountActions: (el) => {
      const btn = el.querySelector('#btn-topbar-new-world');
      if (btn) {
        btn.addEventListener('click', () => openCreateWorldModal(container, ctx));
      }
    }
  });

  await paintHub(container, ctx);
}

/**
 * 拉取最新数据并绘制大厅页面
 */
async function paintHub(container, ctx) {
  const [worlds, saves, worldbooks, settings] = await Promise.all([
    db.getAll('worlds'),
    db.getAll('saves'),
    db.getAll('worldbooks'),
    db.getSettings()
  ]);

  const worldMap = new Map(worlds.map((w) => [w.id, w]));
  const savesByWorld = new Map();
  for (let i = 0; i < saves.length; i += 1) {
    const sv = saves[i];
    if (!savesByWorld.has(sv.worldId)) {
      savesByWorld.set(sv.worldId, []);
    }
    savesByWorld.get(sv.worldId).push(sv);
  }

  // 解析「继续游玩」目标存档：优先上次活跃存档，其次最近更新的存档
  const sortedSaves = [...saves].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  const lastId = appState.activeSaveId || getLastActiveSaveId();
  const resumeSave = sortedSaves.find((s) => s.id === lastId) || sortedSaves[0] || null;
  const resumeWorld = resumeSave ? (worldMap.get(resumeSave.worldId) || null) : null;

  const mainProfile = resolveApiProfile(settings, 'main');
  const apiReady = Boolean(mainProfile && mainProfile.baseUrl && mainProfile.model);

  const sortedWorlds = [...worlds].sort((a, b) => {
    const aLatest = Math.max(0, ...(savesByWorld.get(a.id) || []).map((s) => s.updatedAt || 0));
    const bLatest = Math.max(0, ...(savesByWorld.get(b.id) || []).map((s) => s.updatedAt || 0));
    return bLatest - aLatest;
  });

  container.innerHTML = `
    <div class="page-container stack-lg">
      ${!apiReady ? `
        <div class="card" style="border-color: var(--warning); background: var(--warning-soft);">
          <div class="row-between wrap">
            <div class="stack-sm" style="gap: 4px;">
              <strong style="color: var(--warning);">尚未配置主叙事 API</strong>
              <span class="text-sm text-secondary">请先前往「接口与设置」填写 OpenAI 兼容接口地址、密钥与模型名，即可开启 AI 快穿推演。</span>
            </div>
            <a href="#/settings" class="btn btn-primary btn-sm">前往配置</a>
          </div>
        </div>
      ` : ''}

      ${resumeSave ? renderResumeHero(resumeSave, resumeWorld) : renderWelcomeHero()}

      <div>
        <div class="section-heading">
          <h2>位面列表（${sortedWorlds.length}）</h2>
          <div class="row gap-xs">
            <a href="#/library" class="btn btn-ghost btn-xs">资产总库</a>
            <button type="button" class="btn btn-secondary btn-xs" id="btn-hub-new-world">+ 新建世界</button>
          </div>
        </div>

        ${sortedWorlds.length === 0 ? `
          <div class="empty-state">
            <p class="empty-state-title">还没有任何快穿位面</p>
            <p class="empty-state-desc">点击下方按钮创建一个位面世界，支持手动编写或由 AI 根据灵感一键生成世界草稿。</p>
            <button type="button" class="btn btn-primary btn-sm" id="btn-empty-new-world">+ 创建第一个位面</button>
          </div>
        ` : `
          <div class="grid-2" id="hub-world-grid">
            ${sortedWorlds.map((w) => renderWorldCard(w, savesByWorld.get(w.id) || [], worldbooks.length)).join('')}
          </div>
        `}
      </div>
    </div>
  `;

  // 绑定继续游玩按钮
  const resumeBtn = container.querySelector('#btn-resume-play');
  if (resumeBtn && resumeSave) {
    resumeBtn.addEventListener('click', async () => {
      await loadActiveSave(resumeSave.id);
      ctx.navigate(`#/play/${resumeSave.id}`);
    });
  }

  // 绑定新建世界按钮
  const bindNewBtn = (selector) => {
    const el = container.querySelector(selector);
    if (el) {
      el.addEventListener('click', () => openCreateWorldModal(container, ctx));
    }
  };
  bindNewBtn('#btn-hub-new-world');
  bindNewBtn('#btn-empty-new-world');
  bindNewBtn('#btn-welcome-new-world');

  // 绑定世界卡片交互
  container.querySelectorAll('[data-open-world]').forEach((card) => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      const worldId = card.getAttribute('data-open-world');
      if (worldId) ctx.navigate(`#/world/${worldId}`);
    });
  });

  container.querySelectorAll('[data-world-manage]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const worldId = btn.getAttribute('data-world-manage');
      if (worldId) ctx.navigate(`#/world/${worldId}`);
    });
  });

  container.querySelectorAll('[data-world-quickplay]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const saveId = btn.getAttribute('data-world-quickplay');
      if (saveId) {
        await loadActiveSave(saveId);
        ctx.navigate(`#/play/${saveId}`);
      }
    });
  });

  container.querySelectorAll('[data-world-delete]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const worldId = btn.getAttribute('data-world-delete');
      const target = worldMap.get(worldId);
      if (!target) return;
      const ok = await ctx.confirmModal({
        title: '删除位面世界',
        message: `确认删除位面「${target.name}」吗？\n该操作会一并删除其下属的所有存档、剧情节点与记忆，且不可撤销。`,
        confirmText: '确认删除',
        danger: true
      });
      if (!ok) return;
      await db.deleteWorldCascade(worldId);
      if (appState.activeWorldId === worldId) {
        await loadActiveSave('');
      }
      ctx.toast(`已删除位面「${target.name}」`, 'success');
      await paintHub(container, ctx);
    });
  });
}

function renderResumeHero(save, world) {
  const hudTime = save.hud?.time || '未记录时间';
  const hudLoc = save.hud?.location || '未记录地点';
  const modeLabel = save.mode === 'multi' ? '多人同行' : '单人独行';
  const playModeLabel = save.playMode === 'task' ? '任务模式' : '自由探索';
  const identityName = save.identitySnapshot?.disguiseName || save.identitySnapshot?.hostName || '宿主';

  return `
    <section class="card-hero stack">
      <div class="row-between wrap">
        <div class="row gap-xs wrap">
          <span class="badge badge-accent">继续游玩</span>
          <span class="badge">${escapeHtml(modeLabel)}</span>
          <span class="badge">${escapeHtml(playModeLabel)}</span>
        </div>
        <span class="card-meta">上次推进：${escapeHtml(formatTime(save.updatedAt))}</span>
      </div>

      <div>
        <h2 class="page-title" style="font-size: 20px;">${escapeHtml(world ? world.name : '未知位面')} · ${escapeHtml(save.name)}</h2>
        <p class="page-desc">
          身份：${escapeHtml(identityName)} ｜ 时间：${escapeHtml(hudTime)} ｜ 地点：${escapeHtml(hudLoc)}
        </p>
      </div>

      <div class="row gap-sm wrap">
        <button type="button" class="btn btn-primary" id="btn-resume-play">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"></polygon></svg>
          切入当前位面
        </button>
        ${world ? `<a href="#/world/${encodeURIComponent(world.id)}" class="btn btn-secondary btn-sm">管理该位面存档</a>` : ''}
        <a href="#/archives" class="btn btn-ghost btn-sm">查看位面档案</a>
      </div>
    </section>
  `;
}

function renderWelcomeHero() {
  return `
    <section class="card-hero stack">
      <div class="row gap-xs">
        <span class="badge badge-accent">ActZero · V1</span>
        <span class="badge">纯静态本地引擎</span>
      </div>
      <div>
        <h2 class="page-title" style="font-size: 20px;">欢迎抵达「第零幕」</h2>
        <p class="page-desc">
          先在「资产总库」打造宿主本体、马甲、队友与世界书，或在下方创建你的第一个快穿位面，开启双 API 叙事与实时状态结算。
        </p>
      </div>
      <div class="row gap-sm wrap">
        <button type="button" class="btn btn-primary btn-sm" id="btn-welcome-new-world">+ 新建快穿位面</button>
        <a href="#/library" class="btn btn-secondary btn-sm">进入资产总库</a>
        <a href="#/settings" class="btn btn-ghost btn-sm">配置 API 接口</a>
      </div>
    </section>
  `;
}

function renderWorldCard(world, worldSaves) {
  const latestSave = [...worldSaves].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0] || null;
  const wbCount = Array.isArray(world.worldbookIds) ? world.worldbookIds.length : 0;
  const openingCount = Array.isArray(world.openings) ? world.openings.length : 0;

  return `
    <article class="card card-interactive stack" data-open-world="${escapeHtml(world.id)}">
      <div class="row-between">
        <div class="row gap-xs flex-1" style="min-width: 0;">
          <h3 class="card-title truncate">${escapeHtml(world.name)}</h3>
          ${world.genre ? `<span class="badge badge-accent">${escapeHtml(world.genre)}</span>` : ''}
        </div>
        <button type="button" class="btn-icon btn-icon-sm text-danger" data-world-delete="${escapeHtml(world.id)}" title="删除位面" aria-label="删除位面">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="3 6 5 6 21 6"></polyline>
            <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
            <path d="M10 11v6"></path>
            <path d="M14 11v6"></path>
          </svg>
        </button>
      </div>

      <p class="text-sm text-secondary line-clamp-3" style="margin: 0; min-height: 40px;">
        ${escapeHtml(world.summary || '暂无位面简介，可进入管理页补充背景、开场白与世界书。')}
      </p>

      <div class="row gap-xs wrap">
        <span class="badge">${worldSaves.length} 个存档</span>
        <span class="badge">${openingCount} 个开场白</span>
        <span class="badge">${wbCount} 本世界书</span>
      </div>

      <div class="row-between" style="padding-top: 6px; border-top: 1px solid var(--border-subtle);">
        <span class="card-meta">
          ${latestSave ? `最近存档：${escapeHtml(formatTime(latestSave.updatedAt))}` : '尚未建立存档'}
        </span>
        <div class="row gap-xs">
          ${latestSave ? `<button type="button" class="btn btn-primary btn-xs" data-world-quickplay="${escapeHtml(latestSave.id)}">继续</button>` : ''}
          <button type="button" class="btn btn-secondary btn-xs" data-world-manage="${escapeHtml(world.id)}">进入位面</button>
        </div>
      </div>
    </article>
  `;
}

/**
 * 新建世界弹窗（支持 AI 辅助生成完整草稿）
 */
function openCreateWorldModal(container, ctx) {
  let draftedOpenings = [];
  let draftedStatSchema = [
    { key: 'sanity', label: '理智', defaultVal: 80 },
    { key: 'reputation', label: '声望', defaultVal: 20 }
  ];
  let draftedNpcs = [];

  const bodyHtml = `
    <div class="stack">
      <div class="card" style="background: var(--bg-surface-2); padding: 12px;">
        <div class="field">
          <label class="field-label" for="ai-world-idea">
            <span>AI 辅助生成世界草稿</span>
            <span class="badge badge-info">可选</span>
          </label>
          <div class="row gap-xs">
            <input type="text" id="ai-world-idea" class="input flex-1" placeholder="输入一句灵感，如：赛博修仙宗门卧底 / 民国老洋房豪门悬疑" />
            <button type="button" class="btn btn-secondary btn-sm" id="btn-ai-draft">AI 生成</button>
          </div>
          <span class="field-hint" id="ai-draft-status">生成后会自动填入名称、题材、简介、开场白、初始属性与初始 NPC。</span>
        </div>
      </div>

      <div class="grid-2">
        <div class="field">
          <label class="field-label" for="new-world-name">位面名称 *</label>
          <input type="text" id="new-world-name" class="input" placeholder="例如：雾港诡事录" />
        </div>
        <div class="field">
          <label class="field-label" for="new-world-genre">题材标签</label>
          <input type="text" id="new-world-genre" class="input" placeholder="例如：悬疑推理 / 豪门权谋" />
        </div>
      </div>

      <div class="field">
        <label class="field-label" for="new-world-summary">位面简介与核心矛盾</label>
        <textarea id="new-world-summary" class="textarea" rows="3" placeholder="简述该世界的时代背景、核心规则与冲突张力..."></textarea>
      </div>

      <div class="field">
        <label class="field-label" for="new-world-opening-title">默认开场白标题</label>
        <input type="text" id="new-world-opening-title" class="input" value="初临位面" />
      </div>

      <div class="field">
        <label class="field-label" for="new-world-opening-content">默认开场白正文</label>
        <textarea id="new-world-opening-content" class="textarea" rows="4" placeholder="切入该位面时的第一幕场景描写（可留空，稍后在单世界管理页细化或添加多个开场白）..."></textarea>
      </div>

      <div class="field">
        <label class="field-label" for="new-world-stats">初始数值结构（每行一条：键名,显示名,初始值）</label>
        <textarea id="new-world-stats" class="textarea textarea-mono" rows="3">sanity,理智,80
reputation,声望,20</textarea>
      </div>

      <div id="ai-draft-npc-preview" class="text-xs text-muted hidden"></div>
    </div>
  `;

  const footerHtml = `
    <button type="button" class="btn btn-secondary btn-sm" data-modal-close>取消</button>
    <button type="button" class="btn btn-primary btn-sm" id="btn-submit-new-world">创建并进入位面</button>
  `;

  ctx.openModal({
    title: '新建快穿位面',
    bodyHtml,
    footerHtml,
    size: 'lg',
    onMount: (dialog) => {
      const ideaInput = dialog.querySelector('#ai-world-idea');
      const aiBtn = dialog.querySelector('#btn-ai-draft');
      const aiStatus = dialog.querySelector('#ai-draft-status');
      const nameInput = dialog.querySelector('#new-world-name');
      const genreInput = dialog.querySelector('#new-world-genre');
      const summaryInput = dialog.querySelector('#new-world-summary');
      const opTitleInput = dialog.querySelector('#new-world-opening-title');
      const opContentInput = dialog.querySelector('#new-world-opening-content');
      const statsInput = dialog.querySelector('#new-world-stats');
      const npcPreview = dialog.querySelector('#ai-draft-npc-preview');
      const submitBtn = dialog.querySelector('#btn-submit-new-world');

      aiBtn.addEventListener('click', async () => {
        const idea = ideaInput.value.trim();
        if (!idea) {
          ctx.toast('请先输入一句世界灵感', 'warning');
          ideaInput.focus();
          return;
        }
        aiBtn.disabled = true;
        aiBtn.innerHTML = '<span class="spinner"></span> 生成中';
        aiStatus.textContent = '正在调用 AI 构思世界观、开场白与初始 NPC...';

        try {
          const draft = await generateWorldDraftWithAI(idea);
          nameInput.value = draft.name;
          genreInput.value = draft.genre;
          summaryInput.value = draft.summary;

          draftedOpenings = draft.openings || [];
          if (draftedOpenings.length > 0) {
            opTitleInput.value = draftedOpenings[0].title;
            opContentInput.value = draftedOpenings[0].content;
          }

          if (draft.statSchema && draft.statSchema.length > 0) {
            draftedStatSchema = draft.statSchema;
            statsInput.value = draft.statSchema
              .map((s) => `${s.key},${s.label},${s.defaultVal}`)
              .join('\n');
          }

          draftedNpcs = draft.initialNpcs || [];
          if (draftedNpcs.length > 0) {
            npcPreview.classList.remove('hidden');
            npcPreview.textContent = `已附带 ${draftedNpcs.length} 名 AI 生成的初始 NPC：${draftedNpcs.map((n) => `${n.name}（${n.role}）`).join('、')}`;
          }

          aiStatus.textContent = '草稿已填充完成，你可以直接修改细节后保存。';
          ctx.toast('世界草稿生成完成', 'success', 1800);
        } catch (err) {
          aiStatus.textContent = `生成失败：${err instanceof Error ? err.message : String(err)}`;
          ctx.toast(aiStatus.textContent, 'error', 3400);
        } finally {
          aiBtn.disabled = false;
          aiBtn.textContent = 'AI 生成';
        }
      });

      submitBtn.addEventListener('click', async () => {
        const name = nameInput.value.trim();
        if (!name) {
          ctx.toast('请填写位面名称', 'warning');
          nameInput.focus();
          return;
        }

        const parsedSchema = parseStatSchemaLines(statsInput.value);
        const openings = [];
        const firstTitle = opTitleInput.value.trim() || '初临位面';
        const firstContent = opContentInput.value.trim();

        if (firstContent) {
          openings.push({
            id: draftedOpenings[0]?.id || uid('op'),
            title: firstTitle,
            content: firstContent
          });
        }
        // 保留 AI 生成的其余开场白
        if (draftedOpenings.length > 1) {
          for (let i = 1; i < draftedOpenings.length; i += 1) {
            openings.push(draftedOpenings[i]);
          }
        }

        const newWorld = {
          id: uid('world'),
          name,
          genre: genreInput.value.trim(),
          summary: summaryInput.value.trim(),
          openings,
          worldbookIds: [],
          statSchema: parsedSchema.length > 0 ? parsedSchema : draftedStatSchema,
          initialNpcs: draftedNpcs,
          themeId: null,
          ruleSet: 'none'
        };

        await db.put('worlds', newWorld);
        ctx.closeModal();
        ctx.toast(`位面「${newWorld.name}」已创建`, 'success', 1800);
        ctx.navigate(`#/world/${newWorld.id}`);
      });
    }
  });
}

function parseStatSchemaLines(text) {
  const lines = String(text || '').split('\n');
  const schema = [];
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/[,，]/).map((s) => s.trim());
    const key = parts[0];
    if (!key) continue;
    const label = parts[1] || key;
    const num = Number(parts[2]);
    schema.push({
      key,
      label,
      defaultVal: Number.isFinite(num) ? num : 0
    });
  }
  return schema;
}
