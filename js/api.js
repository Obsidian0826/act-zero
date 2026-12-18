// ============================================================================
// 第零幕 (ActZero) - 主/副 API 请求封装
// 兼容 OpenAI Chat Completions 格式与 SSE 流式输出、连通性测试与请求日志记录
// ============================================================================

import { db } from './db.js';
import { estimateTokens } from './utils.js';

export const AUX_MODE_SAME_AS_MAIN = '__SAME_AS_MAIN__';
export const AUX_MODE_DISABLED = '__DISABLED__';

/**
 * 规范化 OpenAI 兼容 Chat Completions 接口地址
 * @param {string} baseUrl
 * @returns {string}
 */
export function normalizeChatEndpoint(baseUrl) {
  const trimmed = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new Error('API Base URL 不能为空');
  }
  if (/\/chat\/completions$/i.test(trimmed)) {
    return trimmed;
  }
  if (/\/v\d+(?:alpha|beta)?$/i.test(trimmed)) {
    return `${trimmed}/chat/completions`;
  }
  return `${trimmed}/v1/chat/completions`;
}

/**
 * 规范化模型列表接口地址
 * @param {string} baseUrl
 * @returns {string}
 */
export function normalizeModelsEndpoint(baseUrl) {
  const trimmed = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new Error('API Base URL 不能为空');
  }
  if (/\/chat\/completions$/i.test(trimmed)) {
    return trimmed.replace(/\/chat\/completions$/i, '/models');
  }
  if (/\/v\d+(?:alpha|beta)?$/i.test(trimmed)) {
    return `${trimmed}/models`;
  }
  return `${trimmed}/v1/models`;
}

/**
 * 从全局设置中解析主或副 API 方案
 * @param {Object} settings
 * @param {'main'|'aux'} kind
 * @returns {{ id: string, name: string, baseUrl: string, apiKey: string, model: string } | null}
 */
export function resolveApiProfile(settings, kind = 'main') {
  if (!settings || !Array.isArray(settings.apiProfiles) || settings.apiProfiles.length === 0) {
    return null;
  }

  const findById = (id) => settings.apiProfiles.find((p) => p && p.id === id) || null;
  const mainProfile = findById(settings.activeMainApiId) || settings.apiProfiles[0] || null;

  if (kind === 'main') {
    return mainProfile;
  }

  const auxId = settings.activeAuxApiId;
  if (auxId === AUX_MODE_DISABLED) {
    return null;
  }
  if (!auxId || auxId === AUX_MODE_SAME_AS_MAIN) {
    return mainProfile;
  }
  return findById(auxId) || mainProfile;
}

/**
 * 构造请求头
 * @param {{ apiKey?: string }} profile
 */
function buildHeaders(profile) {
  const headers = {
    'Content-Type': 'application/json'
  };
  if (profile && profile.apiKey && String(profile.apiKey).trim()) {
    headers.Authorization = `Bearer ${String(profile.apiKey).trim()}`;
  }
  return headers;
}

/**
 * 提取错误文本
 * @param {Response} response
 */
async function readErrorText(response) {
  try {
    const text = await response.text();
    if (!text) return `HTTP ${response.status}`;
    try {
      const json = JSON.parse(text);
      const msg = json?.error?.message || json?.message || json?.detail;
      return msg ? `HTTP ${response.status}: ${msg}` : `HTTP ${response.status}: ${text.slice(0, 200)}`;
    } catch (_err) {
      return `HTTP ${response.status}: ${text.slice(0, 200)}`;
    }
  } catch (_err) {
    return `HTTP ${response.status}`;
  }
}

/**
 * 清洗用于日志保存的 payload（避免泄露大段无效内容同时保留排查信息）
 */
function buildLogPayload(endpoint, body) {
  return {
    endpoint,
    model: body.model,
    stream: Boolean(body.stream),
    temperature: body.temperature,
    messages: body.messages
  };
}

/**
 * 主 API / 流式对话请求封装
 * 支持标准 OpenAI SSE、推理模型 reasoning_content 自动包入 <think> 标签、以及非流式 JSON 降级
 * @param {Object} params
 * @param {Object} params.profile
 * @param {Array<{ role: string, content: string }>} params.messages
 * @param {number} [params.temperature]
 * @param {number} [params.maxTokens]
 * @param {AbortSignal} [params.signal]
 * @param {(deltaText: string, fullText: string) => void} [params.onDelta]
 * @param {'main'|'aux'} [params.logType]
 * @returns {Promise<{ text: string, aborted: boolean }>}
 */
export async function streamChatCompletion({
  profile,
  messages,
  temperature = 0.85,
  maxTokens,
  signal,
  onDelta,
  logType = 'main'
}) {
  if (!profile || !profile.baseUrl || !profile.model) {
    throw new Error('请先在「接口与设置」中配置有效的主 API 方案与模型名');
  }

  const endpoint = normalizeChatEndpoint(profile.baseUrl);
  const body = {
    model: String(profile.model).trim(),
    messages,
    temperature,
    stream: true
  };
  if (Number.isFinite(Number(maxTokens)) && Number(maxTokens) > 0) {
    body.max_tokens = Number(maxTokens);
  }

  let fullText = '';
  let inReasoningBlock = false;
  let aborted = false;
  let statusLabel = 'ok';

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: buildHeaders(profile),
      body: JSON.stringify(body),
      signal
    });

    if (!response.ok) {
      const errMsg = await readErrorText(response);
      statusLabel = `error:${response.status}`;
      throw new Error(errMsg);
    }

    const contentType = (response.headers.get('content-type') || '').toLowerCase();

    // 兼容部分反代忽略 stream:true 直接返回完整 JSON
    if (contentType.includes('application/json') && !contentType.includes('text/event-stream')) {
      const json = await response.json();
      const msg = json?.choices?.[0]?.message || {};
      const reasoning = msg.reasoning_content || msg.reasoning || '';
      const content = msg.content || '';
      fullText = reasoning ? `<think>\n${reasoning}\n</think>\n${content}` : content;
      if (typeof onDelta === 'function' && fullText) {
        onDelta(fullText, fullText);
      }
      return { text: fullText, aborted: false };
    }

    if (!response.body) {
      throw new Error('浏览器未返回可读响应流');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    const pushChunk = (piece) => {
      if (!piece) return;
      fullText += piece;
      if (typeof onDelta === 'function') {
        onDelta(piece, fullText);
      }
    };

    const processLine = (rawLine) => {
      const line = rawLine.trim();
      if (!line || line.startsWith(':')) return;
      if (!line.startsWith('data:')) return;

      const dataStr = line.slice(5).trim();
      if (!dataStr || dataStr === '[DONE]') {
        if (inReasoningBlock) {
          inReasoningBlock = false;
          pushChunk('\n</think>\n');
        }
        return;
      }

      let parsed;
      try {
        parsed = JSON.parse(dataStr);
      } catch (_err) {
        return;
      }

      const choice = parsed?.choices?.[0];
      if (!choice) return;

      const delta = choice.delta || choice.message || {};
      const reasoningPiece = delta.reasoning_content || delta.reasoning || '';
      const contentPiece = delta.content || '';

      if (reasoningPiece) {
        if (!inReasoningBlock) {
          inReasoningBlock = true;
          pushChunk('<think>\n');
        }
        pushChunk(reasoningPiece);
      }

      if (contentPiece) {
        if (inReasoningBlock) {
          inReasoningBlock = false;
          pushChunk('\n</think>\n');
        }
        pushChunk(contentPiece);
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (let i = 0; i < lines.length; i += 1) {
        processLine(lines[i]);
      }
    }

    if (buffer.trim()) {
      processLine(buffer);
    }
    if (inReasoningBlock) {
      inReasoningBlock = false;
      pushChunk('\n</think>\n');
    }

    return { text: fullText, aborted: false };
  } catch (err) {
    if (err && err.name === 'AbortError') {
      aborted = true;
      statusLabel = 'aborted';
      if (inReasoningBlock) {
        fullText += '\n</think>\n';
      }
      return { text: fullText, aborted: true };
    }
    statusLabel = statusLabel === 'ok' ? 'error' : statusLabel;
    throw err;
  } finally {
    const tokenEst = estimateTokens(messages) + estimateTokens(fullText);
    try {
      await db.addLog({
        type: logType,
        requestPayload: buildLogPayload(endpoint, body),
        responseText: fullText || (aborted ? '[已手动中止]' : '[无正文返回]'),
        tokenEstimate: tokenEst,
        status: statusLabel,
        createdAt: Date.now()
      });
    } catch (logErr) {
      console.warn('[ActZero api] 日志写入失败:', logErr);
    }
  }
}

/**
 * 非流式对话请求封装（供副 API 异步结算、记忆整理与 AI 世界草稿生成使用）
 * @param {Object} params
 * @param {Object} params.profile
 * @param {Array<{ role: string, content: string }>} params.messages
 * @param {number} [params.temperature]
 * @param {number} [params.maxTokens]
 * @param {AbortSignal} [params.signal]
 * @param {'main'|'aux'} [params.logType]
 * @returns {Promise<{ text: string }>}
 */
export async function chatCompletion({
  profile,
  messages,
  temperature = 0.25,
  maxTokens,
  signal,
  logType = 'aux'
}) {
  if (!profile || !profile.baseUrl || !profile.model) {
    throw new Error('未配置可用的 API 方案');
  }

  const endpoint = normalizeChatEndpoint(profile.baseUrl);
  const body = {
    model: String(profile.model).trim(),
    messages,
    temperature,
    stream: false
  };
  if (Number.isFinite(Number(maxTokens)) && Number(maxTokens) > 0) {
    body.max_tokens = Number(maxTokens);
  }

  let responseText = '';
  let statusLabel = 'ok';

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: buildHeaders(profile),
      body: JSON.stringify(body),
      signal
    });

    if (!response.ok) {
      const errMsg = await readErrorText(response);
      statusLabel = `error:${response.status}`;
      throw new Error(errMsg);
    }

    const json = await response.json();
    const message = json?.choices?.[0]?.message || {};
    responseText = typeof message.content === 'string' ? message.content : '';
    return { text: responseText };
  } catch (err) {
    statusLabel = statusLabel === 'ok' ? 'error' : statusLabel;
    throw err;
  } finally {
    const tokenEst = estimateTokens(messages) + estimateTokens(responseText);
    try {
      await db.addLog({
        type: logType,
        requestPayload: buildLogPayload(endpoint, body),
        responseText: responseText || '[无正文返回]',
        tokenEstimate: tokenEst,
        status: statusLabel,
        createdAt: Date.now()
      });
    } catch (logErr) {
      console.warn('[ActZero api] 日志写入失败:', logErr);
    }
  }
}

/**
 * 连通性测试
 * @param {{ baseUrl: string, apiKey?: string, model: string }} profile
 * @returns {Promise<{ ok: boolean, latencyMs: number, reply: string, error: string }>}
 */
export async function testApiConnection(profile) {
  const start = performance.now();
  try {
    const { text } = await chatCompletion({
      profile,
      messages: [
        { role: 'user', content: '请只回复 OK 两个字母。' }
      ],
      temperature: 0,
      maxTokens: 16,
      logType: 'aux'
    });
    const latencyMs = Math.round(performance.now() - start);
    return {
      ok: true,
      latencyMs,
      reply: text.trim().slice(0, 60) || 'OK',
      error: ''
    };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - start);
    return {
      ok: false,
      latencyMs,
      reply: '',
      error: err instanceof Error ? err.message : String(err)
    };
  }
}

/**
 * 拉取模型列表（兼容标准 OpenAI /models 接口）
 * @param {{ baseUrl: string, apiKey?: string }} profile
 * @returns {Promise<string[]>}
 */
export async function fetchAvailableModels(profile) {
  const endpoint = normalizeModelsEndpoint(profile.baseUrl);
  const response = await fetch(endpoint, {
    method: 'GET',
    headers: buildHeaders(profile)
  });

  if (!response.ok) {
    throw new Error(await readErrorText(response));
  }

  const json = await response.json();
  const list = Array.isArray(json?.data) ? json.data : (Array.isArray(json?.models) ? json.models : []);
  return list
    .map((item) => (typeof item === 'string' ? item : item?.id || item?.name || ''))
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));
}
