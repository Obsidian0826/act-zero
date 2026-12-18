// ============================================================================
// 第零幕 (ActZero) - 应用入口、Hash 路由、顶栏、侧边抽屉、Toast 与模态框调度
// ============================================================================

import { db } from './db.js';
import {
  appState,
  subscribe,
  applyTheme,
  refreshSettings,
  loadActiveSave,
  getLastActiveSaveId
} from './state.js';
import { resolveApiProfile } from './api.js';
import { escapeHtml } from './utils.js';

import { renderHubView } from './views/hub.js';
import { renderWorldView } from './views/world.js';
import { renderLibraryView } from './views/library.js';
import { renderSettingsView } from './views/settings.js';
import { renderPlayView } from './views/play.js';
import { renderArchivesView, renderArchiveDrawerContent } from './views/archives.js';

let currentViewCleanup = null;
let currentRouteKey = 'hub';
let topbarBackHash = '#/hub';
let modalEscapeHandler = null;

// DOM 引用缓存
const dom = {
  viewRoot: document.getElementById('view-root'),
  topbarTitle: document.getElementById('topbar-title'),
  topbarSubtitle: document.getElementById('topbar-subtitle'),
  topbarActions: document.getElementById('topbar-actions'),
  btnDrawerToggle: document.getElementById('btn-drawer-toggle'),
  btnTopbarBack: document.getElementById('btn-topbar-back'),
  navDrawer: document.getElementById('nav-drawer'),
  drawerBackdrop: document.getElementById('drawer-backdrop'),
  btnDrawerClose: document.getElementById('btn-drawer-close'),
  drawerNav: document.getElementById('drawer-nav'),
  drawerActiveBadge: document.getElementById('drawer-active-badge'),
  drawerApiStatus: document.getElementById('drawer-api-status'),
  btnDrawerTheme: document.getElementById('btn-drawer-theme'),
  drawerThemeLabel: document.getElementById('drawer-theme-label'),
  archiveDrawer: document.getElementById('archive-drawer'),
  archiveDrawerBackdrop: document.getElementById('archive-drawer-backdrop'),
  archiveDrawerBody: document.getElementById('archive-drawer-body'),
  btnArchiveDrawerClose: document.getElementById('btn-archive-drawer-close'),
  modalRoot: document.getElementById('modal-root'),
  toastRoot: document.getElementById('toast-root')
};

/* ============================================================================
   全局悬浮 Toast 调度
   ============================================================================ */

/**
 * 弹出悬浮 Toast 提示
 * @param {string} message
 * @param {'info'|'success'|'warning'|'error'|'settlement'} [type]
 * @param {number} [duration]
 */
export function showToast(message, type = 'info', duration = 2600) {
  if (!message || !dom.toastRoot) return;

  const el = document.createElement('div');
  el.className = `toast toast-${type}`;

  let iconSvg = '';
  if (type === 'settlement') {
    iconSvg = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>';
  } else if (type === 'success') {
    iconSvg = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>';
  } else if (type === 'error') {
    iconSvg = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>';
  } else {
    iconSvg = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>';
  }

  el.innerHTML = `${iconSvg}<span>${escapeHtml(message)}</span>`;
  dom.toastRoot.appendChild(el);

  // 限制同屏最多 3 条 Toast，避免遮挡阅读
  while (dom.toastRoot.children.length > 3) {
    dom.toastRoot.removeChild(dom.toastRoot.firstChild);
  }

  const removeSelf = () => {
    if (!el.parentNode) return;
    el.classList.add('toast-leaving');
    setTimeout(() => {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 180);
  };

  el.addEventListener('click', removeSelf);
  setTimeout(removeSelf, Math.max(800, Number(duration) || 2600));
}

/* ============================================================================
   全局模态框调度
   ============================================================================ */

export function closeModal() {
  if (!dom.modalRoot) return;
  dom.modalRoot.classList.remove('open');
  dom.modalRoot.setAttribute('aria-hidden', 'true');
  dom.modalRoot.innerHTML = '';
  if (modalEscapeHandler) {
    window.removeEventListener('keydown', modalEscapeHandler);
    modalEscapeHandler = null;
  }
}

/**
 * 打开全局模态框
 * @param {Object} config
 * @param {string} config.title
 * @param {string} config.bodyHtml
 * @param {string} [config.footerHtml]
 * @param {'md'|'lg'} [config.size]
 * @param {(dialogEl: HTMLElement) => void} [config.onMount]
 */
export function openModal({ title = '', bodyHtml = '', footerHtml = '', size = 'md', onMount } = {}) {
  if (!dom.modalRoot) return;
  closeModal();

  const sizeClass = size === 'lg' ? ' modal-lg' : '';
  dom.modalRoot.innerHTML = `
    <div class="modal-dialog${sizeClass}" role="dialog" aria-modal="true">
      <div class="modal-header">
        <h3 class="modal-title">${escapeHtml(title)}</h3>
        <button class="btn-icon btn-icon-sm" type="button" data-modal-close aria-label="关闭弹窗">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="18" y1="6" x2="6" y2="18"></line>
            <line x1="6" y1="6" x2="18" y2="18"></line>
          </svg>
        </button>
      </div>
      <div class="modal-body">${bodyHtml}</div>
      ${footerHtml ? `<div class="modal-footer">${footerHtml}</div>` : ''}
    </div>
  `;

  dom.modalRoot.classList.add('open');
  dom.modalRoot.setAttribute('aria-hidden', 'false');

  const dialog = dom.modalRoot.querySelector('.modal-dialog');
  dom.modalRoot.querySelectorAll('[data-modal-close]').forEach((btn) => {
    btn.addEventListener('click', closeModal);
  });

  dom.modalRoot.onclick = (e) => {
    if (e.target === dom.modalRoot) {
      closeModal();
    }
  };

  modalEscapeHandler = (e) => {
    if (e.key === 'Escape') {
      closeModal();
    }
  };
  window.addEventListener('keydown', modalEscapeHandler);

  if (typeof onMount === 'function' && dialog) {
    onMount(dialog);
  }
}

/**
 * 确认弹窗 Promise 封装
 * @param {Object} opts
 * @returns {Promise<boolean>}
 */
export function confirmModal({ title = '请确认', message = '', confirmText = '确认', danger = false } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      closeModal();
      resolve(val);
    };

    openModal({
      title,
      bodyHtml: `<p class="text-secondary" style="margin:0;white-space:pre-wrap;line-height:1.65;">${escapeHtml(message)}</p>`,
      footerHtml: `
        <button type="button" class="btn btn-secondary btn-sm" id="btn-confirm-cancel">取消</button>
        <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'} btn-sm" id="btn-confirm-ok">${escapeHtml(confirmText)}</button>
      `,
      onMount: (dialog) => {
        const cancelBtn = dialog.querySelector('#btn-confirm-cancel');
        const okBtn = dialog.querySelector('#btn-confirm-ok');
        const closeBtn = dialog.querySelector('[data-modal-close]');
        if (cancelBtn) cancelBtn.addEventListener('click', () => done(false));
        if (closeBtn) closeBtn.addEventListener('click', () => done(false));
        if (okBtn) okBtn.addEventListener('click', () => done(true));
        dom.modalRoot.onclick = (e) => {
          if (e.target === dom.modalRoot) done(false);
        };
      }
    });
  });
}

/* ============================================================================
   左侧导航抽屉 & 右侧档案抽屉控制
   ============================================================================ */

function setNavDrawerOpen(open) {
  appState.ui.navDrawerOpen = Boolean(open);
  dom.navDrawer.classList.toggle('open', appState.ui.navDrawerOpen);
  dom.drawerBackdrop.classList.toggle('open', appState.ui.navDrawerOpen);
  dom.navDrawer.setAttribute('aria-hidden', String(!appState.ui.navDrawerOpen));
  dom.drawerBackdrop.setAttribute('aria-hidden', String(!appState.ui.navDrawerOpen));
}

export function closeArchiveDrawer() {
  appState.ui.archiveDrawerOpen = false;
  dom.archiveDrawer.classList.remove('open');
  dom.archiveDrawerBackdrop.classList.remove('open');
  dom.archiveDrawer.setAttribute('aria-hidden', 'true');
  dom.archiveDrawerBackdrop.setAttribute('aria-hidden', 'true');
}

export async function refreshArchiveDrawer() {
  if (!appState.ui.archiveDrawerOpen || !dom.archiveDrawerBody) return;
  await renderArchiveDrawerContent(dom.archiveDrawerBody, buildViewContext('archives', {}));
}

export async function openArchiveDrawer(initialTab = 'status') {
  setNavDrawerOpen(false);
  appState.ui.archiveDrawerOpen = true;
  dom.archiveDrawer.classList.add('open');
  dom.archiveDrawerBackdrop.classList.add('open');
  dom.archiveDrawer.setAttribute('aria-hidden', 'false');
  dom.archiveDrawerBackdrop.setAttribute('aria-hidden', 'false');
  await renderArchiveDrawerContent(
    dom.archiveDrawerBody,
    buildViewContext('archives', { tab: initialTab, isDrawer: true })
  );
}

/**
 * 同步抽屉中的 API 配置状态、进行中徽章与主题按钮文字
 */
function syncDrawerChrome() {
  const settings = appState.settings;
  const mainProfile = resolveApiProfile(settings, 'main');
  const dot = dom.drawerApiStatus?.querySelector('.status-dot');
  const txt = dom.drawerApiStatus?.querySelector('.drawer-status-text');

  if (dot && txt) {
    if (mainProfile && mainProfile.baseUrl && mainProfile.model) {
      dot.className = 'status-dot online';
      txt.textContent = `主接口：${mainProfile.name || mainProfile.model}`;
    } else {
      dot.className = 'status-dot warn';
      txt.textContent = '未配置主 API';
    }
  }

  if (dom.drawerActiveBadge) {
    const hasSave = Boolean(appState.activeSaveId || getLastActiveSaveId());
    dom.drawerActiveBadge.classList.toggle('hidden', !hasSave);
  }

  if (dom.drawerThemeLabel) {
    const isDay = settings?.theme === 'day';
    dom.drawerThemeLabel.textContent = isDay ? '切换夜间皮肤' : '切换昼间皮肤';
  }

  if (dom.drawerNav) {
    dom.drawerNav.querySelectorAll('.drawer-link').forEach((link) => {
      const target = link.getAttribute('data-route');
      const active = target === currentRouteKey || (currentRouteKey === 'world' && target === 'hub');
      link.classList.toggle('active', active);
    });
  }
}

/* ============================================================================
   顶栏调度与路由引擎
   ============================================================================ */

/**
 * 由各页面调用配置顶部栏标题、返回键与右侧快捷按钮
 */
function setTopbar({
  title = '第零幕',
  subtitle = '',
  showBack = false,
  backHash = '#/hub',
  actionsHtml = '',
  onMountActions = null
} = {}) {
  dom.topbarTitle.textContent = title;
  if (subtitle) {
    dom.topbarSubtitle.textContent = subtitle;
    dom.topbarSubtitle.classList.remove('hidden');
  } else {
    dom.topbarSubtitle.textContent = '';
    dom.topbarSubtitle.classList.add('hidden');
  }

  topbarBackHash = backHash;
  dom.btnTopbarBack.classList.toggle('hidden', !showBack);
  dom.btnDrawerToggle.classList.toggle('hidden', showBack);

  dom.topbarActions.innerHTML = actionsHtml || '';
  if (typeof onMountActions === 'function') {
    onMountActions(dom.topbarActions);
  }
}

/**
 * 编程式跳转 Hash 路由
 * @param {string} hash
 */
export function navigate(hash) {
  const normalized = hash.startsWith('#') ? hash : `#${hash}`;
  if (window.location.hash === normalized) {
    void handleRouteChange();
  } else {
    window.location.hash = normalized;
  }
}

function buildViewContext(route, params) {
  return {
    route,
    params,
    navigate,
    setTopbar,
    toast: showToast,
    openModal,
    closeModal,
    confirmModal,
    openArchiveDrawer,
    closeArchiveDrawer,
    refreshArchiveDrawer
  };
}

/**
 * 解析当前 Hash 路由
 */
function parseHashRoute() {
  const raw = (window.location.hash || '#/hub').replace(/^#\/?/, '');
  const [pathPart, queryPart] = raw.split('?');
  const segments = pathPart.split('/').filter(Boolean).map((s) => decodeURIComponent(s));
  const query = {};

  if (queryPart) {
    const sp = new URLSearchParams(queryPart);
    sp.forEach((v, k) => {
      query[k] = v;
    });
  }

  const head = segments[0] || 'hub';
  const arg1 = segments[1] || '';

  if (head === 'world' && arg1) {
    return { route: 'world', params: { worldId: arg1, ...query } };
  }
  if (head === 'play') {
    return { route: 'play', params: { saveId: arg1 || '', ...query } };
  }
  if (head === 'archives') {
    return { route: 'archives', params: { tab: arg1 || query.tab || 'status', ...query } };
  }
  if (head === 'library') {
    return { route: 'library', params: { tab: arg1 || query.tab || 'personas', ...query } };
  }
  if (head === 'settings') {
    return { route: 'settings', params: { tab: arg1 || query.tab || 'api', ...query } };
  }
  return { route: 'hub', params: { ...query } };
}

/**
 * 路由分发器
 */
async function handleRouteChange() {
  setNavDrawerOpen(false);
  closeArchiveDrawer();
  closeModal();

  if (typeof currentViewCleanup === 'function') {
    try {
      currentViewCleanup();
    } catch (_err) {
      // 忽略清理异常
    }
    currentViewCleanup = null;
  }

  const { route, params } = parseHashRoute();
  currentRouteKey = route;
  syncDrawerChrome();

  dom.viewRoot.classList.toggle('view-play-mode', route === 'play');
  dom.viewRoot.scrollTop = 0;

  const ctx = buildViewContext(route, params);

  try {
    let cleanup = null;
    switch (route) {
      case 'world':
        cleanup = await renderWorldView(dom.viewRoot, ctx);
        break;
      case 'library':
        cleanup = await renderLibraryView(dom.viewRoot, ctx);
        break;
      case 'settings':
        cleanup = await renderSettingsView(dom.viewRoot, ctx);
        break;
      case 'play':
        cleanup = await renderPlayView(dom.viewRoot, ctx);
        break;
      case 'archives':
        cleanup = await renderArchivesView(dom.viewRoot, ctx);
        break;
      case 'hub':
      default:
        cleanup = await renderHubView(dom.viewRoot, ctx);
        break;
    }
    if (typeof cleanup === 'function') {
      currentViewCleanup = cleanup;
    }
  } catch (err) {
    console.error('[ActZero router] view render error:', err);
    dom.viewRoot.innerHTML = `
      <div class="page-container">
        <div class="empty-state">
          <p class="empty-state-title">页面加载遇到异常</p>
          <p class="empty-state-desc">${escapeHtml(err instanceof Error ? err.message : String(err))}</p>
          <a href="#/hub" class="btn btn-primary btn-sm">返回快穿大厅</a>
        </div>
      </div>
    `;
  }
}

/* ============================================================================
   全局交互绑定与启动引导
   ============================================================================ */

function bindGlobalEvents() {
  dom.btnDrawerToggle.addEventListener('click', () => setNavDrawerOpen(true));
  dom.btnDrawerClose.addEventListener('click', () => setNavDrawerOpen(false));
  dom.drawerBackdrop.addEventListener('click', () => setNavDrawerOpen(false));

  dom.btnTopbarBack.addEventListener('click', () => {
    navigate(topbarBackHash || '#/hub');
  });

  dom.btnArchiveDrawerClose.addEventListener('click', closeArchiveDrawer);
  dom.archiveDrawerBackdrop.addEventListener('click', closeArchiveDrawer);

  // 快捷皮肤切换
  dom.btnDrawerTheme.addEventListener('click', async () => {
    const current = appState.settings || (await db.getSettings());
    const nextTheme = current.theme === 'day' ? 'night' : 'day';
    const updated = await db.saveSettings({ ...current, theme: nextTheme });
    appState.settings = updated;
    applyTheme(nextTheme);
    syncDrawerChrome();
    showToast(nextTheme === 'day' ? '已切换至昼间宣纸皮肤' : '已切换至夜间曜石皮肤', 'info', 1400);
  });

  // 订阅状态中心事件
  subscribe('toast', (payload) => {
    if (payload && payload.message) {
      showToast(payload.message, payload.type || 'info', payload.duration || 2600);
    }
  });

  subscribe('settings:updated', syncDrawerChrome);
  subscribe('save:loaded', syncDrawerChrome);
  subscribe('theme:changed', syncDrawerChrome);
  subscribe('save:mutated', () => {
    if (appState.ui.archiveDrawerOpen) {
      void refreshArchiveDrawer();
    }
  });

  window.addEventListener('hashchange', () => {
    void handleRouteChange();
  });
}

async function bootstrap() {
  try {
    await db.init();
    await refreshSettings();

    // 尝试恢复上次游玩存档到内存态（不强制跳走）
    const lastSaveId = getLastActiveSaveId();
    if (lastSaveId) {
      await loadActiveSave(lastSaveId);
    }

    bindGlobalEvents();
    syncDrawerChrome();

    if (!window.location.hash) {
      window.location.hash = '#/hub';
    } else {
      await handleRouteChange();
    }
  } catch (err) {
    console.error('[ActZero bootstrap] fatal error:', err);
    dom.viewRoot.innerHTML = `
      <div class="page-container">
        <div class="empty-state">
          <p class="empty-state-title">ActZeroDB 初始化失败</p>
          <p class="empty-state-desc">请确认浏览器未禁用 IndexedDB（隐私无痕模式可能受限）。错误：${escapeHtml(err instanceof Error ? err.message : String(err))}</p>
        </div>
      </div>
    `;
  }
}

void bootstrap();
