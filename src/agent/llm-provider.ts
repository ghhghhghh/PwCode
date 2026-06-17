/**
 * LLM Provider 抽象接口
 * 定义 LLM 调用的标准接口
 */

/**
 * 工具调用记录（一次 LLM 响应中可能包含多个工具调用）
 */
export interface ToolCallInfo {
  id: string;         // provider 原生 ID（Anthropic: toolu_xxx, OpenAI: call_xxx）
  name: string;       // 工具名称
  input: Record<string, any>;  // 工具参数
}

/**
 * 内部对话消息（provider 无关的中间表示）
 * 各 Provider 负责转换为 API 原生格式
 */
export interface Message {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;

  // --- 工具调用相关（assistant 消息时使用）---
  // 此消息包含的工具调用列表（OpenAI 风格的 tool_calls）
  tool_calls?: ToolCallInfo[];

  // --- 工具结果相关（tool 消息时使用）---
  // 对应的 tool_call ID（OpenAI 用 tool_call_id，Anthropic 用 tool_use_id）
  tool_call_id?: string;

  // --- 兼容字段 ---
  name?: string;
}

export interface Tool {
  name: string;
  description: string;
  input_schema: {
    type: 'object';
    properties?: Record<string, any>;
    required?: string[];
    [key: string]: any;
  };
}

/**
 * LLM 流式事件
 */
export interface LLMEvent {
  type: 'text' | 'tool_use' | 'error';
  content?: string;
  tool?: {
    id?: string;      // provider 原生 ID（Anthropic: toolu_xxx, OpenAI: call_xxx）
    name: string;
    input: Record<string, any>;
  };
  error?: string;
}

export interface Plan {
  items: TodoItem[];
}

export interface TodoItem {
  id: string;
  description: string;
  status: 'pending' | 'in_progress' | 'completed';
}

export interface LLMProviderConfig {
  api_key?: string;
  base_url: string;
  max_tokens?: number;
  temperature?: number;
  model: string;
}

/**
 * LLM Provider 接口
 */
export interface LLMProvider {
  /**
   * 创建消息（流式）
   * 各 Provider 负责将 Message[] 转换为 API 原生格式
   */
  createMessage(params: {
    model: string;
    messages: Message[];
    tools?: Tool[];
    stream: true;
  }): AsyncGenerator<LLMEvent>;

  /**
   * 生成计划
   */
  generatePlan(prompt: string): Promise<Plan>;

  /**
   * 获取提供商名称
   */
  getName(): string;
}

/**
 * 从配置创建 LLM Provider
 * 对于未知的提供商，默认使用 OpenAI 兼容接口
 */
export async function createLLMProvider(providerName: string, config: LLMProviderConfig): Promise<LLMProvider> {
  switch (providerName) {
    case 'anthropic': {
      const { AnthropicProvider } = await import('./anthropic.js');
      return new AnthropicProvider(config);
    }
    case 'openai':
    default: {
      // 默认使用 OpenAI 兼容接口（大多数提供商都兼容）
      const { OpenAIProvider } = await import('./openai.js');
      return new OpenAIProvider(config);
    }
  }
}
