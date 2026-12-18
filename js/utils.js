// ============================================================================
// 第零幕 (ActZero) - 通用工具库
// UUID、轻量安全 Markdown 渲染、酒馆世界书 JSON 兼容导入、草稿防吞字缓存
// ============================================================================

const DRAFT_PREFIX = 'actzero_draft_v1_';

/**
 * 生成唯一 ID
 * @param {string} [prefix]
 * @returns {string}
 */
export function uid(prefix = '') {
  let core = '';
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    core = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  } else {
    const timePart = Date.now().toString(36);
    const randPart = Math.random().toString(36).slice(2, 10);
    core = `${timePart}${randPart}`;
  }
  return prefix ? `${prefix}_${core}` : core;
}

/**
 * 深拷贝对象
 * @template T
 * @param {T} value
 * @returns {T}
 */
export function deepClone(value) {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value);
    } catch (_err) {
      // 降级到 JSON 拷贝
    }
  }
  return JSON.parse(JSON.stringify(value));
}

/**
 * HTML 实体转义（防 XSS）
 * @param {string} str
 * @returns {string}
 */
export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 正则表达式特殊字符转义
 * @param {string} str
 * @returns {string}
 */
export function escapeRegExp(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 行内 Markdown 安全渲染（输入必须是已经 escapeHtml 的文本）
 * @param {string} escapedText
 * @returns {string}
 */
function renderInlineMarkdown(escapedText) {
  let html = escapedText;
  const codePlaceholders = [];

  // 先提取行内代码，避免内部符号被误解析
  html = html.replace(/`([^`\n]+)`/g, (_match, code) => {
    const token = `\u0000CODE_${codePlaceholders.length}\u0000`;
    codePlaceholders.push(`<code>${code}</code>`);
    return token;
  });

  // 粗斜体 ***text***
  html = html.replace(/\*\*\*([^*\n]+?)\*\*\*/g, '<strong><em>$1</em></strong>');
  // 加粗 **text** 或 __text__
  html = html.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/__([^_\n]+?)__/g, '<strong>$1</strong>');
  // 斜体 *text*
  html = html.replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g, '$1<em>$2</em>');
  // 删除线 ~~text~~
  html = html.replace(/~~([^~\n]+?)~~/g, '<del>$1</del>');

  // 还原行内代码
  html = html.replace(/\u0000CODE_(\d+)\u0000/g, (_match, idx) => {
    return codePlaceholders[Number(idx)] || '';
  });

  return html;
}

/**
 * 轻量安全 Markdown 渲染器（纯原生，零依赖，防 XSS）
 * @param {string} rawText
 * @returns {string}
 */
export function renderMarkdown(rawText) {
  if (!rawText) return '';

  const normalized = String(rawText).replace(/\r\n/g, '\n');
  const fencedBlocks = [];

  // 先提取围栏代码块
  const withPlaceholders = normalized.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_match, _lang, code) => {
    const token = `\n\u0000FENCE_${fencedBlocks.length}\u0000\n`;
    fencedBlocks.push(`<pre><code>${escapeHtml(code.replace(/\n$/, ''))}</code></pre>`);
    return token;
  });

  const lines = withPlaceholders.split('\n');
  const output = [];
  let paragraphLines = [];
  let listType = null; // 'ul' | 'ol' | null
  let listItems = [];
  let quoteLines = [];

  const flushParagraph = () => {
    if (paragraphLines.length === 0) return;
    const content = paragraphLines.map((line) => renderInlineMarkdown(escapeHtml(line))).join('<br>');
    output.push(`<p>${content}</p>`);
    paragraphLines = [];
  };

  const flushList = () => {
    if (!listType || listItems.length === 0) {
      listType = null;
      listItems = [];
      return;
    }
    const itemsHtml = listItems.map((item) => `<li>${renderInlineMarkdown(escapeHtml(item))}</li>`).join('');
    output.push(`<${listType}>${itemsHtml}</${listType}>`);
    listType = null;
    listItems = [];
  };

  const flushQuote = () => {
    if (quoteLines.length === 0) return;
    const content = quoteLines.map((line) => renderInlineMarkdown(escapeHtml(line))).join('<br>');
    output.push(`<blockquote>${content}</blockquote>`);
    quoteLines = [];
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();

    // 围栏代码块占位符
    const fenceMatch = trimmed.match(/^\u0000FENCE_(\d+)\u0000$/);
    if (fenceMatch) {
      flushParagraph();
      flushList();
      flushQuote();
      output.push(fencedBlocks[Number(fenceMatch[1])] || '');
      continue;
    }

    // 空行
    if (trimmed === '') {
      flushParagraph();
      flushList();
      flushQuote();
      continue;
    }

    // 水平分割线
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      flushParagraph();
      flushList();
      flushQuote();
      output.push('<hr>');
      continue;
    }

    // 标题 # ~ ####
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      flushParagraph();
      flushList();
      flushQuote();
      const level = headingMatch[1].length;
      output.push(`<h${level}>${renderInlineMarkdown(escapeHtml(headingMatch[2]))}</h${level}>`);
      continue;
    }

    // 引用 >
    const quoteMatch = line.match(/^\s*>\s?(.*)$/);
    if (quoteMatch) {
      flushParagraph();
      flushList();
      quoteLines.push(quoteMatch[1]);
      continue;
    }

    // 无序列表
    const ulMatch = line.match(/^\s*[-*+]\s+(.+)$/);
    if (ulMatch) {
      flushParagraph();
      flushQuote();
      if (listType && listType !== 'ul') {
        flushList();
      }
      listType = 'ul';
      listItems.push(ulMatch[1]);
      continue;
    }

    // 有序列表
    const olMatch = line.match(/^\s*\d+\.\s+(.+)$/);
    if (olMatch) {
      flushParagraph();
      flushQuote();
      if (listType && listType !== 'ol') {
        flushList();
      }
      listType = 'ol';
      listItems.push(olMatch[1]);
      continue;
    }

    // 普通段落文本
    flushList();
    flushQuote();
    paragraphLines.push(line);
  }

  flushParagraph();
  flushList();
  flushQuote();

  return output.join('');
}

/**
 * 相对时间格式化
 * @param {number} ts
 * @returns {string}
 */
export function formatTime(ts) {
  if (!ts) return '未知时间';
  const now = Date.now();
  const diff = Math.max(0, now - ts);
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return '刚刚';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} 分钟前`;
  const hour = Math.floor(min / 60);
  if (hour < 24) return `${hour} 小时前`;
  const day = Math.floor(hour / 24);
  if (day < 7) return `${day} 天前`;
  return formatDateTime(ts);
}

/**
 * 标准日期时间格式化
 * @param {number} ts
 * @returns {string}
 */
export function formatDateTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 粗略估算文本或消息数组的 Token 数
 * @param {string|Array|Object} input
 * @returns {number}
 */
export function estimateTokens(input) {
  let text = '';
  if (typeof input === 'string') {
    text = input;
  } else if (input !== null && input !== undefined) {
    try {
      text = JSON.stringify(input);
    } catch (_err) {
      text = String(input);
    }
  }
  if (!text) return 0;

  let cjkCount = 0;
  let otherCount = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0x4e00 && code <= 0x9fff) {
      cjkCount += 1;
    } else {
      otherCount += 1;
    }
  }
  return Math.ceil(cjkCount * 0.72 + otherCount * 0.28);
}

/**
 * 从字符串或数组中提取关键词列表
 * @param {string|Array} rawKeys
 * @returns {string[]}
 */
function normalizeKeys(rawKeys) {
  if (!rawKeys) return [];
  if (Array.isArray(rawKeys)) {
    return rawKeys
      .map((item) => String(item || '').trim())
      .filter(Boolean);
  }
  if (typeof rawKeys === 'string') {
    return rawKeys
      .split(/[,，、\n]+/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

/**
 * 酒馆 (SillyTavern) 世界书 JSON 兼容导入解析
 * 自动映射蓝灯 constant 与绿灯 key / keys，严格产出 ActZeroDB worldbooks 结构
 * @param {Object|Array} jsonData
 * @param {string} [fallbackName]
 * @returns {{ id: string, name: string, entries: Array<{ uid: string|number, keys: string[], constant: boolean, content: string, enabled: boolean, order: number }> }}
 */
export function parseTavernWorldbook(jsonData, fallbackName = '导入的世界书') {
  if (!jsonData || typeof jsonData !== 'object') {
    throw new Error('无效的 JSON 格式，无法识别为世界书');
  }

  let rawEntries = [];
  let bookName = fallbackName;

  if (Array.isArray(jsonData)) {
    rawEntries = jsonData;
  } else if (Array.isArray(jsonData.entries)) {
    rawEntries = jsonData.entries;
    if (typeof jsonData.name === 'string' && jsonData.name.trim()) {
      bookName = jsonData.name.trim();
    }
  } else if (jsonData.entries && typeof jsonData.entries === 'object') {
    rawEntries = Object.values(jsonData.entries);
    if (typeof jsonData.name === 'string' && jsonData.name.trim()) {
      bookName = jsonData.name.trim();
    }
  } else if (jsonData.character_book && Array.isArray(jsonData.character_book.entries)) {
    // 兼容角色卡内嵌 character_book
    rawEntries = jsonData.character_book.entries;
    if (typeof jsonData.character_book.name === 'string' && jsonData.character_book.name.trim()) {
      bookName = jsonData.character_book.name.trim();
    }
  } else {
    throw new Error('未在 JSON 中找到 entries 条目列表');
  }

  const entries = rawEntries
    .filter((item) => item && typeof item === 'object')
    .map((item, idx) => {
      const primaryKeys = normalizeKeys(item.keys !== undefined ? item.keys : item.key);
      const secondaryKeys = normalizeKeys(item.keysecondary || item.secondary_keys);
      const mergedKeys = Array.from(new Set([...primaryKeys, ...secondaryKeys]));

      const isConstant = Boolean(item.constant === true || item.selective === false && mergedKeys.length === 0 && item.constant !== false);
      const isEnabled = item.enabled !== undefined
        ? Boolean(item.enabled)
        : (item.disable !== undefined ? !Boolean(item.disable) : true);

      const orderRaw = item.order !== undefined
        ? item.order
        : (item.insertion_order !== undefined ? item.insertion_order : 100);
      const orderNum = Number.isFinite(Number(orderRaw)) ? Number(orderRaw) : 100;

      const rawContent = typeof item.content === 'string' ? item.content : '';
      const comment = typeof item.comment === 'string' && item.comment.trim()
        ? item.comment.trim()
        : (typeof item.name === 'string' ? item.name.trim() : '');

      // 如果原酒馆条目有备注标题但正文未包含，则作为首行标注便于辨识，同时保持字段干净
      const finalContent = comment && rawContent && !rawContent.startsWith(`【${comment}】`)
        ? `【${comment}】\n${rawContent}`
        : (rawContent || comment);

      return {
        uid: item.uid !== undefined && item.uid !== null ? String(item.uid) : uid(`wb_${idx}`),
        keys: mergedKeys,
        constant: isConstant,
        content: finalContent,
        enabled: isEnabled,
        order: orderNum
      };
    })
    .filter((entry) => entry.content.trim().length > 0);

  return {
    id: uid('wb'),
    name: bookName.replace(/\.json$/i, ''),
    entries
  };
}

/**
 * 容错提取 LLM 输出中的 JSON 对象或数组
 * @param {string} rawText
 * @returns {any|null}
 */
export function extractJsonFromText(rawText) {
  if (!rawText || typeof rawText !== 'string') return null;

  const candidates = [];
  const trimmed = rawText.trim();

  // 1. 优先提取 ```json ... ``` 或 ``` ... ``` 代码块
  const codeBlockRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match = codeBlockRegex.exec(trimmed);
  while (match !== null) {
    if (match[1] && match[1].trim()) {
      candidates.push(match[1].trim());
    }
    match = codeBlockRegex.exec(trimmed);
  }

  // 2. 尝试原文直接解析
  candidates.push(trimmed);

  // 3. 截取最外层 { ... } 或 [ ... ]
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }

  const firstBracket = trimmed.indexOf('[');
  const lastBracket = trimmed.lastIndexOf(']');
  if (firstBracket !== -1 && lastBracket > firstBracket) {
    candidates.push(trimmed.slice(firstBracket, lastBracket + 1));
  }

  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = candidates[i];
    try {
      return JSON.parse(candidate);
    } catch (_err) {
      // 容错：去除尾随逗号后重试
      try {
        const cleaned = candidate.replace(/,\s*([}\]])/g, '$1');
        return JSON.parse(cleaned);
      } catch (_err2) {
        // 继续尝试下一候选
      }
    }
  }

  return null;
}

/**
 * 草稿防吞字：保存到 localStorage
 * @param {string} saveId
 * @param {{ text?: string, ooc?: string }} draft
 */
export function saveDraft(saveId, draft) {
  if (!saveId) return;
  try {
    const key = `${DRAFT_PREFIX}${saveId}`;
    const text = typeof draft.text === 'string' ? draft.text : '';
    const ooc = typeof draft.ooc === 'string' ? draft.ooc : '';
    if (!text && !ooc) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify({ text, ooc, updatedAt: Date.now() }));
    }
  } catch (_err) {
    // localStorage 满或不可用时静默降级
  }
}

/**
 * 草稿防吞字：读取缓存
 * @param {string} saveId
 * @returns {{ text: string, ooc: string }}
 */
export function loadDraft(saveId) {
  if (!saveId) return { text: '', ooc: '' };
  try {
    const raw = localStorage.getItem(`${DRAFT_PREFIX}${saveId}`);
    if (!raw) return { text: '', ooc: '' };
    const parsed = JSON.parse(raw);
    return {
      text: typeof parsed.text === 'string' ? parsed.text : '',
      ooc: typeof parsed.ooc === 'string' ? parsed.ooc : ''
    };
  } catch (_err) {
    return { text: '', ooc: '' };
  }
}

/**
 * 草稿防吞字：清除缓存
 * @param {string} saveId
 */
export function clearDraft(saveId) {
  if (!saveId) return;
  try {
    localStorage.removeItem(`${DRAFT_PREFIX}${saveId}`);
  } catch (_err) {
    // 忽略
  }
}

/**
 * 下载 JSON 文件
 * @param {string} filename
 * @param {Object} data
 */
export function downloadJson(filename, data) {
  const jsonText = JSON.stringify(data, null, 2);
  const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * 读取本地文件为 UTF-8 文本
 * @param {File} file
 * @returns {Promise<string>}
 */
export function readFileAsText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('文件读取失败'));
    reader.readAsText(file, 'UTF-8');
  });
}

/**
 * 防抖函数
 * @param {Function} fn
 * @param {number} delay
 * @returns {Function}
 */
export function debounce(fn, delay = 250) {
  let timer = null;
  return function debounced(...args) {
    if (timer !== null) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = null;
      fn.apply(this, args);
    }, delay);
  };
}
