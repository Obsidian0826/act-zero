// ============================================================================
// 第零幕 (ActZero) - 上下文拼装与文本清洗引擎
// 模块化预设槽位排序、世界书蓝/绿灯触发、记忆召回、HUD/道具/OOC 注入、
// CoT 标签折叠提取、选项解析与自定义正则清洗
// ============================================================================

import { escapeRegExp } from './utils.js';

const DEFAULT_THINK_TAGS = [{ start: '<think>', end: '</think>' }];

/**
 * 沿 parentId 回溯，获取从根节点到目标节点的线性分支路径
 * @param {Array<Object>} allNodes
 * @param {string} targetNodeId
 * @returns {Array<Object>}
 */
export function getBranchNodes(allNodes, targetNodeId) {
  if (!Array.isArray(allNodes) || allNodes.length === 0) return [];
  if (!targetNodeId) {
    return [...allNodes].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  }

  const nodeMap = new Map();
  for (let i = 0; i < allNodes.length; i += 1) {
    nodeMap.set(allNodes[i].id, allNodes[i]);
  }

  const branch = [];
  const visited = new Set();
  let cursor = nodeMap.get(targetNodeId) || null;

  while (cursor && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    branch.push(cursor);
    cursor = cursor.parentId ? (nodeMap.get(cursor.parentId) || null) : null;
  }

  branch.reverse();
  return branch;
}

/**
 * 过滤出当前分支有效的记忆（SL 回档后自动过滤目标节点之后或其它分支生成的记忆）
 * @param {Array<Object>} allMemories
 * @param {Array<Object>} branchNodes
 * @returns {Array<Object>}
 */
export function getBranchMemories(allMemories, branchNodes) {
  if (!Array.isArray(allMemories) || allMemories.length === 0) return [];

  const branchNodeIds = new Set(branchNodes.map((n) => n.id));
  const lastBranchNode = branchNodes.length > 0 ? branchNodes[branchNodes.length - 1] : null;
  const cutoffTime = lastBranchNode ? (lastBranchNode.createdAt || Date.now()) : Date.now();

  return allMemories
    .filter((mem) => {
      if (!mem) return false;
      if (mem.nodeId) {
        return branchNodeIds.has(mem.nodeId);
      }
      // 无绑定 nodeId 的手动全局记忆按时间过滤
      return (mem.createdAt || 0) <= cutoffTime;
    })
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
}

/**
 * 从原文中提取 <options>[...]</options> 并返回去除标签后的正文
 * @param {string} rawText
 * @param {boolean} [isStreaming]
 * @returns {{ cleanText: string, options: string[] }}
 */
export function extractOptions(rawText, isStreaming = false) {
  if (!rawText || typeof rawText !== 'string') {
    return { cleanText: '', options: [] };
  }

  let options = [];
  const fullTagRegex = /<options\b[^>]*>([\s\S]*?)<\/options>/gi;

  let cleanText = rawText.replace(fullTagRegex, (_match, inner) => {
    const body = String(inner || '').trim();
    if (body) {
      let parsed = null;
      try {
        parsed = JSON.parse(body);
      } catch (_err) {
        // 容错：去掉尾随逗号再试
        try {
          parsed = JSON.parse(body.replace(/,\s*]/g, ']'));
        } catch (_err2) {
          parsed = null;
        }
      }

      if (Array.isArray(parsed)) {
        options = parsed
          .map((item) => String(item || '').trim())
          .filter(Boolean)
          .slice(0, 6);
      } else {
        // 容错：按行拆分
        const lines = body
          .split('\n')
          .map((line) => line.replace(/^\s*[-*•\d.)、"]+\s*/, '').replace(/[",]+$/g, '').trim())
          .filter(Boolean);
        if (lines.length > 0) {
          options = lines.slice(0, 6);
        }
      }
    }
    return '';
  });

  // 流式输出期间隐藏末尾尚未闭合的 <options... 标签片段，避免闪烁原始 JSON
  if (isStreaming) {
    cleanText = cleanText.replace(/<o(?:p(?:t(?:i(?:o(?:n(?:s\b[\s\S]*)?)?)?)?)?)?$/i, '');
  }

  return {
    cleanText: cleanText.trim(),
    options
  };
}

/**
 * 执行设置中启用的自定义正则清洗规则
 * @param {string} text
 * @param {Array<{ pattern: string, replacement: string, enabled: boolean }>} regexRules
 * @returns {string}
 */
export function applyRegexRules(text, regexRules) {
  if (!text || !Array.isArray(regexRules) || regexRules.length === 0) {
    return text || '';
  }

  let output = text;
  for (let i = 0; i < regexRules.length; i += 1) {
    const rule = regexRules[i];
    if (!rule || !rule.enabled || !rule.pattern) continue;

    try {
      const rawPattern = String(rule.pattern);
      let regex;
      const literalMatch = rawPattern.match(/^\/([\s\S]+)\/([gimsuy]*)$/);
      if (literalMatch) {
        const flags = literalMatch[2].includes('g') ? literalMatch[2] : `${literalMatch[2]}g`;
        regex = new RegExp(literalMatch[1], flags);
      } else {
        regex = new RegExp(rawPattern, 'g');
      }
      output = output.replace(regex, String(rule.replacement ?? ''));
    } catch (_err) {
      // 用户填写了非法正则时安全跳过
    }
  }
  return output;
}

/**
 * 解析主 API 输出：提取 CoT 思维链块、隐藏并解析 <options>、执行正则清洗
 * @param {string} rawText
 * @param {Object} [settings]
 * @param {boolean} [isStreaming]
 * @returns {{ thinks: string[], text: string, options: string[], hasOpenThink: boolean }}
 */
export function parseAssistantOutput(rawText, settings = null, isStreaming = false) {
  if (!rawText || typeof rawText !== 'string') {
    return { thinks: [], text: '', options: [], hasOpenThink: false };
  }

  const thinkTags = (settings && Array.isArray(settings.thinkTags) && settings.thinkTags.length > 0)
    ? settings.thinkTags
    : DEFAULT_THINK_TAGS;

  const thinks = [];
  let working = rawText;
  let hasOpenThink = false;

  for (let i = 0; i < thinkTags.length; i += 1) {
    const tagPair = thinkTags[i];
    if (!tagPair || !tagPair.start || !tagPair.end) continue;

    const startEsc = escapeRegExp(tagPair.start);
    const endEsc = escapeRegExp(tagPair.end);
    const closedRegex = new RegExp(`${startEsc}([\\s\\S]*?)${endEsc}`, 'gi');

    working = working.replace(closedRegex, (_match, inner) => {
      const trimmed = String(inner || '').trim();
      if (trimmed) thinks.push(trimmed);
      return '';
    });

    // 处理流式期间尚未闭合的 CoT 开始标签
    const openRegex = new RegExp(`${startEsc}([\\s\\S]*)$`, 'i');
    const openMatch = working.match(openRegex);
    if (openMatch) {
      hasOpenThink = true;
      const trimmedOpen = String(openMatch[1] || '').trim();
      if (trimmedOpen) thinks.push(trimmedOpen);
      working = working.slice(0, openMatch.index);
    }
  }

  const { cleanText, options } = extractOptions(working, isStreaming);
  const regexRules = settings && Array.isArray(settings.regexRules) ? settings.regexRules : [];
  const finalBody = applyRegexRules(cleanText, regexRules).trim();

  return {
    thinks,
    text: finalBody,
    options,
    hasOpenThink
  };
}

/**
 * 筛选触发的世界书条目（蓝灯 constant 常驻 + 绿灯 keys 关键词触发）
 * @param {Array<Object>} worldbooks
 * @param {string} scanText
 * @returns {Array<{ bookName: string, entry: Object, reason: 'constant'|'keyword' }>}
 */
export function selectWorldbookEntries(worldbooks, scanText) {
  if (!Array.isArray(worldbooks) || worldbooks.length === 0) return [];
  const lowerScan = String(scanText || '').toLowerCase();
  const matched = [];

  for (let b = 0; b < worldbooks.length; b += 1) {
    const book = worldbooks[b];
    if (!book || !Array.isArray(book.entries)) continue;

    for (let e = 0; e < book.entries.length; e += 1) {
      const entry = book.entries[e];
      if (!entry || entry.enabled === false || !entry.content || !String(entry.content).trim()) {
        continue;
      }

      if (entry.constant) {
        matched.push({
          bookName: book.name || '世界书',
          entry,
          reason: 'constant',
          seq: matched.length
        });
        continue;
      }

      const keys = Array.isArray(entry.keys) ? entry.keys : [];
      const hit = keys.some((k) => {
        const kw = String(k || '').trim().toLowerCase();
        return kw.length > 0 && lowerScan.includes(kw);
      });

      if (hit) {
        matched.push({
          bookName: book.name || '世界书',
          entry,
          reason: 'keyword',
          seq: matched.length
        });
      }
    }
  }

  matched.sort((a, b) => {
    const orderDiff = (Number(a.entry.order) || 100) - (Number(b.entry.order) || 100);
    return orderDiff !== 0 ? orderDiff : a.seq - b.seq;
  });

  return matched;
}

/**
 * 基于关键词与在场人物召回位面记忆
 * @param {Array<Object>} branchMemories
 * @param {string} scanText
 * @param {string[]} presentNames
 * @param {number} [limit]
 * @returns {Array<Object>}
 */
export function recallMemories(branchMemories, scanText, presentNames = [], limit = 6) {
  if (!Array.isArray(branchMemories) || branchMemories.length === 0) return [];

  const lowerScan = String(scanText || '').toLowerCase();
  const presentSet = new Set(
    (Array.isArray(presentNames) ? presentNames : [])
      .map((n) => String(n || '').trim().toLowerCase())
      .filter(Boolean)
  );

  const scored = branchMemories.map((mem, index) => {
    let score = 0;
    const keywords = Array.isArray(mem.keywords) ? mem.keywords : [];
    const characters = Array.isArray(mem.characters) ? mem.characters : [];

    for (let i = 0; i < keywords.length; i += 1) {
      const kw = String(keywords[i] || '').trim().toLowerCase();
      if (kw && lowerScan.includes(kw)) {
        score += 3;
      }
    }

    for (let i = 0; i < characters.length; i += 1) {
      const ch = String(characters[i] || '').trim().toLowerCase();
      if (!ch) continue;
      if (presentSet.has(ch)) {
        score += 4;
      } else if (lowerScan.includes(ch)) {
        score += 2;
      }
    }

    if (mem.title && lowerScan.includes(String(mem.title).toLowerCase())) {
      score += 2;
    }

    // 最近 2 条记忆赋予保底连续性权重
    if (index >= branchMemories.length - 2) {
      score += 1.5;
    }

    return { mem, score, index };
  });

  const selected = scored
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || b.index - a.index)
    .slice(0, limit)
    .sort((a, b) => a.index - b.index)
    .map((item) => item.mem);

  return selected;
}

/**
 * 拼装道具系统介入隐藏指令
 * @param {Array<{ id: string, name: string, count: number }>} usedItems
 * @param {Map<string, { desc?: string, type?: string }>} itemMetaMap
 * @returns {string}
 */
export function buildUsedItemsDirective(usedItems, itemMetaMap = new Map()) {
  if (!Array.isArray(usedItems) || usedItems.length === 0) return '';
  const lines = usedItems.map((item) => {
    const meta = itemMetaMap.get(item.id) || {};
    const qtyLabel = (Number(item.count) || 1) > 1 ? ` ×${item.count}` : '';
    const effectDesc = meta.desc && String(meta.desc).trim()
      ? String(meta.desc).trim()
      : '请结合道具名称与当前情境自然演绎其生效表现。';
    return `[系统介入：宿主本回合使用了【${item.name}${qtyLabel}】，效果：${effectDesc}]`;
  });
  return lines.join('\n');
}

/**
 * 格式化宿主与位面身份块
 */
function buildPersonaBlock(world, save) {
  const lines = [];
  if (world) {
    lines.push(`【当前位面】${world.name || '未命名位面'}${world.genre ? `（${world.genre}）` : ''}`);
    if (world.summary) {
      lines.push(`位面简介：${world.summary}`);
    }
  }

  const snap = save?.identitySnapshot || {};
  if (snap.hostName || snap.hostDesc) {
    lines.push(`【宿主本体】${snap.hostName || '宿主'}${snap.hostTitle ? ` · ${snap.hostTitle}` : ''}`);
    if (snap.hostDesc) lines.push(`本体设定：${snap.hostDesc}`);
    if (snap.hostAppearance) lines.push(`本体外貌特征：${snap.hostAppearance}`);
  }

  if (snap.disguiseName || snap.disguiseDesc) {
    lines.push(`【本位面马甲身份】${snap.disguiseName || '原生身份'}${snap.disguiseTitle ? ` · ${snap.disguiseTitle}` : ''}`);
    if (snap.disguiseDesc) lines.push(`身份背景：${snap.disguiseDesc}`);
    if (snap.disguiseAppearance) lines.push(`马甲外貌：${snap.disguiseAppearance}`);
  }

  if (save?.playMode === 'task') {
    lines.push('【游玩模式】任务模式');
    if (save.mainTask) lines.push(`核心主线任务：${save.mainTask}`);
    if (save.originalEnding) lines.push(`原定命运/既定结局：${save.originalEnding}`);
  } else {
    lines.push('【游玩模式】自由探索模式');
    if (save?.mainTask) lines.push(`当前参考目标：${save.mainTask}`);
  }

  return lines.join('\n').trim();
}

/**
 * 格式化同行队友块（多人模式）
 */
function buildTeammatesBlock(save, personas) {
  if (!save || save.mode !== 'multi' || !Array.isArray(save.teammateIds) || save.teammateIds.length === 0) {
    return '';
  }

  const personaMap = new Map((personas || []).map((p) => [p.id, p]));
  const items = [];

  for (let i = 0; i < save.teammateIds.length; i += 1) {
    const tm = personaMap.get(save.teammateIds[i]);
    if (!tm) continue;
    const parts = [
      `- ${tm.name}${tm.title ? `（${tm.title}）` : ''}`
    ];
    if (tm.relationship) parts.push(`关系：${tm.relationship}`);
    if (tm.desc) parts.push(`设定：${tm.desc}`);
    if (tm.appearanceTags) parts.push(`外貌特征：${tm.appearanceTags}`);
    items.push(parts.join(' | '));
  }

  if (items.length === 0) return '';
  return `【同行快穿队友】\n${items.join('\n')}`;
}

/**
 * 格式化环境 HUD、数值、行囊与已知人物块
 */
function buildHudAndStateBlock(save, world) {
  if (!save) return '';
  const lines = [];
  const hud = save.hud || {};
  const presentList = Array.isArray(hud.present) && hud.present.length > 0 ? hud.present.join('、') : '暂无其他明确在场者';

  lines.push('【当前环境 HUD】');
  lines.push(`时间：${hud.time || '未记录'} | 地点：${hud.location || '未记录'} | 在场人物：${presentList}`);

  // 数值
  const stats = save.stats && typeof save.stats === 'object' ? save.stats : {};
  const schemaLabelMap = new Map();
  if (world && Array.isArray(world.statSchema)) {
    world.statSchema.forEach((s) => {
      if (s && s.key) schemaLabelMap.set(s.key, s.label || s.key);
    });
  }
  const statEntries = Object.entries(stats);
  if (statEntries.length > 0) {
    const statText = statEntries
      .map(([k, v]) => `${schemaLabelMap.get(k) || k}: ${v}`)
      .join(' | ');
    lines.push(`【宿主当前数值】${statText}`);
  }

  // 行囊
  const inventory = Array.isArray(save.inventory) ? save.inventory : [];
  if (inventory.length > 0) {
    const invText = inventory
      .map((item) => {
        const typeText = item.type === 'consumable' ? `×${item.count}` : (item.type === 'passive' ? '被动' : '关键');
        return `${item.name}(${typeText}${item.desc ? `, ${item.desc}` : ''})`;
      })
      .join('；');
    lines.push(`【当前行囊】${invText}`);
  }

  // NPC 概况（优先在场与主要人物）
  const npcs = Array.isArray(save.npcs) ? save.npcs : [];
  if (npcs.length > 0) {
    const npcLines = npcs.slice(0, 12).map((npc) => {
      const statPairs = npc.stats && typeof npc.stats === 'object'
        ? Object.entries(npc.stats).map(([k, v]) => `${k}:${v}`).join(', ')
        : '';
      const latestImp = Array.isArray(npc.impressions) && npc.impressions.length > 0
        ? npc.impressions[npc.impressions.length - 1]
        : '';
      const segs = [
        `${npc.name}${npc.role ? `(${npc.role})` : ''}${npc.tier === 'main' ? '[主要]' : ''}`
      ];
      if (npc.desc) segs.push(npc.desc);
      if (statPairs) segs.push(`数值[${statPairs}]`);
      if (latestImp) segs.push(`最新印象：${latestImp}`);
      return `- ${segs.join(' | ')}`;
    });
    lines.push(`【位面人物档案】\n${npcLines.join('\n')}`);
  }

  return lines.join('\n');
}

/**
 * 拼装主 API 完整 messages 数组（严格按预设槽位顺序）
 * @param {Object} params
 * @returns {{ messages: Array<{ role: string, content: string }>, triggeredWorldbookCount: number, recalledMemoryCount: number }}
 */
export function assembleMainPrompt({
  preset,
  settings,
  world,
  save,
  worldbooks = [],
  personas = [],
  branchNodes = [],
  branchMemories = [],
  currentUserNode = null,
  itemMetaMap = new Map(),
  isContinue = false
}) {
  const slots = (preset && Array.isArray(preset.slots)) ? preset.slots : [];

  // 构建关键词扫描文本：最近 4 个节点正文 + 当前用户输入 + HUD
  const recentForScan = branchNodes.slice(-6).map((node) => {
    if (node.role === 'user') {
      return `${node.userInput || ''} ${node.ooc || ''}`;
    }
    const activeSwipe = node.swipes?.[node.activeSwipe || 0];
    return activeSwipe?.text || activeSwipe?.rawText || '';
  });
  if (currentUserNode) {
    recentForScan.push(currentUserNode.userInput || '', currentUserNode.ooc || '');
    if (Array.isArray(currentUserNode.usedItems)) {
      recentForScan.push(currentUserNode.usedItems.map((i) => i.name).join(' '));
    }
  }
  if (save?.hud) {
    recentForScan.push(save.hud.location || '', ...(save.hud.present || []));
  }
  const scanText = recentForScan.join('\n');

  const triggeredWb = selectWorldbookEntries(worldbooks, scanText);
  const recalledMem = recallMemories(branchMemories, scanText, save?.hud?.present || [], 6);

  // 构建本回合导演与道具指令
  const directiveParts = [];
  if (currentUserNode && Array.isArray(currentUserNode.usedItems) && currentUserNode.usedItems.length > 0) {
    directiveParts.push(buildUsedItemsDirective(currentUserNode.usedItems, itemMetaMap));
  }
  if (currentUserNode && currentUserNode.ooc && String(currentUserNode.ooc).trim()) {
    directiveParts.push(`[导演 OOC 指令（仅指导剧情走向与笔法，切勿让角色直接念出本指令）：${String(currentUserNode.ooc).trim()}]`);
  }
  if (isContinue) {
    directiveParts.push('[续写指令：请紧接上一条助手回复的末尾自然续写，保持人称、场景与情绪连贯，不要重复已经写过的段落。]');
  }
  const directiveContent = directiveParts.filter(Boolean).join('\n');

  const messages = [];
  let directiveInjected = false;

  const pushMsg = (role, content) => {
    const trimmed = String(content || '').trim();
    if (!trimmed) return;
    const safeRole = (role === 'user' || role === 'assistant') ? role : 'system';
    messages.push({ role: safeRole, content: trimmed });
  };

  for (let i = 0; i < slots.length; i += 1) {
    const slot = slots[i];
    if (!slot || slot.enabled === false) continue;
    const slotRole = slot.role || 'system';

    switch (slot.type) {
      case 'custom': {
        pushMsg(slotRole, slot.content);
        break;
      }
      case 'worldbook': {
        if (triggeredWb.length > 0) {
          const wbText = triggeredWb
            .map((item) => item.entry.content.trim())
            .join('\n\n');
          pushMsg(slotRole, `【世界书设定参考】\n${wbText}`);
        }
        break;
      }
      case 'persona': {
        pushMsg(slotRole, buildPersonaBlock(world, save));
        break;
      }
      case 'teammates': {
        pushMsg(slotRole, buildTeammatesBlock(save, personas));
        break;
      }
      case 'hud': {
        pushMsg(slotRole, buildHudAndStateBlock(save, world));
        break;
      }
      case 'memory': {
        if (recalledMem.length > 0) {
          const memText = recalledMem
            .map((m) => `- 【${m.title || '事件记忆'}】${m.summary}`)
            .join('\n');
          pushMsg(slotRole, `【已召回的过往位面记忆】\n${memText}`);
        }
        break;
      }
      case 'history': {
        // 限制历史窗口以兼顾移动端长对话稳定性，保留最近 24 个节点
        const historyWindow = branchNodes.slice(-24);
        for (let h = 0; h < historyWindow.length; h += 1) {
          const node = historyWindow[h];
          if (node.role === 'user') {
            const parts = [];
            if (Array.isArray(node.usedItems) && node.usedItems.length > 0 && (!currentUserNode || node.id !== currentUserNode.id)) {
              const names = node.usedItems.map((it) => `${it.name}${it.count > 1 ? `×${it.count}` : ''}`).join('、');
              parts.push(`[本回合已使用道具：${names}]`);
            }
            if (node.userInput && String(node.userInput).trim()) {
              parts.push(String(node.userInput).trim());
            } else if (Array.isArray(node.usedItems) && node.usedItems.length > 0) {
              parts.push(`（使用道具：${node.usedItems.map((it) => it.name).join('、')}）`);
            }
            pushMsg('user', parts.join('\n'));
          } else if (node.role === 'assistant') {
            const sw = node.swipes?.[node.activeSwipe || 0];
            const cleanBody = sw
              ? (sw.text || parseAssistantOutput(sw.rawText || '', settings, false).text)
              : '';
            pushMsg('assistant', cleanBody);
          }
        }
        break;
      }
      case 'directive': {
        if (directiveContent) {
          pushMsg(slotRole, directiveContent);
          directiveInjected = true;
        }
        break;
      }
      default: {
        if (slot.content) {
          pushMsg(slotRole, slot.content);
        }
        break;
      }
    }
  }

  // 若用户关闭或删除了 directive 槽位，兜底追加指令确保道具生效与 OOC 不丢失
  if (directiveContent && !directiveInjected) {
    pushMsg('system', directiveContent);
  }

  // 确保至少有一条 user 消息（部分 OpenAI 兼容接口要求末条为 user 或含 user 消息）
  if (isContinue && messages.length > 0 && messages[messages.length - 1].role !== 'user') {
    pushMsg('user', '请紧接上文继续演绎后续发展。');
  }

  return {
    messages,
    triggeredWorldbookCount: triggeredWb.length,
    recalledMemoryCount: recalledMem.length
  };
}

/**
 * 构建副 API 异步结算 Prompt（严格传入 alreadyDeductedItems 防止重复扣减）
 * @param {Object} params
 * @returns {Array<{ role: string, content: string }>}
 */
export function buildAuxSettlementMessages({
  world,
  save,
  userActionText = '',
  storyText = '',
  alreadyDeductedItems = [],
  auxSwitches = { hud: true, stats: true, items: true, memory: true },
  forceMemorySummary = false
}) {
  const enabledList = [];
  if (auxSwitches.hud) enabledList.push('hud（时间、地点、在场人物更新）');
  if (auxSwitches.stats) enabledList.push('statChanges（宿主数值变动）');
  if (auxSwitches.items) enabledList.push('itemChanges（背包新获得或新消耗物品，不含前端已硬扣道具）');
  if (auxSwitches.memory && forceMemorySummary) enabledList.push('memorySummary（本阶段关键剧情记忆压缩总结）');

  const statSchemaHint = (world && Array.isArray(world.statSchema) && world.statSchema.length > 0)
    ? world.statSchema.map((s) => `${s.key}(${s.label})`).join(', ')
    : Object.keys(save?.stats || {}).join(', ');

  const systemPrompt = [
    '你是「第零幕（ActZero）」的后台状态结算引擎。你只输出合法的纯 JSON 对象，不要输出任何解释、Markdown 说明或多余前后缀。',
    '',
    '【本次开启的结算项】',
    enabledList.length > 0 ? enabledList.join('；') : '仅按需返回空变动结构',
    '',
    '【硬性规则】',
    '1. 仅根据「本回合正文」中明确发生的事实进行克制、精准的结算，不要凭空捏造不存在的数值或道具。',
    '2. 前端已硬扣道具防重扣红线：下方提供的 alreadyDeductedItems 清单中的道具已经由前端直接完成扣减，严禁在 itemChanges 中对这些道具输出负数 delta！仅记录剧情中新获得的道具、或未在清单中的其他物品变化。',
    '3. statChanges 的 key 优先使用当前存档已有的数值 key（' + (statSchemaHint || '自由命名简短键名') + '），delta 必须为数字（可正可负），无变动则返回 []。',
    '4. npcUpdates 仅列出本回合新登场、身份明确更新、或关系/印象产生显著变化的 NPC；无变动则返回 []。',
    forceMemorySummary && auxSwitches.memory
      ? '5. 本回合已触发记忆整理节点：必须在 memorySummary 中输出对象 { "title": "8~16字事件标题", "summary": "60~140字客观剧情摘要", "keywords": ["关键词1","关键词2"], "characters": ["涉及人物1"] }。'
      : '5. memorySummary 在普通回合请直接返回 null（除非发生极其重大的转折性事件）。',
    '',
    '【必须严格遵守的 JSON 返回结构】',
    '{',
    '  "hud": { "time": "更新后的时间字符串", "location": "更新后的地点", "present": ["当前在场人物1", "人物2"] },',
    '  "statChanges": [ { "key": "数值key", "delta": 5, "reason": "简短原因" } ],',
    '  "itemChanges": [ { "name": "道具名", "delta": 1, "type": "consumable|key|passive", "desc": "道具简介" } ],',
    '  "npcUpdates": [ { "name": "人物名", "role": "身份", "tier": "main|normal", "desc": "简述", "stats": { "好感": 10 }, "impression": "对宿主的新印象", "appearanceTags": "外貌特征" } ],',
    '  "memorySummary": null',
    '}'
  ].join('\n');

  const statePayload = {
    hud: save?.hud || { time: '', location: '', present: [] },
    stats: save?.stats || {},
    inventory: (save?.inventory || []).map((i) => ({
      name: i.name,
      type: i.type,
      count: i.count,
      desc: i.desc
    })),
    npcs: (save?.npcs || []).map((n) => ({
      name: n.name,
      role: n.role,
      tier: n.tier,
      stats: n.stats || {}
    })),
    alreadyDeductedItems
  };

  const userPrompt = [
    '【当前状态快照与前端已硬扣清单】',
    JSON.stringify(statePayload, null, 2),
    '',
    '【宿主本回合行动】',
    userActionText || '（无额外行动输入）',
    '',
    '【本回合主叙事正文】',
    storyText || '（无正文）',
    '',
    '请直接输出结算 JSON：'
  ].join('\n');

  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt }
  ];
}

/**
 * 构建手动「整理记忆」专用 Prompt
 * @param {Object} params
 * @returns {Array<{ role: string, content: string }>}
 */
export function buildMemoryConsolidationMessages({ world, save, recentTurnsText, existingMemories = [] }) {
  const prevTitles = existingMemories.slice(-6).map((m) => `- ${m.title}: ${m.summary}`).join('\n');
  const systemPrompt = [
    '你是「第零幕（ActZero）」的位面记忆归档官。请将近期剧情压缩为一条精炼、客观、高信息密度的事件记忆，只输出纯 JSON 对象，不要附加任何解释。',
    '返回格式：',
    '{',
    '  "title": "8~18字事件标题",',
    '  "summary": "80~180字关键事实、因果与人物关系变化摘要",',
    '  "keywords": ["地点/道具/核心词1", "核心词2", "核心词3"],',
    '  "characters": ["参与人物1", "参与人物2"]',
    '}'
  ].join('\n');

  const userPrompt = [
    `【当前位面】${world?.name || '未知位面'}`,
    `【当前 HUD】时间：${save?.hud?.time || '未知'} | 地点：${save?.hud?.location || '未知'}`,
    prevTitles ? `【已有近期记忆（避免重复总结）】\n${prevTitles}` : '',
    '【待整理的近期剧情】',
    recentTurnsText || '（暂无剧情文本）',
    '',
    '请直接输出 JSON：'
  ].filter(Boolean).join('\n\n');

  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt }
  ];
}

/**
 * 构建快穿大厅「AI 辅助生成世界草稿」Prompt
 * @param {string} ideaPrompt
 * @returns {Array<{ role: string, content: string }>}
 */
export function buildWorldDraftMessages(ideaPrompt) {
  const systemPrompt = [
    '你是快穿文字冒险世界观架构师。请根据用户的灵感，生成一份可直接导入「第零幕」的世界草稿 JSON。只输出纯 JSON，不要附加任何说明文字。',
    '严格使用以下字段结构：',
    '{',
    '  "name": "世界名称（4~14字）",',
    '  "genre": "题材标签（如：都市异能 / 民国谍战 / 宫廷权谋 / 无限流副本）",',
    '  "summary": "100~220字世界观背景、核心冲突与氛围简介",',
    '  "openings": [',
    '    { "title": "开场白标题", "content": "200~400字极具代入感的第二人称开场剧情，最后给出悬念或切入点" }',
    '  ],',
    '  "statSchema": [',
    '    { "key": "sanity", "label": "理智", "defaultVal": 80 },',
    '    { "key": "reputation", "label": "声望", "defaultVal": 20 }',
    '  ],',
    '  "initialNpcs": [',
    '    { "name": "关键NPC名", "role": "身份", "tier": "main", "desc": "性格与立场简述", "appearanceTags": "外貌关键词", "stats": { "好感": 10 } }',
    '  ]',
    '}'
  ].join('\n');

  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: `请根据以下灵感构思快穿世界草稿：\n${ideaPrompt}` }
  ];
}
