// ============================================================================
// 第零幕 (ActZero) - 接口与设置中心
// 主/副 API 多方案一键切换、副 API 功能颗粒度开关、日夜皮肤、
// CoT 折叠标签与正则清洗、开发者请求日志、轻量 JSON 备份与恢复
// ============================================================================

import { db, STORE_NAMES } from '../db.js';
import { appState, applyTheme, refreshSettings, loadActiveSave, getLastActiveSaveId } from '../state.js';
import {
  AUX_MODE_SAME_AS_MAIN,
  AUX_MODE_DISABLED,
  testApiConnection,
  fetchAvailableModels
} from '../api.js';
import {
  uid,
  escapeHtml,
  formatDateTime,
  downloadJson,
  readFileAsText
} from '../utils.js';

let currentSettingsTab = 'api';

/**
 * 渲染接口与设置中心
 * @param {HTMLElement} container
 * @param {Object} ctx
 */
export async function renderSettingsView(container, ctx) {
  if (ctx.params?.tab) {
    currentSettingsTab = ctx.params.tab;
  }

  ctx.setTopbar({
    title: '接口与设置',
    subtitle: '双 API 调度、显示规则与本地数据管理',
    showBack: false
  });

  await paintSettings(container, ctx);
}

async function paintSettings(container, ctx) {
  const settings = await refreshSettings();

  const tabs = [
    { key: 'api', label: '接口中心' },
    { key: 'rules', label: '皮肤 / CoT / 正则' },
    { key: 'logs', label: '请求日志' },
    { key: 'backup', label: '轻量备份' }
  ];

  container.innerHTML = `
    <div class="page-container stack">
      <div class="tabs" role="tablist">
        ${tabs.map((t) => `
          <button type="button" class="tab-btn ${currentSettingsTab === t.key ? 'active' : ''}" data-set-tab="${t.key}">
            ${escapeHtml(t.label)}
          </button>
        `).join('')}
      </div>
      <div id="settings-tab-body"></div>
    </div>
  `;

  container.querySelectorAll('[data-set-tab]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      currentSettingsTab = btn.getAttribute('data-set-tab') || 'api';
      await paintSettings(container, ctx);
    });
  });

  const bodyEl = container.querySelector('#settings-tab-body');
  if (currentSettingsTab === 'rules') {
    renderRulesTab(bodyEl, container, ctx, settings);
  } else if (currentSettingsTab === 'logs') {
    await renderLogsTab(bodyEl, container, ctx);
  } else if (currentSettingsTab === 'backup') {
    await renderBackupTab(bodyEl, container, ctx);
  } else {
    renderApiTab(bodyEl, container, ctx, settings);
  }
}

/* ============================================================================
   Tab 1: 接口中心（主/副 API 方案切换 + 副 API 颗粒度开关）
   ============================================================================ */

function renderApiTab(bodyEl, pageContainer, ctx, settings) {
  const profiles = Array.isArray(settings.apiProfiles) ? settings.apiProfiles : [];
  const sw = settings.auxSwitches || { hud: true, stats: true, items: true, memory: true };

  bodyEl.innerHTML = `
    <div class="stack-lg">
      <!-- 主/副 API 一键切换区 -->
      <section class="card stack">
        <div class="row-between">
          <h3 class="card-title">主 / 副 API 通道分配</h3>
          <span class="badge badge-accent">双引擎架构</span>
        </div>

        <div class="grid-2">
          <div class="field">
            <label class="field-label" for="sel-main-api">主 API（专注文学正文流式生成）</label>
            <select id="sel-main-api" class="select">
              ${profiles.length === 0
                ? '<option value="">尚未添加 API 方案</option>'
                : profiles.map((p) => `
                  <option value="${escapeHtml(p.id)}" ${settings.activeMainApiId === p.id ? 'selected' : ''}>
                    ${escapeHtml(p.name || p.model)} (${escapeHtml(p.model)})
                  </option>
                `).join('')}
            </select>
          </div>

          <div class="field">
            <label class="field-label" for="sel-aux-api">副 API（异步状态结算与记忆整理）</label>
            <select id="sel-aux-api" class="select">
              <option value="${AUX_MODE_SAME_AS_MAIN}" ${(!settings.activeAuxApiId || settings.activeAuxApiId === AUX_MODE_SAME_AS_MAIN) ? 'selected' : ''}>
                跟随主 API 方案
              </option>
              <option value="${AUX_MODE_DISABLED}" ${settings.activeAuxApiId === AUX_MODE_DISABLED ? 'selected' : ''}>
                关闭副 API（纯手控模式）
              </option>
              ${profiles.map((p) => `
                <option value="${escapeHtml(p.id)}" ${settings.activeAuxApiId === p.id ? 'selected' : ''}>
                  ${escapeHtml(p.name || p.model)} (${escapeHtml(p.model)})
                </option>
              `).join('')}
            </select>
          </div>
        </div>
      </section>

      <!-- API 方案列表 -->
      <section class="card stack">
        <div class="row-between wrap">
          <div>
            <h3 class="card-title">已保存的 API 方案（${profiles.length}）</h3>
            <span class="text-xs text-muted">所有密钥仅存于本机浏览器 IndexedDB，直连你填写的 OpenAI 兼容端点。</span>
          </div>
          <button type="button" class="btn btn-primary btn-sm" id="btn-add-api-profile">+ 新增 API 方案</button>
        </div>

        ${profiles.length === 0 ? `
          <div class="empty-state" style="padding: 24px;">
            <p class="empty-state-title">还没有任何 API 方案</p>
            <p class="empty-state-desc">建议为主叙事配置文笔出色的模型，为副结算配置响应快、成本低的轻量模型。</p>
          </div>
        ` : `
          <div class="stack-sm">
            ${profiles.map((p) => {
              const isMain = settings.activeMainApiId === p.id || (!settings.activeMainApiId && profiles[0]?.id === p.id);
              const isAux = settings.activeAuxApiId === p.id;
              return `
                <div class="list-row wrap">
                  <div class="stack-sm flex-1" style="gap: 4px; min-width: 200px;">
                    <div class="row gap-xs wrap">
                      <strong>${escapeHtml(p.name || '未命名方案')}</strong>
                      ${isMain ? '<span class="badge badge-accent">主 API</span>' : ''}
                      ${isAux ? '<span class="badge badge-info">副 API</span>' : ''}
                    </div>
                    <div class="text-xs text-mono text-secondary truncate">${escapeHtml(p.model || '未填模型')}</div>
                    <div class="text-xs text-muted truncate">${escapeHtml(p.baseUrl || '')}</div>
                  </div>
                  <div class="row gap-xs wrap">
                    <button type="button" class="btn btn-secondary btn-xs" data-test-api="${escapeHtml(p.id)}">测速连通</button>
                    <button type="button" class="btn btn-secondary btn-xs" data-edit-api="${escapeHtml(p.id)}">编辑</button>
                    <button type="button" class="btn btn-danger btn-xs" data-del-api="${escapeHtml(p.id)}">删</button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `}
      </section>

      <!-- 副 API 功能颗粒度开关 -->
      <section class="card stack">
        <div>
          <h3 class="card-title">副 API 功能颗粒度开关</h3>
          <span class="text-xs text-muted">按需控制每轮正文结束后后台自动结算的项目。</span>
        </div>

        <div class="grid-2">
          ${renderAuxSwitchRow('hud', '环境 HUD 自动追踪', '自动更新时间、地点与当前在场人物列表', sw.hud)}
          ${renderAuxSwitchRow('stats', '数值变动结算', '按剧情进展增减宿主数值并弹 1.5s 悬浮提示', sw.stats)}
          ${renderAuxSwitchRow('items', '行囊道具结算', '自动入库新获物品（严格避开前端已硬扣道具）', sw.items)}
          ${renderAuxSwitchRow('memory', '位面记忆归档', '每推进 5 轮自动压缩总结阶段事件绑定到节点', sw.memory)}
        </div>
      </section>
    </div>
  `;

  bodyEl.querySelector('#sel-main-api')?.addEventListener('change', async (e) => {
    settings.activeMainApiId = e.target.value;
    await db.saveSettings(settings);
    await refreshSettings();
    ctx.toast('主 API 方案已切换', 'success', 1400);
    await paintSettings(pageContainer, ctx);
  });

  bodyEl.querySelector('#sel-aux-api')?.addEventListener('change', async (e) => {
    settings.activeAuxApiId = e.target.value;
    await db.saveSettings(settings);
    await refreshSettings();
    ctx.toast('副 API 方案已切换', 'success', 1400);
    await paintSettings(pageContainer, ctx);
  });

  bodyEl.querySelector('#btn-add-api-profile')?.addEventListener('click', () => {
    openApiProfileModal(pageContainer, ctx, settings, null);
  });

  bodyEl.querySelectorAll('[data-edit-api]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = profiles.find((p) => p.id === btn.getAttribute('data-edit-api'));
      if (target) openApiProfileModal(pageContainer, ctx, settings, target);
    });
  });

  bodyEl.querySelectorAll('[data-del-api]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-del-api');
      const target = profiles.find((p) => p.id === id);
      if (!target) return;
      const ok = await ctx.confirmModal({
        title: '删除 API 方案',
        message: `确认删除方案「${target.name}」吗？`,
        confirmText: '确认删除',
        danger: true
      });
      if (!ok) return;
      settings.apiProfiles = profiles.filter((p) => p.id !== id);
      if (settings.activeMainApiId === id) {
        settings.activeMainApiId = settings.apiProfiles[0]?.id || '';
      }
      if (settings.activeAuxApiId === id) {
        settings.activeAuxApiId = AUX_MODE_SAME_AS_MAIN;
      }
      await db.saveSettings(settings);
      await refreshSettings();
      ctx.toast('已删除 API 方案', 'success', 1400);
      await paintSettings(pageContainer, ctx);
    });
  });

  bodyEl.querySelectorAll('[data-test-api]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const target = profiles.find((p) => p.id === btn.getAttribute('data-test-api'));
      if (!target) return;
      const oldLabel = btn.textContent;
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner"></span>';
      const result = await testApiConnection(target);
      btn.disabled = false;
      btn.textContent = oldLabel;
      if (result.ok) {
        ctx.toast(`连通成功（${result.latencyMs}ms）：${result.reply}`, 'success', 2600);
      } else {
        ctx.toast(`连通失败：${result.error}`, 'error', 4000);
      }
    });
  });

  bodyEl.querySelectorAll('[data-aux-switch]').forEach((input) => {
    input.addEventListener('change', async () => {
      const key = input.getAttribute('data-aux-switch');
      settings.auxSwitches[key] = input.checked;
      await db.saveSettings(settings);
      await refreshSettings();
      ctx.toast('副 API 结算开关已更新', 'info', 1200);
    });
  });
}

function renderAuxSwitchRow(key, title, desc, checked) {
  return `
    <label class="switch-row" style="cursor: pointer;">
      <div class="stack-sm" style="gap: 2px;">
        <strong class="text-sm">${escapeHtml(title)}</strong>
        <span class="text-xs text-muted">${escapeHtml(desc)}</span>
      </div>
      <span class="switch">
        <input type="checkbox" data-aux-switch="${key}" ${checked ? 'checked' : ''} />
        <span class="switch-slider"></span>
      </span>
    </label>
  `;
}

function openApiProfileModal(pageContainer, ctx, settings, existing) {
  ctx.openModal({
    title: existing ? '编辑 API 方案' : '新增 API 方案',
    bodyHtml: `
      <div class="stack">
        <div class="field">
          <label class="field-label" for="api-name">方案别名 *</label>
          <input type="text" id="api-name" class="input" value="${escapeHtml(existing?.name || '')}" placeholder="例如：主力文笔模型 / 副结算 Flash" />
        </div>

        <div class="field">
          <label class="field-label" for="api-base">API Base URL *</label>
          <input type="url" id="api-base" class="input text-mono" value="${escapeHtml(existing?.baseUrl || '')}" placeholder="https://api.example.com/v1" />
          <span class="field-hint">自动兼容填写根域名、/v1 或完整 /v1/chat/completions 地址。</span>
        </div>

        <div class="field">
          <label class="field-label" for="api-key">API Key</label>
          <input type="password" id="api-key" class="input text-mono" value="${escapeHtml(existing?.apiKey || '')}" placeholder="sk-..." autocomplete="off" />
        </div>

        <div class="field">
          <label class="field-label" for="api-model">
            <span>模型 ID *</span>
            <button type="button" class="btn btn-ghost btn-xs" id="btn-fetch-models">拉取模型列表</button>
          </label>
          <input type="text" id="api-model" class="input text-mono" value="${escapeHtml(existing?.model || '')}" placeholder="例如：gemini-2.5-pro / deepseek-chat" list="api-model-datalist" />
          <datalist id="api-model-datalist"></datalist>
          <span class="field-hint" id="fetch-models-hint">可直接手动输入模型名，或点击右上角从服务端拉取候选列表。</span>
        </div>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary btn-sm" data-modal-close>取消</button>
      <button type="button" class="btn btn-primary btn-sm" id="btn-save-api-profile">保存方案</button>
    `,
    onMount: (dialog) => {
      const baseInput = dialog.querySelector('#api-base');
      const keyInput = dialog.querySelector('#api-key');
      const modelInput = dialog.querySelector('#api-model');
      const datalist = dialog.querySelector('#api-model-datalist');
      const hint = dialog.querySelector('#fetch-models-hint');
      const fetchBtn = dialog.querySelector('#btn-fetch-models');

      fetchBtn.addEventListener('click', async () => {
        const baseUrl = baseInput.value.trim();
        if (!baseUrl) {
          ctx.toast('请先填写 Base URL', 'warning');
          return;
        }
        fetchBtn.disabled = true;
        fetchBtn.textContent = '拉取中...';
        try {
          const models = await fetchAvailableModels({ baseUrl, apiKey: keyInput.value.trim() });
          datalist.innerHTML = models.map((m) => `<option value="${escapeHtml(m)}"></option>`).join('');
          hint.textContent = models.length > 0
            ? `已拉取 ${models.length} 个模型，点击上方输入框可下拉选取。`
            : '接口未返回模型列表，请手动填写模型 ID。';
          if (models.length > 0 && !modelInput.value.trim()) {
            modelInput.value = models[0];
          }
        } catch (err) {
          hint.textContent = `拉取失败：${err instanceof Error ? err.message : String(err)}`;
        } finally {
          fetchBtn.disabled = false;
          fetchBtn.textContent = '拉取模型列表';
        }
      });

      dialog.querySelector('#btn-save-api-profile').addEventListener('click', async () => {
        const name = dialog.querySelector('#api-name').value.trim();
        const baseUrl = baseInput.value.trim();
        const apiKey = keyInput.value.trim();
        const model = modelInput.value.trim();

        if (!name || !baseUrl || !model) {
          ctx.toast('请完整填写方案别名、Base URL 与模型 ID', 'warning');
          return;
        }

        if (existing) {
          existing.name = name;
          existing.baseUrl = baseUrl;
          existing.apiKey = apiKey;
          existing.model = model;
        } else {
          const newProfile = { id: uid('api'), name, baseUrl, apiKey, model };
          settings.apiProfiles.push(newProfile);
          if (!settings.activeMainApiId) {
            settings.activeMainApiId = newProfile.id;
          }
        }

        await db.saveSettings(settings);
        await refreshSettings();
        ctx.closeModal();
        ctx.toast('API 方案已保存', 'success', 1500);
        await paintSettings(pageContainer, ctx);
      });
    }
  });
}

/* ============================================================================
   Tab 2: 日夜主题、CoT 折叠标签与正则清洗规则
   ============================================================================ */

function renderRulesTab(bodyEl, pageContainer, ctx, settings) {
  const thinkTags = Array.isArray(settings.thinkTags) ? settings.thinkTags : [];
  const regexRules = Array.isArray(settings.regexRules) ? settings.regexRules : [];

  bodyEl.innerHTML = `
    <div class="stack-lg">
      <!-- 日夜皮肤切换 -->
      <section class="card stack">
        <h3 class="card-title">界面皮肤（V1 昼夜双皮肤）</h3>
        <div class="grid-2">
          <button type="button" class="card card-interactive ${settings.theme === 'night' ? '' : ''}" id="btn-theme-night" style="${settings.theme === 'night' ? 'border-color: var(--accent);' : ''}">
            <div class="row-between">
              <strong>夜间曜石 (night)</strong>
              ${settings.theme === 'night' ? '<span class="badge badge-accent">使用中</span>' : ''}
            </div>
            <p class="text-xs text-muted" style="margin: 6px 0 0 0; text-align: left;">深炭曜石底色配琥珀鎏金强调色，适合夜间长文沉浸阅读。</p>
          </button>

          <button type="button" class="card card-interactive" id="btn-theme-day" style="${settings.theme === 'day' ? 'border-color: var(--accent);' : ''}">
            <div class="row-between">
              <strong>昼间宣纸 (day)</strong>
              ${settings.theme === 'day' ? '<span class="badge badge-accent">使用中</span>' : ''}
            </div>
            <p class="text-xs text-muted" style="margin: 6px 0 0 0; text-align: left;">温润宣纸米白配深墨排版，强光环境下护眼无眩光。</p>
          </button>
        </div>
      </section>

      <!-- CoT 思维链折叠标签 -->
      <section class="card stack">
        <div class="row-between wrap">
          <div>
            <h3 class="card-title">CoT 思维链折叠标签</h3>
            <span class="text-xs text-muted">正文流渲染时会自动将以下起止标签内的推理内容收进可折叠面板。</span>
          </div>
          <button type="button" class="btn btn-secondary btn-xs" id="btn-add-think-tag">+ 新增标签对</button>
        </div>

        <div class="stack-sm">
          ${thinkTags.map((tag, idx) => `
            <div class="list-row wrap">
              <div class="row gap-xs text-mono text-sm">
                <span class="badge">${escapeHtml(tag.start)}</span>
                <span class="text-muted">...</span>
                <span class="badge">${escapeHtml(tag.end)}</span>
              </div>
              <button type="button" class="btn btn-danger btn-xs" data-del-think="${idx}">删除</button>
            </div>
          `).join('')}
        </div>
      </section>

      <!-- 正则清洗规则 -->
      <section class="card stack">
        <div class="row-between wrap">
          <div>
            <h3 class="card-title">正文正则清洗规则（${regexRules.length}）</h3>
            <span class="text-xs text-muted">用于过滤多余的格式标签、状态栏残留或替换特定标点（支持 /pattern/flags 写法）。</span>
          </div>
          <button type="button" class="btn btn-primary btn-xs" id="btn-add-regex">+ 新增正则规则</button>
        </div>

        ${regexRules.length === 0 ? `
          <div class="text-sm text-muted">暂未配置自定义正则规则。</div>
        ` : `
          <div class="stack-sm">
            ${regexRules.map((rule, idx) => `
              <div class="list-row wrap">
                <div class="stack-sm flex-1" style="gap: 3px; min-width: 180px;">
                  <strong>${escapeHtml(rule.name || '未命名规则')}</strong>
                  <div class="text-xs text-mono text-secondary truncate">匹配：${escapeHtml(rule.pattern)}</div>
                  <div class="text-xs text-mono text-muted truncate">替换为：${escapeHtml(rule.replacement || '（空字符串）')}</div>
                </div>
                <div class="row gap-xs">
                  <label class="switch">
                    <input type="checkbox" data-toggle-regex="${idx}" ${rule.enabled ? 'checked' : ''} />
                    <span class="switch-slider"></span>
                  </label>
                  <button type="button" class="btn btn-secondary btn-xs" data-edit-regex="${idx}">编辑</button>
                  <button type="button" class="btn btn-danger btn-xs" data-del-regex="${idx}">删</button>
                </div>
              </div>
            `).join('')}
          </div>
        `}
      </section>
    </div>
  `;

  bodyEl.querySelector('#btn-theme-night')?.addEventListener('click', async () => {
    settings.theme = 'night';
    await db.saveSettings(settings);
    applyTheme('night');
    await paintSettings(pageContainer, ctx);
  });

  bodyEl.querySelector('#btn-theme-day')?.addEventListener('click', async () => {
    settings.theme = 'day';
    await db.saveSettings(settings);
    applyTheme('day');
    await paintSettings(pageContainer, ctx);
  });

  bodyEl.querySelector('#btn-add-think-tag')?.addEventListener('click', () => {
    ctx.openModal({
      title: '新增 CoT 折叠标签对',
      bodyHtml: `
        <div class="grid-2">
          <div class="field">
            <label class="field-label" for="think-start">起始标签 *</label>
            <input type="text" id="think-start" class="input text-mono" placeholder="<thinking>" />
          </div>
          <div class="field">
            <label class="field-label" for="think-end">结束标签 *</label>
            <input type="text" id="think-end" class="input text-mono" placeholder="</thinking>" />
          </div>
        </div>
      `,
      footerHtml: `
        <button type="button" class="btn btn-secondary btn-sm" data-modal-close>取消</button>
        <button type="button" class="btn btn-primary btn-sm" id="btn-save-think-tag">添加</button>
      `,
      onMount: (dialog) => {
        dialog.querySelector('#btn-save-think-tag').addEventListener('click', async () => {
          const start = dialog.querySelector('#think-start').value.trim();
          const end = dialog.querySelector('#think-end').value.trim();
          if (!start || !end) {
            ctx.toast('起止标签均不能为空', 'warning');
            return;
          }
          settings.thinkTags.push({ start, end });
          await db.saveSettings(settings);
          await refreshSettings();
          ctx.closeModal();
          await paintSettings(pageContainer, ctx);
        });
      }
    });
  });

  bodyEl.querySelectorAll('[data-del-think]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.getAttribute('data-del-think'));
      settings.thinkTags.splice(idx, 1);
      await db.saveSettings(settings);
      await refreshSettings();
      await paintSettings(pageContainer, ctx);
    });
  });

  bodyEl.querySelector('#btn-add-regex')?.addEventListener('click', () => {
    openRegexModal(pageContainer, ctx, settings, -1);
  });

  bodyEl.querySelectorAll('[data-edit-regex]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openRegexModal(pageContainer, ctx, settings, Number(btn.getAttribute('data-edit-regex')));
    });
  });

  bodyEl.querySelectorAll('[data-toggle-regex]').forEach((input) => {
    input.addEventListener('change', async () => {
      const idx = Number(input.getAttribute('data-toggle-regex'));
      if (!settings.regexRules[idx]) return;
      settings.regexRules[idx].enabled = input.checked;
      await db.saveSettings(settings);
      await refreshSettings();
    });
  });

  bodyEl.querySelectorAll('[data-del-regex]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.getAttribute('data-del-regex'));
      settings.regexRules.splice(idx, 1);
      await db.saveSettings(settings);
      await refreshSettings();
      await paintSettings(pageContainer, ctx);
    });
  });
}

function openRegexModal(pageContainer, ctx, settings, index) {
  const existing = index >= 0 ? settings.regexRules[index] : null;
  ctx.openModal({
    title: existing ? '编辑正则清洗规则' : '新增正则清洗规则',
    bodyHtml: `
      <div class="stack">
        <div class="field">
          <label class="field-label" for="rx-name">规则名称 *</label>
          <input type="text" id="rx-name" class="input" value="${escapeHtml(existing?.name || '')}" placeholder="例如：清理残留状态标签" />
        </div>
        <div class="field">
          <label class="field-label" for="rx-pattern">正则表达式 *</label>
          <input type="text" id="rx-pattern" class="input text-mono" value="${escapeHtml(existing?.pattern || '')}" placeholder="/<status>[\\s\\S]*?<\\/status>/gi" />
        </div>
        <div class="field">
          <label class="field-label" for="rx-replace">替换文本（留空表示直接删除）</label>
          <input type="text" id="rx-replace" class="input text-mono" value="${escapeHtml(existing?.replacement || '')}" />
        </div>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn btn-secondary btn-sm" data-modal-close>取消</button>
      <button type="button" class="btn btn-primary btn-sm" id="btn-save-rx">保存规则</button>
    `,
    onMount: (dialog) => {
      dialog.querySelector('#btn-save-rx').addEventListener('click', async () => {
        const name = dialog.querySelector('#rx-name').value.trim();
        const pattern = dialog.querySelector('#rx-pattern').value.trim();
        const replacement = dialog.querySelector('#rx-replace').value;
        if (!name || !pattern) {
          ctx.toast('请填写规则名称与正则表达式', 'warning');
          return;
        }
        const record = {
          id: existing?.id || uid('rx'),
          name,
          pattern,
          replacement,
          enabled: existing ? Boolean(existing.enabled) : true
        };
        if (index >= 0) {
          settings.regexRules[index] = record;
        } else {
          settings.regexRules.push(record);
        }
        await db.saveSettings(settings);
        await refreshSettings();
        ctx.closeModal();
        await paintSettings(pageContainer, ctx);
      });
    }
  });
}

/* ============================================================================
   Tab 3: 开发者请求日志（最近 20 条）
   ============================================================================ */

async function renderLogsTab(bodyEl, pageContainer, ctx) {
  const logs = await db.getAll('logs');
  logs.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

  bodyEl.innerHTML = `
    <div class="stack">
      <div class="row-between wrap">
        <span class="text-sm text-secondary">仅保留最近 20 条主/副 API 请求与响应记录，便于核对上下文槽位与排查异常。</span>
        <div class="row gap-xs">
          <button type="button" class="btn btn-secondary btn-xs" id="btn-refresh-logs">刷新</button>
          <button type="button" class="btn btn-danger btn-xs" id="btn-clear-logs">清空日志</button>
        </div>
      </div>

      ${logs.length === 0 ? `
        <div class="empty-state">
          <p class="empty-state-title">暂无请求日志</p>
          <p class="empty-state-desc">发起对话、副 API 结算或接口测速后，请求详情会自动记录在此处。</p>
        </div>
      ` : `
        <div class="stack-sm">
          ${logs.map((log) => {
            const isOk = log.status === 'ok';
            const reqStr = typeof log.requestPayload === 'string'
              ? log.requestPayload
              : JSON.stringify(log.requestPayload, null, 2);
            return `
              <details class="card" style="padding: 12px 14px;">
                <summary style="cursor: pointer; list-style: none;" class="row-between wrap">
                  <div class="row gap-xs wrap">
                    <span class="badge ${log.type === 'main' ? 'badge-accent' : 'badge-info'}">${log.type === 'main' ? '主 API' : '副 API'}</span>
                    <span class="badge ${isOk ? 'badge-success' : 'badge-danger'}">${escapeHtml(log.status || 'unknown')}</span>
                    <span class="text-xs text-mono text-secondary">~${escapeHtml(String(log.tokenEstimate || 0))} tokens</span>
                  </div>
                  <span class="card-meta">${escapeHtml(formatDateTime(log.createdAt))}</span>
                </summary>
                <div class="stack-sm" style="margin-top: 12px;">
                  <div>
                    <div class="text-xs text-muted" style="margin-bottom: 4px;">Request Payload</div>
                    <pre class="code-block">${escapeHtml(reqStr || '')}</pre>
                  </div>
                  <div>
                    <div class="text-xs text-muted" style="margin-bottom: 4px;">Response Text</div>
                    <pre class="code-block">${escapeHtml(log.responseText || '')}</pre>
                  </div>
                </div>
              </details>
            `;
          }).join('')}
        </div>
      `}
    </div>
  `;

  bodyEl.querySelector('#btn-refresh-logs')?.addEventListener('click', async () => {
    await paintSettings(pageContainer, ctx);
  });

  bodyEl.querySelector('#btn-clear-logs')?.addEventListener('click', async () => {
    await db.clear('logs');
    ctx.toast('请求日志已清空', 'success', 1400);
    await paintSettings(pageContainer, ctx);
  });
}

/* ============================================================================
   Tab 4: 轻量 JSON 备份导出与导入
   ============================================================================ */

async function renderBackupTab(bodyEl, pageContainer, ctx) {
  const counts = {};
  for (let i = 0; i < STORE_NAMES.length; i += 1) {
    const name = STORE_NAMES[i];
    const rows = await db.getAll(name);
    counts[name] = rows.length;
  }

  bodyEl.innerHTML = `
    <div class="stack-lg">
      <section class="card stack">
        <h3 class="card-title">本地数据库概况（ActZeroDB v1）</h3>
        <div class="stat-grid">
          <div class="stat-box"><span class="stat-label">位面世界</span><span class="stat-value">${counts.worlds}</span></div>
          <div class="stat-box"><span class="stat-label">游玩存档</span><span class="stat-value">${counts.saves}</span></div>
          <div class="stat-box"><span class="stat-label">剧情节点</span><span class="stat-value">${counts.nodes}</span></div>
          <div class="stat-box"><span class="stat-label">位面记忆</span><span class="stat-value">${counts.memories}</span></div>
          <div class="stat-box"><span class="stat-label">角色档案</span><span class="stat-value">${counts.personas}</span></div>
          <div class="stat-box"><span class="stat-label">世界书</span><span class="stat-value">${counts.worldbooks}</span></div>
          <div class="stat-box"><span class="stat-label">叙事预设</span><span class="stat-value">${counts.presets}</span></div>
        </div>
      </section>

      <section class="card stack">
        <h3 class="card-title">导出轻量 JSON 备份</h3>
        <p class="text-sm text-secondary" style="margin: 0;">
          导出全部世界、存档、剧情节点、记忆、角色库、世界书与预设（默认剔除日志与 API Key，方便跨设备迁移或分享给亲友测试）。
        </p>

        <label class="switch-row" style="cursor: pointer;">
          <div>
            <strong class="text-sm">导出时一并包含 API Key</strong>
            <div class="text-xs text-muted">仅建议个人私有备份时开启；分享给他人前请保持关闭。</div>
          </div>
          <span class="switch">
            <input type="checkbox" id="chk-export-keys" />
            <span class="switch-slider"></span>
          </span>
        </label>

        <div>
          <button type="button" class="btn btn-primary btn-sm" id="btn-export-backup">下载 JSON 备份文件</button>
        </div>
      </section>

      <section class="card stack">
        <h3 class="card-title">从备份文件还原</h3>
        <p class="text-sm text-secondary" style="margin: 0;">
          导入 ActZero 导出的 JSON 备份会覆盖本机当前数据；若备份未包含 API Key，可勾选保留本机已填密钥。
        </p>

        <label class="switch-row" style="cursor: pointer;">
          <div>
            <strong class="text-sm">保留本机已有 API Key</strong>
            <div class="text-xs text-muted">当备份中的对应方案密钥为空时，自动沿用本机现有密钥。</div>
          </div>
          <span class="switch">
            <input type="checkbox" id="chk-preserve-keys" checked />
            <span class="switch-slider"></span>
          </span>
        </label>

        <div>
          <input type="file" id="input-import-backup" accept=".json,application/json" class="hidden" />
          <button type="button" class="btn btn-secondary btn-sm" id="btn-import-backup">选择备份文件导入</button>
        </div>
      </section>
    </div>
  `;

  bodyEl.querySelector('#btn-export-backup').addEventListener('click', async () => {
    const includeApiKeys = Boolean(bodyEl.querySelector('#chk-export-keys').checked);
    const data = await db.exportBackup({ includeApiKeys, includeLogs: false });
    const stamp = new Date().toISOString().slice(0, 10);
    downloadJson(`actzero-backup-${stamp}.json`, data);
    ctx.toast('备份文件已开始下载', 'success', 1800);
  });

  const fileInput = bodyEl.querySelector('#input-import-backup');
  bodyEl.querySelector('#btn-import-backup').addEventListener('click', () => fileInput.click());

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;

    try {
      const rawText = await readFileAsText(file);
      const parsed = JSON.parse(rawText);
      if (!parsed || parsed.app !== 'ActZero' || !parsed.data) {
        throw new Error('不是有效的 ActZero 备份文件');
      }

      const ok = await ctx.confirmModal({
        title: '确认还原备份',
        message: `即将导入备份文件「${file.name}」，这将覆盖当前浏览器中的 ActZeroDB 数据。是否继续？`,
        confirmText: '覆盖并还原',
        danger: true
      });
      if (!ok) return;

      const preserveApiKeys = Boolean(bodyEl.querySelector('#chk-preserve-keys').checked);
      await db.importBackup(parsed, { preserveApiKeys });
      await refreshSettings();

      const lastId = getLastActiveSaveId();
      await loadActiveSave(lastId);

      ctx.toast('备份已成功还原', 'success', 2200);
      await paintSettings(pageContainer, ctx);
    } catch (err) {
      ctx.toast(`导入失败：${err instanceof Error ? err.message : String(err)}`, 'error', 3600);
    }
  });
}
