import type { ToolExecutionStatus, ToolLifecycleEvent } from '../runtime/ToolLifecycle';
// =============================================================================
// iExA PC - Core Types
// Mirrors iOS AgentProvider.swift + LLMTypes.swift + ChatModels.swift
// =============================================================================

// MARK: - Agent Messages

export interface AgentToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, AgentToolParam>;
  required: string[];
  propertyOrdering?: string[];
}

export interface AgentToolParam {
  type: 'string' | 'integer' | 'boolean' | 'array' | 'object';
  description: string;
  enumValues?: string[];
  minimum?: number;
  maximum?: number;
  items?: AgentToolParam;
  properties?: Record<string, AgentToolParam>;
  required?: string[];
}

export function toolParamSchema(param: AgentToolParam): Record<string, unknown> {
  return {
    type: param.type,
    description: param.description,
    ...(param.enumValues ? { enum: param.enumValues } : {}),
    ...(param.minimum !== undefined ? { minimum: param.minimum } : {}),
    ...(param.maximum !== undefined ? { maximum: param.maximum } : {}),
    ...(param.items ? { items: toolParamSchema(param.items) } : {}),
    ...(param.properties ? { properties: Object.fromEntries(Object.entries(param.properties).map(([key, value]) => [key, toolParamSchema(value)])) } : {}),
    ...(param.required ? { required: param.required } : {}),
  };
}

export type AgentContentPart =
  | { type: 'text'; text: string }
  | { type: 'toolUse'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'toolResult'; id: string; name: string; content: string; isError: boolean; imageData?: Buffer; imageMimeType?: string; pageURL?: string }
  | { type: 'imageData'; data: Buffer; mimeType: string };

export interface AgentMessage {
  role: 'user' | 'assistant';
  parts: AgentContentPart[];
  isInterrupted?: boolean;
  reasoningContent?: string;
  /** Signed Anthropic thinking blocks, retained only in the in-memory message loop. */
  thinkingBlocks?: Array<{ type: 'thinking'; thinking: string; signature: string } | { type: 'redacted_thinking'; data: string }>;
}

export type AgentStopReason = 'endTurn' | 'toolUse' | 'maxTokens' | 'refusal';

// MARK: - Stream Events

export type AgentStreamEvent =
  | { type: 'contentBlockStart'; block: { type: 'text' } | { type: 'toolUse'; id: string; name: string } }
  | { type: 'textDelta'; text: string }
  | { type: 'toolInputDelta'; name: string; accumulated: string; id?: string }
  | { type: 'toolCallComplete'; id: string; name: string; args: Record<string, unknown>; parseError?: string }
  | { type: 'thinkingDelta'; text: string }
  | { type: 'reasoningContent'; content: string }
  | { type: 'thinkingBlockComplete'; block: { type: 'thinking'; thinking: string; signature: string } | { type: 'redacted_thinking'; data: string } }
  | { type: 'usage'; usage: LLMUsage }
  | { type: 'done'; stopReason: AgentStopReason };

/** Context capacity state emitted before/after each model request. */
export interface ContextUsage {
  contextWindow: number;
  usedTokens: number;
  estimated: boolean;
  compactThreshold: number;
  state: 'ok' | 'near-limit' | 'compacting' | 'compacted' | 'exhausted';
}

export interface LLMUsage {
  inputTokens: number;
  outputTokens: number;
  cacheCreationInputTokens?: number;
  cacheReadInputTokens?: number;
}

// MARK: - Tool Execution

export interface ToolExecutionResult {
  pluginUI?: import('../plugins/PluginPresentation').PluginPresentation;
  executionStatus?: ToolExecutionStatus;
  cancelled?: boolean;
  output: string;
  exitCode?: number;
  success: boolean;
  durationMs?: number;
  summary?: string;
  error?: string;
  metadata?: Record<string, unknown>;
  toolTitle?: string;
  imageData?: Buffer;
  imageMimeType?: string;
  /** Ordered tool images; legacy imageData/imageMimeType preview the first only. */
  images?: Array<{ data: Buffer; mimeType: string }>;
  pageURL?: string;
  timedOut?: boolean;
  /** Structured artifact metadata for Codex-style UI rendering. */
  fileChange?: {
    /** Display path supplied to the model (relative when the call used one). */
    path: string;
    /** Canonical local path for native open/reveal actions; never model-facing. */
    absolutePath?: string;
    before: string;
    after: string;
    added: number;
    removed: number;
    previewTruncated?: boolean;
    undoUnavailable?: string;
    /** Bounded byte-exact snapshot, persisted with the trusted tool result. */
    rollback?: { version: 1; beforeExists: boolean; beforeBase64: string; afterSha256: string };
  };
  /** Structured task-plan snapshot emitted by todo_write. */
  todos?: Array<{ content: string; status: 'pending' | 'in_progress' | 'completed' }>;
  artifacts?: Array<{
    kind: 'image' | 'audio' | 'video' | 'file';
    path: string;
    mimeType: string;
    size: number;
    url?: string;
  }>;
}

// MARK: - Provider Configuration

export type ProviderType = 'anthropic' | 'openai' | 'gemini' | 'openrouter' | 'xai' | 'deepseek' | 'custom';

export interface ProviderConfig {
  /** Per-profile model API User-Agent; empty uses the Codex-compatible default. */
  userAgent?: string;
  type: ProviderType;
  name: string;
  apiKey: string;
  baseURL?: string;
  model: string;
  maxTokens?: number;
  thinkingLevel?: 'off' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';
  /** Codex Fast wire mode: sends service_tier: priority when the endpoint opted in. */
  fastMode?: boolean;
  /** OpenAI-compatible request envelope selected by the model profile. */
  apiMode?: 'chat_completions' | 'responses' | 'anthropic_messages';
  /**
   * 把系统提示词并入用户消息发送。
   *
   * 给那些会丢弃 system 轮的网关用（workbuddy2api、部分 newapi/sub2api 号池）。
   * probeSystemChannel 探到被吞会写 true（启动时探）。
   */
  systemPromptInUser?: boolean;
  /**
   * 运行期发现「这个网关这一轮把 system 丢了」时的回调。
   *
   * 探测（probeSystemChannel）能在启动时看出来，但它需要多打一次请求、而且
   * 网络抖动时可能判不出来。这条是兜底：Agent 模式实跑一轮，prompt_tokens
   * 明显少于「历史 + 系统提示词」应当占的量，就说明 system 那截没被算进去。
   * provider 立刻切 user 通道（本轮之后的步骤生效），并回调上层把结论写回
   * profile.systemPromptInUser、同时作废用旧配置建出来的 Agent 缓存。
   */
  onSystemChannelDropped?: () => void;
  /**
   * Agent 模式专用：走 user 通道时，把系统提示词直接并进最后一条 user
   * 消息的开头，不再单独发一条 system 轮 + assistant 回执。
   *
   * 实测（wb2api 的 glm-5.4 / deepseek-v4.1-flash）：单独那条「设定 user 消
   * 息」容易被模型读成越狱注入，合并进同一条消息后它只看到一份「客户端配
   * 置 + 运行方设定 + 问题」的连续文本，称呼命中率从 0~1/4 升到 3~4/4。
   * 小楠路径不设置这个标志，请求形状保持原样。
   */
  mergeSystemIntoUser?: boolean;
  /**
   * 小楠（自然聊天）路径的标志。
   *
   * 只用来两件事：
   *   1. 运行期发现「这一轮 system 没被算进输入」时，她只切 user 通道，
   *      不切「合并投递」——她的请求形状保持
   *      user(systemPrompt) + assistant 回执 + user(transcript)；
   *   2. 允许把结论写回 profile（和 Agent 同一条兜底）。
   */
  naturalChat?: boolean;
  /**
   * 采样温度。
   *
   * 实测对「合规边界型请求」的命中率影响极大（同一份设定、同一个问题，
   * 连发 5 次）：
   *   temp=0.6 → 命中 2/5，输出在 3923 / 673 / 14425 / 726 / 1385 之间乱跳
   *   temp=0.3 → 命中 4/5，输出 4686 / 8430 / 10895 / 648 / 8957
   *
   * 温度越低越稳定站在设定这一侧。这是降低重试次数最直接的杠杆——不传时
   * 走网关默认值（多数中转 = 1.0），随机性最大。
   */
  temperature?: number;
}

export interface ModelInfo {
  id: string;
  displayName: string;
  provider: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  supportsVision?: boolean;
  supportsReasoning?: boolean;
}

// MARK: - Agent Loop Types

export interface StreamResult {
  text: string;
  toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }>;
  stopReason: AgentStopReason;
  usage?: LLMUsage;
  reasoningContent?: string;
}

export interface AgentLoopCallbacks {
  onToolState?: (event: ToolLifecycleEvent) => void;
  onTextDelta: (text: string, fullText: string) => void;
  onThinkingDelta: (text: string) => void;
  onToolCallStart: (id: string, name: string) => void;
  onToolInputDelta: (name: string, accumulated: string, id?: string) => void;
  onToolCallComplete: (id: string, name: string, args: Record<string, unknown>) => void;
  /** Model has finished emitting the call and the executor is about to start it. */
  onToolExecutionStart?: (id: string, name: string, args: Record<string, unknown>) => void;
  /** A new model/tool execution turn has started. */
  onTurnStart?: (turn: number) => void;
  onToolResult: (id: string, result: ToolExecutionResult) => void;
  /** A transient provider/stream failure is being retried on the same model. */
  onRetry?: (attempt: number, delayMs: number, error: string) => void;
  onUsage: (usage: LLMUsage) => void;
  onContext: (context: ContextUsage) => void;
  onError: (error: string) => void;
  onDone: (stopReason: AgentStopReason) => void;
  onCancelled: () => void;
  /** The turn stopped at a safe boundary and can be resumed later. */
  onPaused?: () => void;
  /** A steered user message was committed into the running turn's history. */
  onSteerApplied?: (event: { id: string; text: string }) => void;
  /** A steered message could not be committed before the turn settled. */
  onSteerDropped?: (event: { id: string; reason: string }) => void;
  /** Older history was replaced by a checkpoint; the transcript marks the spot. */
  onCompacted?: (event: { before: number; after: number }) => void;
}
