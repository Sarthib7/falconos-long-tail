/**
 * OpenAI-compatible chat client for ask planner + answer writer.
 * Env: FALCON_LLM_BASE_URL, FALCON_LLM_API_KEY, FALCON_LLM_MODEL
 */
import { CoinGeckoError, redactSecrets } from './errors.ts';

export interface LlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: OpenAiToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface OpenAiFunctionTool {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface OpenAiToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface ChatCompletionMessage {
  role: 'assistant';
  content: string | null;
  tool_calls?: OpenAiToolCall[];
}

export function loadLlmConfig(env: NodeJS.ProcessEnv = process.env): LlmConfig | null {
  const baseUrl = (env.FALCON_LLM_BASE_URL || '').trim().replace(/\/$/, '');
  const apiKey = (env.FALCON_LLM_API_KEY || '').trim();
  const model = (env.FALCON_LLM_MODEL || '').trim();
  if (!baseUrl || !apiKey || !model) return null;
  return {
    baseUrl,
    apiKey,
    model,
    // Writer/planner share this timeout; trending notes can exceed 30s on slow models.
    timeoutMs: Number(env.FALCON_LLM_TIMEOUT_MS || 90_000) || 90_000,
  };
}

export function llmConfigSummary(config: LlmConfig | null): Record<string, unknown> {
  if (!config) return { configured: false };
  return {
    configured: true,
    baseUrl: config.baseUrl,
    model: config.model,
    hasApiKey: true,
  };
}

async function postChatCompletions(
  config: LlmConfig,
  body: Record<string, unknown>,
  fetchImpl: typeof fetch,
): Promise<unknown> {
  const url = `${config.baseUrl}/chat/completions`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new CoinGeckoError('HTTP_ERROR', `LLM HTTP ${response.status}`, { status: response.status });
    }
    return await response.json();
  } catch (error) {
    if (error instanceof CoinGeckoError) throw error;
    const aborted = error instanceof Error && error.name === 'AbortError';
    if (aborted) {
      throw new CoinGeckoError('TIMEOUT', `LLM request timed out after ${config.timeoutMs}ms`);
    }
    throw new CoinGeckoError('NETWORK_ERROR', redactSecrets(`LLM error: ${String(error)}`), {
      cause: error,
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function chatJson<T>(
  config: LlmConfig,
  messages: ChatMessage[],
  options: { schemaName?: string; fetchImpl?: typeof fetch } = {},
): Promise<T> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const payload = (await postChatCompletions(
    config,
    {
      model: config.model,
      temperature: 0,
      response_format: { type: 'json_object' },
      messages,
    },
    fetchImpl,
  )) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = payload.choices?.[0]?.message?.content;
  if (!content) {
    throw new CoinGeckoError('INVALID_RESPONSE', 'LLM returned empty content');
  }
  return JSON.parse(content) as T;
}

/**
 * OpenAI-compatible chat with function tools (parallel tool_calls supported).
 * Used by the ask planner so the model receives exact allowlisted falcon_cg_* schemas.
 */
export async function chatWithTools(
  config: LlmConfig,
  messages: ChatMessage[],
  tools: OpenAiFunctionTool[],
  options: {
    toolChoice?: 'auto' | 'required' | { type: 'function'; function: { name: string } };
    fetchImpl?: typeof fetch;
  } = {},
): Promise<ChatCompletionMessage> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const payload = (await postChatCompletions(
    config,
    {
      model: config.model,
      temperature: 0,
      tools,
      tool_choice: options.toolChoice ?? 'required',
      messages,
    },
    fetchImpl,
  )) as {
    choices?: Array<{ message?: ChatCompletionMessage }>;
  };
  const message = payload.choices?.[0]?.message;
  if (!message) {
    throw new CoinGeckoError('INVALID_RESPONSE', 'LLM returned empty message');
  }
  return {
    role: 'assistant',
    content: message.content ?? null,
    tool_calls: Array.isArray(message.tool_calls) ? message.tool_calls : undefined,
  };
}

export async function chatText(
  config: LlmConfig,
  messages: ChatMessage[],
  options: { fetchImpl?: typeof fetch } = {},
): Promise<string> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const payload = (await postChatCompletions(
    config,
    {
      model: config.model,
      temperature: 0.2,
      messages,
    },
    fetchImpl,
  )) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = payload.choices?.[0]?.message?.content?.trim();
  if (!content) {
    throw new CoinGeckoError('INVALID_RESPONSE', 'LLM returned empty content');
  }
  return content;
}
