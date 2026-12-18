// ============================================================================
// 第零幕 (ActZero) - ActZeroDB (IndexedDB v1) 数据持久层
// 严格锁定 9 张 ObjectStore，提供全表 CRUD 与轻量 JSON 备份导出/导入
// ============================================================================

import { uid, deepClone } from './utils.js';

const DB_NAME = 'ActZeroDB';
const DB_VERSION = 1;

export const STORE_NAMES = [
  'settings',
  'presets',
  'worldbooks',
  'personas',
  'worlds',
  'saves',
  'nodes',
  'memories',
  'logs'
];

const MAX_LOG_ENTRIES = 20;

let dbInstance = null;

/**
 * 生成默认全局设置（严格匹配契约字段）
 */
export function createDefaultSettings() {
  return {
    id: 'global',
    apiProfiles: [],
    activeMainApiId: '',
    activeAuxApiId: '',
    auxSwitches: {
      hud: true,
      stats: true,
      items: true,
      memory: true
    },
    theme: 'night',
    thinkTags: [
      { start: '<think>', end: '</think>' }
    ],
    regexRules: [],
    reserved: {
      imageApi: null,
      musicApi: null,
      embeddingApi: null,
      petConfig: null,
      systemPoints: 0,
      systemInventory: []
    }
  };
}

/**
 * 生成内置默认快穿预设（模块化槽位）
 */
export function createDefaultPreset() {
  return {
    id: 'preset_default_actzero',
    name: '第零幕 · 标准快穿叙事预设',
    slots: [
      {
        id: 'slot_sys_core',
        name: '核心叙事指令',
        type: 'custom',
        role: 'system',
        enabled: true,
        content: [
          '你是「第零幕（ActZero）」快穿文字冒险引擎的主叙事作家，负责以高度沉浸、细腻且富有张力的文学笔法推进剧情。',
          '创作要求：',
          '1. 严格遵循当前位面设定、宿主身份与在场人物的性格逻辑，禁止替宿主直接替身做重大决定或跳过关键互动。',
          '2. 注重感官细节、情绪潜台词与场景氛围，保持中文叙事的自然流畅，避免空洞的总结与说教。',
          '3. 你只需专注于正文叙事，切勿在正文中输出任何数值面板、JSON 代码或系统结算报表（数值与状态变更由后台结算引擎独立处理）。',
          '4. 在每次回复的正文最末尾，另起一行使用严格格式提供 3 个风格各异的行动建议，供宿主参考：',
          '<options>["行动选项一","行动选项二","行动选项三"]</options>'
        ].join('\n')
      },
      {
        id: 'slot_worldbook',
        name: '世界书动态注入',
        type: 'worldbook',
        role: 'system',
        enabled: true,
        content: ''
      },
      {
        id: 'slot_persona',
        name: '宿主本体与位面身份',
        type: 'persona',
        role: 'system',
        enabled: true,
        content: ''
      },
      {
        id: 'slot_teammates',
        name: '同行队友档案',
        type: 'teammates',
        role: 'system',
        enabled: true,
        content: ''
      },
      {
        id: 'slot_hud',
        name: '当前环境 HUD 与实时状态',
        type: 'hud',
        role: 'system',
        enabled: true,
        content: ''
      },
      {
        id: 'slot_memory',
        name: '已召回的位面记忆',
        type: 'memory',
        role: 'system',
        enabled: true,
        content: ''
      },
      {
        id: 'slot_history',
        name: '剧情对话历史',
        type: 'history',
        role: 'user',
        enabled: true,
        content: ''
      },
      {
        id: 'slot_directive',
        name: '本回合道具介入与导演指令',
        type: 'directive',
        role: 'system',
        enabled: true,
        content: ''
      }
    ]
  };
}

/**
 * 生成默认宿主档案（开箱即可创建存档，用户随时可修改）
 */
export function createDefaultHost() {
  return {
    id: 'persona_host_default',
    type: 'host',
    name: '零号宿主',
    title: '界外穿行者',
    desc: '穿梭于不同叙事位面的旅人，冷静敏锐，善于在既定剧本的缝隙里寻找破局之道。',
    appearanceTags: '神情克制, 观察力敏锐',
    relationship: '宿主本体',
    avatar: null,
    reserved: {
      cocSheet: null
    }
  };
}

/**
 * 补全 settings 缺省字段，确保升级与导入后结构严格一致
 * @param {Object} raw
 */
export function normalizeSettings(raw) {
  const def = createDefaultSettings();
  const merged = Object.assign({}, def, raw || {}, { id: 'global' });
  merged.apiProfiles = Array.isArray(merged.apiProfiles) ? merged.apiProfiles : [];
  merged.auxSwitches = Object.assign({}, def.auxSwitches, merged.auxSwitches || {});
  merged.theme = merged.theme === 'day' ? 'day' : 'night';
  merged.thinkTags = Array.isArray(merged.thinkTags) && merged.thinkTags.length > 0
    ? merged.thinkTags
    : def.thinkTags;
  merged.regexRules = Array.isArray(merged.regexRules) ? merged.regexRules : [];
  merged.reserved = Object.assign({}, def.reserved, merged.reserved || {});
  return merged;
}

/**
 * 打开 ActZeroDB
 * @returns {Promise<IDBDatabase>}
 */
function openDatabase() {
  if (dbInstance) {
    return Promise.resolve(dbInstance);
  }

  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const database = event.target.result;

      if (!database.objectStoreNames.contains('settings')) {
        database.createObjectStore('settings', { keyPath: 'id' });
      }
      if (!database.objectStoreNames.contains('presets')) {
        database.createObjectStore('presets', { keyPath: 'id' });
      }
      if (!database.objectStoreNames.contains('worldbooks')) {
        database.createObjectStore('worldbooks', { keyPath: 'id' });
      }
      if (!database.objectStoreNames.contains('personas')) {
        database.createObjectStore('personas', { keyPath: 'id' });
      }
      if (!database.objectStoreNames.contains('worlds')) {
        database.createObjectStore('worlds', { keyPath: 'id' });
      }
      if (!database.objectStoreNames.contains('saves')) {
        const savesStore = database.createObjectStore('saves', { keyPath: 'id' });
        savesStore.createIndex('worldId', 'worldId', { unique: false });
      }
      if (!database.objectStoreNames.contains('nodes')) {
        const nodesStore = database.createObjectStore('nodes', { keyPath: 'id' });
        nodesStore.createIndex('saveId', 'saveId', { unique: false });
      }
      if (!database.objectStoreNames.contains('memories')) {
        const memStore = database.createObjectStore('memories', { keyPath: 'id' });
        memStore.createIndex('saveId', 'saveId', { unique: false });
      }
      if (!database.objectStoreNames.contains('logs')) {
        database.createObjectStore('logs', { keyPath: 'id' });
      }
    };

    request.onsuccess = (event) => {
      dbInstance = event.target.result;
      dbInstance.onversionchange = () => {
        if (dbInstance) {
          dbInstance.close();
          dbInstance = null;
        }
      };
      resolve(dbInstance);
    };

    request.onerror = () => {
      reject(request.error || new Error('无法打开 ActZeroDB'));
    };
  });
}

/**
 * 执行单表事务辅助方法
 * @param {string} storeName
 * @param {'readonly'|'readwrite'} mode
 * @param {(store: IDBObjectStore) => IDBRequest|void} operation
 */
async function runStore(storeName, mode, operation) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    let resultValue;
    let hasRequest = false;

    try {
      const req = operation(store);
      if (req && typeof req === 'object' && 'onsuccess' in req) {
        hasRequest = true;
        req.onsuccess = () => {
          resultValue = req.result;
        };
        req.onerror = () => {
          reject(req.error || new Error(`数据库读取失败: ${storeName}`));
        };
      }
    } catch (err) {
      reject(err);
      return;
    }

    tx.oncomplete = () => resolve(hasRequest ? resultValue : undefined);
    tx.onerror = () => reject(tx.error || new Error(`数据库事务失败: ${storeName}`));
    tx.onabort = () => reject(tx.error || new Error(`数据库事务中断: ${storeName}`));
  });
}

/**
 * 数据库统一访问接口
 */
export const db = {
  /**
   * 初始化数据库并注入必要的默认数据
   */
  async init() {
    await openDatabase();

    const existingSettings = await this.get('settings', 'global');
    if (!existingSettings) {
      await this.put('settings', createDefaultSettings());
    }

    const presets = await this.getAll('presets');
    if (presets.length === 0) {
      await this.put('presets', createDefaultPreset());
    }

    const personas = await this.getAll('personas');
    const hasHost = personas.some((p) => p.type === 'host');
    if (!hasHost) {
      await this.put('personas', createDefaultHost());
    }

    return this.getSettings();
  },

  /**
   * 按主键获取单条记录
   */
  async get(storeName, id) {
    if (id === null || id === undefined || id === '') return null;
    const res = await runStore(storeName, 'readonly', (store) => store.get(id));
    return res !== undefined ? res : null;
  },

  /**
   * 获取整表记录
   */
  async getAll(storeName) {
    const res = await runStore(storeName, 'readonly', (store) => store.getAll());
    return Array.isArray(res) ? res : [];
  },

  /**
   * 按索引查询记录
   */
  async getByIndex(storeName, indexName, value) {
    const res = await runStore(storeName, 'readonly', (store) => {
      const index = store.index(indexName);
      return index.getAll(value);
    });
    return Array.isArray(res) ? res : [];
  },

  /**
   * 新增或更新单条记录
   */
  async put(storeName, record) {
    await runStore(storeName, 'readwrite', (store) => store.put(record));
    return record;
  },

  /**
   * 批量写入记录
   */
  async putMany(storeName, records) {
    if (!Array.isArray(records) || records.length === 0) return;
    await runStore(storeName, 'readwrite', (store) => {
      for (let i = 0; i < records.length; i += 1) {
        store.put(records[i]);
      }
    });
  },

  /**
   * 按主键删除记录
   */
  async delete(storeName, id) {
    await runStore(storeName, 'readwrite', (store) => store.delete(id));
  },

  /**
   * 清空指定表
   */
  async clear(storeName) {
    await runStore(storeName, 'readwrite', (store) => store.clear());
  },

  /**
   * 获取规范化后的全局设置
   */
  async getSettings() {
    const raw = await this.get('settings', 'global');
    return normalizeSettings(raw);
  },

  /**
   * 保存全局设置
   */
  async saveSettings(nextSettings) {
    const normalized = normalizeSettings(nextSettings);
    await this.put('settings', normalized);
    return normalized;
  },

  /**
   * 写入请求日志，并自动裁剪仅保留最近 20 条
   */
  async addLog(logInput) {
    const entry = {
      id: logInput.id || uid('log'),
      type: logInput.type === 'aux' ? 'aux' : 'main',
      requestPayload: logInput.requestPayload !== undefined ? logInput.requestPayload : null,
      responseText: typeof logInput.responseText === 'string' ? logInput.responseText : '',
      tokenEstimate: Number.isFinite(Number(logInput.tokenEstimate)) ? Number(logInput.tokenEstimate) : 0,
      status: logInput.status || 'ok',
      createdAt: logInput.createdAt || Date.now()
    };

    await this.put('logs', entry);

    const allLogs = await this.getAll('logs');
    if (allLogs.length > MAX_LOG_ENTRIES) {
      allLogs.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      const stale = allLogs.slice(MAX_LOG_ENTRIES);
      await runStore('logs', 'readwrite', (store) => {
        for (let i = 0; i < stale.length; i += 1) {
          store.delete(stale[i].id);
        }
      });
    }

    return entry;
  },

  /**
   * 级联删除单个存档及其所有节点、记忆
   */
  async deleteSaveCascade(saveId) {
    const [nodes, memories] = await Promise.all([
      this.getByIndex('nodes', 'saveId', saveId),
      this.getByIndex('memories', 'saveId', saveId)
    ]);

    if (nodes.length > 0) {
      await runStore('nodes', 'readwrite', (store) => {
        for (let i = 0; i < nodes.length; i += 1) {
          store.delete(nodes[i].id);
        }
      });
    }

    if (memories.length > 0) {
      await runStore('memories', 'readwrite', (store) => {
        for (let i = 0; i < memories.length; i += 1) {
          store.delete(memories[i].id);
        }
      });
    }

    await this.delete('saves', saveId);
  },

  /**
   * 级联删除世界及其下属全部存档、节点与记忆
   */
  async deleteWorldCascade(worldId) {
    const saves = await this.getByIndex('saves', 'worldId', worldId);
    for (let i = 0; i < saves.length; i += 1) {
      await this.deleteSaveCascade(saves[i].id);
    }
    await this.delete('worlds', worldId);
  },

  /**
   * 导出轻量 JSON 备份（默认不包含 logs，并支持选择是否隐藏 API 密钥）
   * @param {{ includeApiKeys?: boolean, includeLogs?: boolean }} [options]
   */
  async exportBackup(options = {}) {
    const includeApiKeys = Boolean(options.includeApiKeys);
    const includeLogs = Boolean(options.includeLogs);

    const [
      settings,
      presets,
      worldbooks,
      personas,
      worlds,
      saves,
      nodes,
      memories,
      logs
    ] = await Promise.all([
      this.getSettings(),
      this.getAll('presets'),
      this.getAll('worldbooks'),
      this.getAll('personas'),
      this.getAll('worlds'),
      this.getAll('saves'),
      this.getAll('nodes'),
      this.getAll('memories'),
      includeLogs ? this.getAll('logs') : Promise.resolve([])
    ]);

    const settingsCopy = deepClone(settings);
    if (!includeApiKeys && Array.isArray(settingsCopy.apiProfiles)) {
      settingsCopy.apiProfiles = settingsCopy.apiProfiles.map((profile) => ({
        ...profile,
        apiKey: ''
      }));
    }

    return {
      app: 'ActZero',
      schemaVersion: DB_VERSION,
      exportedAt: Date.now(),
      data: {
        settings: [settingsCopy],
        presets,
        worldbooks,
        personas,
        worlds,
        saves,
        nodes,
        memories,
        logs
      }
    };
  },

  /**
   * 导入 JSON 备份并全量还原到 ActZeroDB
   * @param {Object} payload
   * @param {{ preserveApiKeys?: boolean }} [options]
   */
  async importBackup(payload, options = {}) {
    if (!payload || typeof payload !== 'object' || !payload.data || typeof payload.data !== 'object') {
      throw new Error('备份文件格式无效：缺少 data 节点');
    }

    const preserveApiKeys = Boolean(options.preserveApiKeys);
    const existingSettings = preserveApiKeys ? await this.getSettings() : null;
    const oldKeyMap = new Map();

    if (existingSettings && Array.isArray(existingSettings.apiProfiles)) {
      for (let i = 0; i < existingSettings.apiProfiles.length; i += 1) {
        const p = existingSettings.apiProfiles[i];
        if (p && p.id && p.apiKey) {
          oldKeyMap.set(p.id, p.apiKey);
        }
      }
    }

    for (let i = 0; i < STORE_NAMES.length; i += 1) {
      const storeName = STORE_NAMES[i];
      const incoming = payload.data[storeName];
      if (!Array.isArray(incoming)) {
        continue;
      }

      await this.clear(storeName);

      if (storeName === 'settings') {
        const rawGlobal = incoming.find((item) => item && item.id === 'global') || incoming[0] || {};
        const normalized = normalizeSettings(rawGlobal);
        if (preserveApiKeys) {
          normalized.apiProfiles = normalized.apiProfiles.map((profile) => {
            if (!profile.apiKey && oldKeyMap.has(profile.id)) {
              return { ...profile, apiKey: oldKeyMap.get(profile.id) };
            }
            return profile;
          });
        }
        await this.put('settings', normalized);
      } else if (incoming.length > 0) {
        await this.putMany(storeName, incoming);
      }
    }

    // 确保基础条目不为空
    await this.init();
  }
};
