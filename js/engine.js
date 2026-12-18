// ============================================================================
// 第零幕 (ActZero) - 回合状态机引擎
// 主 API 流式生成与选项解析 -> 副 API 异步静默结算（HUD/数值/防重扣/记忆）
// 节点树 SL 回档快照还原、Swipe 重 roll（不重扣道具）与单轮重新结算
// ============================================================================

import { db, createDefaultPreset } from './db.js';
import {
  appState,
  emit,
  clearMountedItems,
  reconcileMountedItemsWithInventory,
  notifySaveMutated,
  getActivePresetId,
  abortCurrentStream
} from './state.js';
import {
  resolveApiProfile,
  streamChatCompletion,
  chatCompletion
} from './api.js';
import {
  getBranchNodes,
  getBranchMemories,
  parseAssistantOutput,
  assembleMainPrompt,
  buildAuxSettlementMessages,
  buildMemoryConsolidationMessages,
  buildWorldDraftMessages
} from './prompt.js';
import { uid, deepClone, extractJsonFromText } from './utils.js';

const AUTO_MEMORY_TURN_INTERVAL = 5;

/**
 * 派发全局 Toast 事件（由 main.js 统一渲染）
 */
function notifyToast(message, type = 'info', duration = 2600) {
  emit('toast', { message, type, duration });
}

/**
 * 从当前存档提取精准快照，用于挂载到节点实现 SL 回档还原
 * @param {Object} save
 */
export function createSnapshotFromSave(save) {
  return deepClone({
    hud: save?.hud || { time: '', location: '', present: [] },
    stats: save?.stats || {},
    inventory: Array.isArray(save?.inventory) ? save.inventory : [],
    npcs: Array.isArray(save?.npcs) ? save.npcs : []
  });
}

/**
 * 将快照写回存档对象
 */
function applySnapshotToSave(save, snapshot) {
  if (!save || !snapshot) return;
  const cloned = deepClone(snapshot);
  save.hud = cloned.hud || { time: '', location: '', present: [] };
  save.stats = cloned.stats || {};
  save.inventory = Array.isArray(cloned.inventory) ? cloned.inventory : [];
  save.npcs = Array.isArray(cloned.npcs) ? cloned.npcs : [];
}

/**
 * 获取当前激活的预设（找不到则回退第一条或默认预设）
 */
async function resolveActivePreset() {
  const presets = await db.getAll('presets');
  const activeId = getActivePresetId();
  if (activeId) {
    const found = presets.find((p) => p.id === activeId);
    if (found) return found;
  }
  if (presets.length > 0) return presets[0];
  const fallback = createDefaultPreset();
  await db.put('presets', fallback);
  return fallback;
}

/**
 * 加载当前世界绑定的世界书列表
 */
async function loadBoundWorldbooks(world) {
  if (!world || !Array.isArray(world.worldbookIds) || world.worldbookIds.length === 0) {
    return [];
  }
  const allBooks = await db.getAll('worldbooks');
  const idSet = new Set(world.worldbookIds);
  return allBooks.filter((b) => idSet.has(b.id));
}

/**
 * 在内存列表中更新或追加节点，并写入 IndexedDB
 */
async function upsertNode(node) {
  await db.put('nodes', node);
  const idx = appState.currentNodes.findIndex((n) => n.id === node.id);
  if (idx >= 0) {
    appState.currentNodes[idx] = node;
  } else {
    appState.currentNodes.push(node);
  }
  return node;
}

/**
 * 根据父节点快照与当前背包构造道具元数据映射，供 Swipe 与指令注入查询效果说明
 */
function buildItemMetaMap(usedItems, sourceInventories = []) {
  const metaMap = new Map();
  if (!Array.isArray(usedItems)) return metaMap;

  for (let i = 0; i < usedItems.length; i += 1) {
    const u = usedItems[i];
    if (!u || !u.id) continue;
    for (let s = 0; s < sourceInventories.length; s += 1) {
      const inv = sourceInventories[s];
      if (!Array.isArray(inv)) continue;
      const found = inv.find((item) => item.id === u.id || item.name === u.name);
      if (found) {
        metaMap.set(u.id, { desc: found.desc || '', type: found.type || 'consumable' });
        break;
      }
    }
  }
  return metaMap;
}

/**
 * 计算当前分支距离上一次记忆总结已经推进了多少个助手回合
 */
function countTurnsSinceLastMemory(branchNodes, branchMemories) {
  const assistantNodes = branchNodes.filter((n) => n.role === 'assistant');
  if (assistantNodes.length <= 1) return 0; // 开场白不计入

  if (!branchMemories || branchMemories.length === 0) {
    return assistantNodes.length - 1;
  }

  const lastMem = branchMemories[branchMemories.length - 1];
  if (!lastMem.nodeId) {
    return assistantNodes.length - 1;
  }

  const anchorIdx = assistantNodes.findIndex((n) => n.id === lastMem.nodeId);
  if (anchorIdx === -1) {
    return assistantNodes.length - 1;
  }
  return Math.max(0, assistantNodes.length - 1 - anchorIdx);
}

/**
 * 创建新存档时的初始开场白根节点
 * @param {Object} save
 * @param {string} openingText
 */
export async function createOpeningNodeForSave(save, openingText) {
  const settings = appState.settings || (await db.getSettings());
  const parsed = parseAssistantOutput(openingText || '', settings, false);
  const rootNode = {
    id: uid('node'),
    saveId: save.id,
    parentId: null,
    role: 'assistant',
    userInput: '',
    ooc: '',
    usedItems: [],
    swipes: [
      {
        text: parsed.text || openingText || '位面锚点已就绪。',
        rawText: openingText || '位面锚点已就绪。',
        options: parsed.options,
        auxSettled: true,
        settlement: null
      }
    ],
    activeSwipe: 0,
    stateSnapshot: createSnapshotFromSave(save),
    createdAt: Date.now()
  };

  save.activeNodeId = rootNode.id;
  save.updatedAt = Date.now();
  await db.put('nodes', rootNode);
  await db.put('saves', save);
  return rootNode;
}

/**
 * 核心入口：玩家发送本回合行动（可选带挂载道具与 OOC 指令）
 * @param {{ text?: string, ooc?: string }} input
 */
export async function sendPlayerTurn({ text = '', ooc = '' } = {}) {
  if (appState.isGenerating) {
    notifyToast('主叙事正在生成中，请稍候或先点击停止', 'warning');
    return null;
  }

  const save = appState.currentSave;
  const world = appState.currentWorld;
  if (!save) {
    notifyToast('当前未加载任何存档', 'error');
    return null;
  }

  const settings = appState.settings || (await db.getSettings());
  const mainProfile = resolveApiProfile(settings, 'main');
  if (!mainProfile || !mainProfile.baseUrl || !mainProfile.model) {
    notifyToast('请先在「接口与设置」中配置主 API 方案', 'error', 3200);
    return null;
  }

  const trimmedText = String(text || '').trim();
  const trimmedOoc = String(ooc || '').trim();
  const queuedItems = deepClone(appState.mountedItems || []);

  if (!trimmedText && queuedItems.length === 0 && !trimmedOoc) {
    notifyToast('请输入行动内容、选择选项或挂载道具', 'warning');
    return null;
  }

  // 1. 记录扣减前的道具说明，并执行前端硬扣（仅消耗品扣减库存）
  const preInventoryCopy = deepClone(save.inventory || []);
  const usedItemsRecord = [];
  const itemMetaMap = new Map();

  for (let i = 0; i < queuedItems.length; i += 1) {
    const q = queuedItems[i];
    const invIdx = save.inventory.findIndex((it) => it.id === q.id);
    if (invIdx === -1) continue;

    const invItem = save.inventory[invIdx];
    const useQty = invItem.type === 'consumable'
      ? Math.min(Math.max(1, Number(q.count) || 1), Math.max(0, Number(invItem.count) || 0))
      : 1;

    if (invItem.type === 'consumable') {
      if (useQty <= 0) continue;
      invItem.count = Math.max(0, (Number(invItem.count) || 0) - useQty);
      if (invItem.count <= 0) {
        save.inventory.splice(invIdx, 1);
      }
    }

    usedItemsRecord.push({
      id: invItem.id,
      name: invItem.name,
      count: useQty
    });
    itemMetaMap.set(invItem.id, {
      desc: invItem.desc || q.desc || '',
      type: invItem.type || 'consumable'
    });
  }

  // 清空挂载胶囊
  clearMountedItems();

  // 2. 创建玩家行动节点（保存硬扣后的状态快照，Swipe 重 roll 将以此为基准，绝不重扣）
  const now = Date.now();
  const userNode = {
    id: uid('node'),
    saveId: save.id,
    parentId: save.activeNodeId || null,
    role: 'user',
    userInput: trimmedText,
    ooc: trimmedOoc,
    usedItems: usedItemsRecord,
    swipes: [],
    activeSwipe: 0,
    stateSnapshot: createSnapshotFromSave(save),
    createdAt: now
  };

  // 3. 预创建助手叙事节点
  const assistantNode = {
    id: uid('node'),
    saveId: save.id,
    parentId: userNode.id,
    role: 'assistant',
    userInput: '',
    ooc: '',
    usedItems: [],
    swipes: [
      {
        text: '',
        rawText: '',
        options: [],
        auxSettled: false,
        settlement: null
      }
    ],
    activeSwipe: 0,
    stateSnapshot: createSnapshotFromSave(save),
    createdAt: now + 1
  };

  save.activeNodeId = assistantNode.id;
  save.updatedAt = Date.now();

  await upsertNode(userNode);
  await upsertNode(assistantNode);
  await db.put('saves', save);
  notifySaveMutated();

  // 4. 启动主 API 流式生成
  return runMainGenerationForNode(assistantNode.id, 0, {
    isContinue: false,
    itemMetaMap,
    fallbackInventories: [preInventoryCopy, save.inventory]
  });
}

/**
 * 内部核心：针对指定助手节点与指定 swipe 槽位执行主 API 流式生成，完成后异步触发副 API 结算
 */
async function runMainGenerationForNode(assistantNodeId, swipeIndex, options = {}) {
  const save = appState.currentSave;
  const world = appState.currentWorld;
  const settings = appState.settings || (await db.getSettings());
  const mainProfile = resolveApiProfile(settings, 'main');

  if (!save || !mainProfile) {
    notifyToast('主 API 未就绪', 'error');
    return null;
  }

  const assistantNode = appState.currentNodes.find((n) => n.id === assistantNodeId);
  if (!assistantNode || assistantNode.role !== 'assistant') {
    return null;
  }

  const parentUserNode = assistantNode.parentId
    ? appState.currentNodes.find((n) => n.id === assistantNode.parentId) || null
    : null;

  // 用于构造历史消息的分支：若续写则包含当前节点，否则截止到当前节点之前（含 parentUserNode）
  const isContinue = Boolean(options.isContinue);
  const branchUpToAssistant = getBranchNodes(appState.currentNodes, assistantNode.id);
  const historyBranch = isContinue
    ? branchUpToAssistant
    : branchUpToAssistant.filter((n) => n.id !== assistantNode.id);

  const branchMemories = getBranchMemories(appState.currentMemories, historyBranch);
  const [preset, worldbooks, personas] = await Promise.all([
    resolveActivePreset(),
    loadBoundWorldbooks(world),
    db.getAll('personas')
  ]);

  // 还原道具说明供系统介入指令使用
  let itemMetaMap = options.itemMetaMap;
  if (!itemMetaMap && parentUserNode && Array.isArray(parentUserNode.usedItems) && parentUserNode.usedItems.length > 0) {
    const grandParentNode = parentUserNode.parentId
      ? appState.currentNodes.find((n) => n.id === parentUserNode.parentId)
      : null;
    itemMetaMap = buildItemMetaMap(parentUserNode.usedItems, [
      grandParentNode?.stateSnapshot?.inventory || [],
      save.inventory || []
    ]);
  }

  const { messages } = assembleMainPrompt({
    preset,
    settings,
    world,
    save,
    worldbooks,
    personas,
    branchNodes: historyBranch,
    branchMemories,
    currentUserNode: parentUserNode,
    itemMetaMap: itemMetaMap || new Map(),
    isContinue
  });

  const existingRaw = isContinue ? (assistantNode.swipes[swipeIndex]?.rawText || '') : '';
  const abortController = new AbortController();

  appState.isGenerating = true;
  appState.abortController = abortController;
  appState.streaming = {
    active: true,
    nodeId: assistantNode.id,
    swipeIndex,
    rawText: existingRaw,
    displayText: existingRaw
  };
  emit('stream:start', { nodeId: assistantNode.id, swipeIndex, isContinue });

  let finalRaw = existingRaw;
  let wasAborted = false;

  try {
    const result = await streamChatCompletion({
      profile: mainProfile,
      messages,
      temperature: 0.85,
      signal: abortController.signal,
      logType: 'main',
      onDelta: (_piece, streamAccumulated) => {
        const combined = isContinue && existingRaw
          ? `${existingRaw}\n\n${streamAccumulated}`
          : streamAccumulated;
        finalRaw = combined;
        appState.streaming.rawText = combined;
        emit('stream:delta', {
          nodeId: assistantNode.id,
          swipeIndex,
          rawText: combined
        });
      }
    });

    wasAborted = result.aborted;
    finalRaw = isContinue && existingRaw
      ? (result.text ? `${existingRaw}\n\n${result.text}` : existingRaw)
      : result.text;

    const parsed = parseAssistantOutput(finalRaw, settings, false);
    const targetSwipe = assistantNode.swipes[swipeIndex] || {
      text: '',
      rawText: '',
      options: [],
      auxSettled: false,
      settlement: null
    };

    targetSwipe.rawText = finalRaw;
    targetSwipe.text = parsed.text || (wasAborted ? '（已中止生成）' : '');
    targetSwipe.options = parsed.options;
    targetSwipe.auxSettled = false;
    assistantNode.swipes[swipeIndex] = targetSwipe;
    assistantNode.activeSwipe = swipeIndex;
    assistantNode.stateSnapshot = createSnapshotFromSave(save);

    save.updatedAt = Date.now();
    await upsertNode(assistantNode);
    await db.put('saves', save);

    appState.isGenerating = false;
    appState.abortController = null;
    appState.streaming.active = false;
    emit('stream:end', { nodeId: assistantNode.id, swipeIndex, aborted: wasAborted });
    notifySaveMutated();

    if (wasAborted) {
      notifyToast('已停止生成', 'info', 1600);
      return assistantNode;
    }

    // 异步静默触发副 API 结算（不阻塞玩家阅读）
    if (parsed.text && parsed.text.trim()) {
      void runAuxSettlement(assistantNode.id, swipeIndex, {
        isManualRetry: false
      });
    }

    return assistantNode;
  } catch (err) {
    appState.isGenerating = false;
    appState.abortController = null;
    appState.streaming.active = false;
    emit('stream:error', {
      nodeId: assistantNode.id,
      swipeIndex,
      error: err instanceof Error ? err.message : String(err)
    });

    // 若发生网络错误但已流出一部分文本，保留已生成内容
    if (finalRaw && finalRaw.trim()) {
      const parsed = parseAssistantOutput(finalRaw, settings, false);
      assistantNode.swipes[swipeIndex].rawText = finalRaw;
      assistantNode.swipes[swipeIndex].text = parsed.text;
      assistantNode.swipes[swipeIndex].options = parsed.options;
      await upsertNode(assistantNode);
      notifySaveMutated();
    }

    notifyToast(`主 API 生成失败：${err instanceof Error ? err.message : String(err)}`, 'error', 4200);
    return null;
  }
}

/**
 * 中止当前主 API 流式生成
 */
export function stopGeneration() {
  if (!appState.isGenerating) return;
  abortCurrentStream();
}

/**
 * 对当前节点执行 Swipe（切换已有重 roll 或生成新重 roll；绝不重扣道具）
 * @param {string} nodeId
 * @param {'prev'|'next'|'new'} action
 */
export async function swipeAssistantNode(nodeId, action) {
  if (appState.isGenerating) {
    notifyToast('正在生成中，请先停止当前回复', 'warning');
    return;
  }

  const save = appState.currentSave;
  const node = appState.currentNodes.find((n) => n.id === nodeId);
  if (!save || !node || node.role !== 'assistant') return;

  if (action === 'prev' || action === 'next') {
    const total = node.swipes.length;
    if (total <= 1) return;
    const nextIdx = action === 'prev'
      ? Math.max(0, (node.activeSwipe || 0) - 1)
      : Math.min(total - 1, (node.activeSwipe || 0) + 1);
    if (nextIdx === node.activeSwipe) return;

    node.activeSwipe = nextIdx;

    // 若切换的是当前最新节点，同步该 swipe 对应的结算快照
    if (save.activeNodeId === node.id) {
      const sw = node.swipes[nextIdx];
      const parentNode = node.parentId
        ? appState.currentNodes.find((n) => n.id === node.parentId)
        : null;
      if (sw && sw.settlement && sw.settlement.appliedSnapshot) {
        applySnapshotToSave(save, sw.settlement.appliedSnapshot);
        node.stateSnapshot = createSnapshotFromSave(save);
      } else if (parentNode && parentNode.stateSnapshot) {
        applySnapshotToSave(save, parentNode.stateSnapshot);
        node.stateSnapshot = createSnapshotFromSave(save);
      }
      save.updatedAt = Date.now();
      await db.put('saves', save);
    }

    await upsertNode(node);
    reconcileMountedItemsWithInventory();
    notifySaveMutated();
    return;
  }

  if (action === 'new') {
    // 只有当前末端节点或通过 SL 成为末端节点时才直接追加重 roll；若对历史节点点重 roll，先将该节点设为当前分支末端
    const parentNode = node.parentId
      ? appState.currentNodes.find((n) => n.id === node.parentId)
      : null;

    // 关键保障：回到 parentUserNode.stateSnapshot（该快照已包含前端硬扣后的背包），绝不再次扣减道具
    if (parentNode && parentNode.stateSnapshot) {
      applySnapshotToSave(save, parentNode.stateSnapshot);
    }

    const newSwipeIndex = node.swipes.length;
    node.swipes.push({
      text: '',
      rawText: '',
      options: [],
      auxSettled: false,
      settlement: null
    });
    node.activeSwipe = newSwipeIndex;
    node.stateSnapshot = createSnapshotFromSave(save);

    save.activeNodeId = node.id;
    save.updatedAt = Date.now();
    await upsertNode(node);
    await db.put('saves', save);
    reconcileMountedItemsWithInventory();
    notifySaveMutated();

    await runMainGenerationForNode(node.id, newSwipeIndex, { isContinue: false });
  }
}

/**
 * 对指定助手节点执行续写
 * @param {string} nodeId
 */
export async function continueAssistantNode(nodeId) {
  if (appState.isGenerating) {
    notifyToast('正在生成中，请稍候', 'warning');
    return;
  }
  const save = appState.currentSave;
  const node = appState.currentNodes.find((n) => n.id === nodeId);
  if (!save || !node || node.role !== 'assistant') return;

  save.activeNodeId = node.id;
  await db.put('saves', save);
  await runMainGenerationForNode(node.id, node.activeSwipe || 0, { isContinue: true });
}

/**
 * 编辑指定节点正文（支持助手节点和玩家节点）
 * @param {string} nodeId
 * @param {{ text: string, ooc?: string }} payload
 */
export async function editNodeContent(nodeId, { text, ooc }) {
  const settings = appState.settings || (await db.getSettings());
  const node = appState.currentNodes.find((n) => n.id === nodeId);
  if (!node) return;

  if (node.role === 'assistant') {
    const idx = node.activeSwipe || 0;
    const sw = node.swipes[idx];
    if (!sw) return;
    const parsed = parseAssistantOutput(text, settings, false);
    sw.rawText = text;
    sw.text = parsed.text || text;
    if (parsed.options.length > 0) {
      sw.options = parsed.options;
    }
  } else {
    node.userInput = String(text || '');
    if (ooc !== undefined) {
      node.ooc = String(ooc || '');
    }
  }

  await upsertNode(node);
  if (appState.currentSave) {
    appState.currentSave.updatedAt = Date.now();
    await db.put('saves', appState.currentSave);
  }
  notifySaveMutated();
  notifyToast('节点内容已保存', 'success', 1500);
}

/**
 * SL 分支回档：直接从目标节点的 stateSnapshot 精准还原状态，并切换 activeNodeId
 * 记忆模块通过 getBranchMemories 自动过滤掉该节点之后或其它分支的记忆
 * @param {string} targetNodeId
 */
export async function rollbackToNode(targetNodeId) {
  if (appState.isGenerating) {
    abortCurrentStream();
  }

  const save = appState.currentSave;
  const targetNode = appState.currentNodes.find((n) => n.id === targetNodeId);
  if (!save || !targetNode) {
    notifyToast('目标回档节点不存在', 'error');
    return false;
  }

  save.activeNodeId = targetNode.id;
  if (targetNode.stateSnapshot) {
    applySnapshotToSave(save, targetNode.stateSnapshot);
  }
  save.updatedAt = Date.now();

  await db.put('saves', save);
  reconcileMountedItemsWithInventory();
  notifySaveMutated();
  notifyToast('已回档至该节点并还原状态快照', 'success', 1800);
  return true;
}

/**
 * 副 API 异步结算（支持首次自动触发 & 单轮手动「重新结算」）
 * @param {string} nodeId
 * @param {number} [swipeIndex]
 * @param {{ isManualRetry?: boolean, forceMemorySummary?: boolean }} [options]
 */
export async function runAuxSettlement(nodeId, swipeIndex, options = {}) {
  const save = appState.currentSave;
  const world = appState.currentWorld;
  const settings = appState.settings || (await db.getSettings());
  if (!save) return null;

  const auxSwitches = settings.auxSwitches || { hud: true, stats: true, items: true, memory: true };
  const anySwitchOn = Boolean(auxSwitches.hud || auxSwitches.stats || auxSwitches.items || auxSwitches.memory);
  const auxProfile = resolveApiProfile(settings, 'aux');

  if (!auxProfile || !anySwitchOn) {
    if (options.isManualRetry) {
      notifyToast('副 API 已关闭或未开启任何结算开关', 'warning', 2200);
    }
    return null;
  }

  const node = appState.currentNodes.find((n) => n.id === nodeId);
  if (!node || node.role !== 'assistant') return null;

  const idx = swipeIndex !== undefined ? swipeIndex : (node.activeSwipe || 0);
  const swipe = node.swipes[idx];
  if (!swipe || !swipe.text) return null;

  const parentNode = node.parentId
    ? appState.currentNodes.find((n) => n.id === node.parentId) || null
    : null;

  // 若该 swipe 曾结算过且本次为重新结算，先回退到 parentNode 的状态快照避免数值/道具重复叠加
  const baseSnapshot = (options.isManualRetry || swipe.auxSettled) && parentNode?.stateSnapshot
    ? deepClone(parentNode.stateSnapshot)
    : createSnapshotFromSave(save);

  const alreadyDeductedItems = (parentNode && Array.isArray(parentNode.usedItems))
    ? parentNode.usedItems.map((it) => ({ id: it.id, name: it.name, count: it.count }))
    : [];
  const deductedNameSet = new Set(alreadyDeductedItems.map((it) => String(it.name || '').trim().toLowerCase()));

  // 判断是否达到 5 轮自动记忆总结间隔
  const branchNodes = getBranchNodes(appState.currentNodes, node.id);
  const branchMemories = getBranchMemories(appState.currentMemories, branchNodes);
  const turnsSinceMem = countTurnsSinceLastMemory(branchNodes, branchMemories);
  const shouldForceMem = Boolean(
    options.forceMemorySummary || (auxSwitches.memory && turnsSinceMem >= AUTO_MEMORY_TURN_INTERVAL)
  );

  appState.isAuxRunning = true;
  appState.auxRunningNodeId = node.id;
  emit('aux:start', { nodeId: node.id, swipeIndex: idx });

  try {
    const tempSaveForPrompt = Object.assign({}, save, deepClone(baseSnapshot));
    const messages = buildAuxSettlementMessages({
      world,
      save: tempSaveForPrompt,
      userActionText: parentNode?.userInput || '',
      storyText: swipe.text,
      alreadyDeductedItems,
      auxSwitches,
      forceMemorySummary: shouldForceMem
    });

    const { text } = await chatCompletion({
      profile: auxProfile,
      messages,
      temperature: 0.2,
      logType: 'aux'
    });

    const parsed = extractJsonFromText(text);
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('副 API 返回内容未能解析为有效 JSON');
    }

    // 在 baseSnapshot 副本上执行状态演进
    const nextState = deepClone(baseSnapshot);
    const summaryBadges = [];

    // 1. HUD 更新
    if (auxSwitches.hud && parsed.hud && typeof parsed.hud === 'object') {
      let hudChanged = false;
      if (typeof parsed.hud.time === 'string' && parsed.hud.time.trim()) {
        if (parsed.hud.time.trim() !== nextState.hud.time) hudChanged = true;
        nextState.hud.time = parsed.hud.time.trim();
      }
      if (typeof parsed.hud.location === 'string' && parsed.hud.location.trim()) {
        if (parsed.hud.location.trim() !== nextState.hud.location) hudChanged = true;
        nextState.hud.location = parsed.hud.location.trim();
      }
      if (Array.isArray(parsed.hud.present)) {
        nextState.hud.present = parsed.hud.present
          .map((p) => String(p || '').trim())
          .filter(Boolean);
        hudChanged = true;
      }
      if (hudChanged) {
        summaryBadges.push('场景 HUD 已同步');
      }
    }

    // 2. 数值变动
    const appliedStatChanges = [];
    if (auxSwitches.stats && Array.isArray(parsed.statChanges)) {
      const labelMap = new Map();
      if (world && Array.isArray(world.statSchema)) {
        world.statSchema.forEach((s) => labelMap.set(s.key, s.label || s.key));
      }

      for (let i = 0; i < parsed.statChanges.length; i += 1) {
        const ch = parsed.statChanges[i];
        if (!ch || !ch.key) continue;
        const delta = Number(ch.delta);
        if (!Number.isFinite(delta) || delta === 0) continue;

        const key = String(ch.key).trim();
        const prevVal = Number(nextState.stats[key]) || 0;
        nextState.stats[key] = Number((prevVal + delta).toFixed(2));
        appliedStatChanges.push({ key, delta, reason: ch.reason || '' });

        const label = labelMap.get(key) || key;
        const sign = delta > 0 ? `+${delta}` : `${delta}`;
        summaryBadges.push(`${label} ${sign}`);
      }
    }

    // 3. 背包变动（含前端硬扣防重扣保护）
    const appliedItemChanges = [];
    if (auxSwitches.items && Array.isArray(parsed.itemChanges)) {
      for (let i = 0; i < parsed.itemChanges.length; i += 1) {
        const ic = parsed.itemChanges[i];
        if (!ic || !ic.name) continue;
        const name = String(ic.name).trim();
        const delta = Number(ic.delta);
        if (!name || !Number.isFinite(delta) || delta === 0) continue;

        // 硬拦截：禁止副 API 再次扣减本回合已由前端硬扣的道具
        if (delta < 0 && deductedNameSet.has(name.toLowerCase())) {
          continue;
        }

        const existingIdx = nextState.inventory.findIndex(
          (item) => String(item.name || '').trim().toLowerCase() === name.toLowerCase()
        );
        const itemType = (ic.type === 'key' || ic.type === 'passive') ? ic.type : 'consumable';

        if (existingIdx >= 0) {
          const target = nextState.inventory[existingIdx];
          target.count = Math.max(0, (Number(target.count) || 0) + delta);
          if (ic.desc && String(ic.desc).trim()) {
            target.desc = String(ic.desc).trim();
          }
          if (target.type === 'consumable' && target.count <= 0) {
            nextState.inventory.splice(existingIdx, 1);
          }
        } else if (delta > 0) {
          nextState.inventory.push({
            id: uid('item'),
            name,
            type: itemType,
            count: delta,
            desc: String(ic.desc || '').trim(),
            active: itemType === 'passive'
          });
        }

        appliedItemChanges.push({ name, delta, type: itemType, desc: ic.desc || '' });
        summaryBadges.push(delta > 0 ? `获得【${name}】×${delta}` : `失去【${name}】×${Math.abs(delta)}`);
      }
    }

    // 4. NPC 档案更新
    const appliedNpcUpdates = [];
    if (Array.isArray(parsed.npcUpdates)) {
      for (let i = 0; i < parsed.npcUpdates.length; i += 1) {
        const nu = parsed.npcUpdates[i];
        if (!nu || !nu.name) continue;
        const npcName = String(nu.name).trim();
        if (!npcName) continue;

        const existing = nextState.npcs.find(
          (n) => String(n.name || '').trim().toLowerCase() === npcName.toLowerCase()
        );

        if (existing) {
          if (nu.role) existing.role = String(nu.role).trim();
          if (nu.tier === 'main' || nu.tier === 'normal') existing.tier = nu.tier;
          if (nu.desc) existing.desc = String(nu.desc).trim();
          if (nu.appearanceTags) existing.appearanceTags = String(nu.appearanceTags).trim();
          if (nu.stats && typeof nu.stats === 'object') {
            existing.stats = Object.assign({}, existing.stats || {}, nu.stats);
          }
          if (nu.impression && String(nu.impression).trim()) {
            if (!Array.isArray(existing.impressions)) existing.impressions = [];
            const imp = String(nu.impression).trim();
            if (!existing.impressions.includes(imp)) {
              existing.impressions.push(imp);
            }
          }
        } else {
          nextState.npcs.push({
            globalId: uid('npc_g'),
            worldId: save.worldId,
            saveId: save.id,
            name: npcName,
            role: String(nu.role || '位面人物').trim(),
            tier: nu.tier === 'main' ? 'main' : 'normal',
            desc: String(nu.desc || '').trim(),
            stats: nu.stats && typeof nu.stats === 'object' ? nu.stats : {},
            impressions: nu.impression ? [String(nu.impression).trim()] : [],
            appearanceTags: String(nu.appearanceTags || '').trim()
          });
          summaryBadges.push(`新人物：${npcName}`);
        }

        appliedNpcUpdates.push(nu);
      }
    }

    // 5. 记忆总结入库（绑定当前 nodeId）
    let createdMemory = null;
    if (auxSwitches.memory && parsed.memorySummary && typeof parsed.memorySummary === 'object') {
      const ms = parsed.memorySummary;
      if (ms.summary && String(ms.summary).trim()) {
        // 如果该节点此前已有自动记忆，覆盖更新避免重复
        const existingMem = appState.currentMemories.find((m) => m.nodeId === node.id);
        const memRecord = {
          id: existingMem ? existingMem.id : uid('mem'),
          saveId: save.id,
          nodeId: node.id,
          title: String(ms.title || '阶段剧情记录').trim(),
          summary: String(ms.summary).trim(),
          keywords: Array.isArray(ms.keywords) ? ms.keywords.map((k) => String(k).trim()).filter(Boolean) : [],
          characters: Array.isArray(ms.characters) ? ms.characters.map((c) => String(c).trim()).filter(Boolean) : [],
          embedding: null,
          embeddingModel: null,
          createdAt: existingMem ? existingMem.createdAt : Date.now()
        };
        await db.put('memories', memRecord);
        const mIdx = appState.currentMemories.findIndex((m) => m.id === memRecord.id);
        if (mIdx >= 0) {
          appState.currentMemories[mIdx] = memRecord;
        } else {
          appState.currentMemories.push(memRecord);
        }
        createdMemory = memRecord;
        summaryBadges.push(`已归档记忆：${memRecord.title}`);
      }
    }

    // 仅当当前存档仍停留在该节点与该 swipe 时，写回存档实时状态
    const isStillCurrent = appState.currentSave && appState.currentSave.id === save.id && save.activeNodeId === node.id && (node.activeSwipe || 0) === idx;
    if (isStillCurrent) {
      applySnapshotToSave(save, nextState);
      save.updatedAt = Date.now();
      await db.put('saves', save);
      reconcileMountedItemsWithInventory();
    }

    swipe.auxSettled = true;
    swipe.settlement = {
      hud: parsed.hud || null,
      statChanges: appliedStatChanges,
      itemChanges: appliedItemChanges,
      npcUpdates: appliedNpcUpdates,
      memorySummary: createdMemory ? { title: createdMemory.title, summary: createdMemory.summary } : null,
      appliedSnapshot: deepClone(nextState),
      settledAt: Date.now()
    };
    node.stateSnapshot = deepClone(nextState);
    await upsertNode(node);

    appState.isAuxRunning = false;
    appState.auxRunningNodeId = '';
    emit('aux:end', { nodeId: node.id, swipeIndex: idx, ok: true });
    notifySaveMutated();

    // 触发 1.5s 悬浮结算 Toast
    const toastText = summaryBadges.length > 0
      ? summaryBadges.slice(0, 3).join(' · ')
      : (options.isManualRetry ? '重新结算完成（状态无新增变动）' : '');
    if (toastText) {
      notifyToast(toastText, 'settlement', 1500);
    }

    return swipe.settlement;
  } catch (err) {
    appState.isAuxRunning = false;
