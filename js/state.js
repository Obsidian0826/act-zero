// ============================================================================
// 第零幕 (ActZero) - 全局运行时状态中心
// 管理当前世界/存档缓存、流式 AbortController、待使用挂载道具队列与事件总线
// ============================================================================

import { db } from './db.js';
import { deepClone } from './utils.js';

const LAST_SAVE_STORAGE_KEY = 'actzero_last_save_id';
const ACTIVE_PRESET_STORAGE_KEY = 'actzero_active_preset_id';

const listeners = new Map();

export const appState = {
  settings: null,
  activeWorldId: '',
  activeSaveId: '',
  activePresetId: '',

  currentWorld: null,
  currentSave: null,
  currentNodes: [],
  currentMemories: [],

  isGenerating: false,
  isAuxRunning: false,
  auxRunningNodeId: '',
  abortController: null,

  // 待使用挂载道具队列: [{ id, name, type, count, desc }]
  mountedItems: [],

  // 流式渲染瞬态缓冲
  streaming: {
    active: false,
    nodeId: '',
    swipeIndex: 0,
    rawText: '',
    displayText: ''
  },

  // 从档案页事件轴跳转回正文时的高亮目标节点
  pendingScrollNodeId: '',

  // 界面状态
  ui: {
    navDrawerOpen: false,
    archiveDrawerOpen: false,
    oocOpen: false
  }
};

/**
 * 订阅状态事件
 * @param {string} eventName
 * @param {Function} callback
 * @returns {Function} 取消订阅函数
 */
export function subscribe(eventName, callback) {
  if (!listeners.has(eventName)) {
    listeners.set(eventName, new Set());
  }
  const bucket = listeners.get(eventName);
  bucket.add(callback);
  return () => {
    bucket.delete(callback);
  };
}

/**
 * 派发状态事件
 * @param {string} eventName
 * @param {any} [payload]
 */
export function emit(eventName, payload) {
  const bucket = listeners.get(eventName);
  if (!bucket) return;
  bucket.forEach((callback) => {
    try {
      callback(payload);
    } catch (err) {
      console.error(`[ActZero state] listener error on "${eventName}":`, err);
    }
  });
}

/**
 * 应用皮肤主题并同步 PWA 顶栏色值
 * @param {'day'|'night'} theme
 */
export function applyTheme(theme) {
  const resolved = theme === 'day' ? 'day' : 'night';
  document.documentElement.setAttribute('data-theme', resolved);
  const metaTheme = document.getElementById('meta-theme-color');
  if (metaTheme) {
    metaTheme.setAttribute('content', resolved === 'day' ? '#f6f3ec' : '#0f1117');
  }
  emit('theme:changed', resolved);
}

/**
 * 读取/保存上次游玩存档 ID
 */
export function getLastActiveSaveId() {
  try {
    return localStorage.getItem(LAST_SAVE_STORAGE_KEY) || '';
  } catch (_err) {
    return '';
  }
}

export function setLastActiveSaveId(saveId) {
  appState.activeSaveId = saveId || '';
  try {
    if (saveId) {
      localStorage.setItem(LAST_SAVE_STORAGE_KEY, saveId);
    } else {
      localStorage.removeItem(LAST_SAVE_STORAGE_KEY);
    }
  } catch (_err) {
    // 忽略
  }
}

/**
 * 读取/保存当前选中的预设 ID
 */
export function getActivePresetId() {
  if (appState.activePresetId) return appState.activePresetId;
  try {
    const saved = localStorage.getItem(ACTIVE_PRESET_STORAGE_KEY) || '';
    appState.activePresetId = saved;
    return saved;
  } catch (_err) {
    return '';
  }
}

export function setActivePresetId(presetId) {
  appState.activePresetId = presetId || '';
  try {
    if (presetId) {
      localStorage.setItem(ACTIVE_PRESET_STORAGE_KEY, presetId);
    } else {
      localStorage.removeItem(ACTIVE_PRESET_STORAGE_KEY);
    }
  } catch (_err) {
    // 忽略
  }
  emit('preset:changed', appState.activePresetId);
}

/**
 * 刷新全局 settings 缓存
 */
export async function refreshSettings() {
  const settings = await db.getSettings();
  appState.settings = settings;
  applyTheme(settings.theme);
  emit('settings:updated', settings);
  return settings;
}

/**
 * 加载指定存档到运行时上下文
 * @param {string} saveId
 */
export async function loadActiveSave(saveId) {
  if (!saveId) {
    appState.activeSaveId = '';
    appState.activeWorldId = '';
    appState.currentSave = null;
    appState.currentWorld = null;
    appState.currentNodes = [];
    appState.currentMemories = [];
    clearMountedItems();
    emit('save:loaded', null);
    return null;
  }

  const save = await db.get('saves', saveId);
  if (!save) {
    if (getLastActiveSaveId() === saveId) {
      setLastActiveSaveId('');
    }
    appState.currentSave = null;
    appState.currentWorld = null;
    appState.currentNodes = [];
    appState.currentMemories = [];
    emit('save:loaded', null);
    return null;
  }

  const [world, nodes, memories] = await Promise.all([
    db.get('worlds', save.worldId),
    db.getByIndex('nodes', 'saveId', save.id),
    db.getByIndex('memories', 'saveId', save.id)
  ]);

  nodes.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  memories.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

  const switchedSave = appState.activeSaveId !== save.id;

  appState.activeSaveId = save.id;
  appState.activeWorldId = save.worldId;
  appState.currentSave = save;
  appState.currentWorld = world;
  appState.currentNodes = nodes;
  appState.currentMemories = memories;
  setLastActiveSaveId(save.id);

  if (switchedSave) {
    appState.mountedItems = [];
  } else {
    reconcileMountedItemsWithInventory();
  }

  emit('save:loaded', { save, world, nodes, memories });
  return { save, world, nodes, memories };
}

/**
 * 同步校验挂载队列不超过当前行囊实际存量
 */
export function reconcileMountedItemsWithInventory() {
  if (!appState.currentSave || !Array.isArray(appState.currentSave.inventory)) {
    appState.mountedItems = [];
    emit('mounted:changed', appState.mountedItems);
    return;
  }
  const invMap = new Map();
  appState.currentSave.inventory.forEach((item) => {
    invMap.set(item.id, item);
  });

  const next = [];
  for (let i = 0; i < appState.mountedItems.length; i += 1) {
    const queued = appState.mountedItems[i];
    const invItem = invMap.get(queued.id);
    if (!invItem) continue;
    if (invItem.type === 'consumable') {
      const maxCount = Math.max(0, Number(invItem.count) || 0);
      if (maxCount <= 0) continue;
      next.push({
        id: invItem.id,
        name: invItem.name,
        type: invItem.type,
        count: Math.min(queued.count, maxCount),
        desc: invItem.desc || ''
      });
    } else {
      next.push({
        id: invItem.id,
        name: invItem.name,
        type: invItem.type,
        count: 1,
        desc: invItem.desc || ''
      });
    }
  }

  appState.mountedItems = next;
  emit('mounted:changed', appState.mountedItems);
}

/**
 * 获取某道具当前已挂载的数量
 * @param {string} itemId
 */
export function getMountedCount(itemId) {
  const found = appState.mountedItems.find((m) => m.id === itemId);
  return found ? found.count : 0;
}

/**
 * 将行囊道具挂载到输入栏待使用胶囊队列
 * @param {{ id: string, name: string, type: string, count: number, desc?: string }} item
 * @returns {{ ok: boolean, message: string }}
 */
export function mountItem(item) {
  if (!item || !item.id) {
    return { ok: false, message: '无效道具' };
  }

  const existing = appState.mountedItems.find((m) => m.id === item.id);
  const availableCount = Math.max(0, Number(item.count) || 0);

  if (item.type === 'consumable') {
    if (availableCount <= 0) {
      return { ok: false, message: `【${item.name}】库存不足` };
    }
    if (existing) {
      if (existing.count >= availableCount) {
        return { ok: false, message: `【${item.name}】已全部挂载（${availableCount} 件）` };
      }
      existing.count += 1;
    } else {
      appState.mountedItems.push({
        id: item.id,
        name: item.name,
        type: item.type,
        count: 1,
        desc: item.desc || ''
      });
    }
  } else {
    // 关键道具 / 被动道具每回合只需挂载 1 次声明触发
    if (existing) {
      return { ok: false, message: `【${item.name}】已在待使用队列中` };
    }
    appState.mountedItems.push({
      id: item.id,
      name: item.name,
      type: item.type || 'key',
      count: 1,
      desc: item.desc || ''
    });
  }

  emit('mounted:changed', deepClone(appState.mountedItems));
  return { ok: true, message: `已挂载【${item.name}】至本回合` };
}

/**
 * 卸载待使用队列中的道具
 * @param {string} itemId
 * @param {boolean} [removeAll]
 */
export function unmountItem(itemId, removeAll = false) {
  const idx = appState.mountedItems.findIndex((m) => m.id === itemId);
  if (idx === -1) return;

  if (removeAll || appState.mountedItems[idx].count <= 1) {
    appState.mountedItems.splice(idx, 1);
  } else {
    appState.mountedItems[idx].count -= 1;
  }

  emit('mounted:changed', deepClone(appState.mountedItems));
}

/**
 * 清空待使用挂载道具队列
 */
export function clearMountedItems() {
  appState.mountedItems = [];
  emit('mounted:changed', []);
}

/**
 * 中止当前正在进行的主 API 流式请求
 */
export function abortCurrentStream() {
  if (appState.abortController) {
    try {
      appState.abortController.abort();
    } catch (_err) {
      // 忽略中止异常
    }
    appState.abortController = null;
  }
}

/**
 * 通知所有监听方当前存档数据有更新（游玩页 / 档案页同步重绘）
 */
export function notifySaveMutated() {
  emit('save:mutated', {
    save: appState.currentSave,
    nodes: appState.currentNodes,
    memories: appState.currentMemories
  });
}
