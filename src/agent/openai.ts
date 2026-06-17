/**
 * OpenAI LLM Provider 实现
 * 参考 browser-cli 实现
 */

import OpenAI from 'openai';
import type {
  LLMProvider,
  LLMProviderConfig,
  Message,
  Tool,
  LLMEvent,
  Plan,
} from './llm-provider.js';

export class OpenAIProvider implements LLMProvider {
  private client: OpenAI;
  private config: LLMProviderConfig;

  constructor(config: LLMProviderConfig) {
    this.config = config;
    this.client = new OpenAI({
      apiKey: config.api_key || 'no-key',
      ...(config.base_url && { baseURL: config.base_url }),
    });
  }

  getName(): string {
    return 'openai';
  }

  async *createMessage(params: {
    model: string;
    messages: Message[];
    tools?: Tool[];
    stream: true;
  }): AsyncGenerator<LLMEvent> {
    // 转换消息为 OpenAI 格式
    const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [];

    for (const msg of params.messages) {
      if (msg.role === 'system') {
        messages.push({ role: 'system', content: msg.content });
      } else if (msg.role === 'user') {
        messages.push({ role: 'user', content: msg.content });
      } else if (msg.role === 'assistant') {
        // 处理包含工具调用的 assistant 消息
        if (msg.tool_calls && msg.tool_calls.length > 0) {
          messages.push({
            role: 'assistant',
            content: msg.content || null,
            tool_calls: msg.tool_calls.map(tc => ({
              id: tc.id,
              type: 'function' as const,
              function: {
                name: tc.name,
                arguments: JSON.stringify(tc.input),
              },
            })),
          });
        } else {
          messages.push({ role: 'assistant', content: msg.content });
        }
      } else if (msg.role === 'tool') {
        messages.push({
          role: 'tool',
          tool_call_id: msg.tool_call_id || '',
          content: msg.content,
        });
      }
    }

    // 转换工具为 OpenAI 格式
    const tools = params.tools?.map((t) => ({
      type: 'function' as const,
      function: {
        name: t.name,
        description: t.description ?? '',
        parameters: t.input_schema,
      },
    }));

    try {
      const stream = await this.client.chat.completions.create({
        model: params.model,
        max_tokens: this.config.max_tokens ?? 4096,
        temperature: this.config.temperature ?? 0,
        messages,
        tools: tools && tools.length > 0 ? tools : undefined,
        stream: true,
      });

      // 缓冲工具调用参数
      const toolCallBuffers = new Map<number, { id: string; name: string; argsJson: string }>();

      for await (const chunk of stream) {
        const delta = chunk.choices[0]?.delta;
        if (!delta) continue;

        // 文本内容
        if (delta.content) {
          yield { type: 'text', content: delta.content };
        }

        // 工具调用（流式缓冲）
        if (delta.tool_calls) {
          for (const tc of delta.tool_calls) {
            if (tc.index === undefined) continue;

            // 新工具调用开始
            if (tc.id && tc.function?.name) {
              toolCallBuffers.set(tc.index, {
                id: tc.id,
                name: tc.function.name,
                argsJson: '',
              });
            }

            // 累积参数
            if (tc.function?.arguments) {
              const buffer = toolCallBuffers.get(tc.index);
              if (buffer) {
                buffer.argsJson += tc.function.arguments;
              }
            }
          }
        }

        // 检查是否完成
        if (chunk.choices[0]?.finish_reason === 'tool_calls') {
          // 发出所有缓冲的工具调用
          for (const [, buffer] of toolCallBuffers) {
            let args = {};
            try {
              args = JSON.parse(buffer.argsJson || '{}');
            } catch {
              args = {};
            }
            yield {
              type: 'tool_use',
              tool: { id: buffer.id, name: buffer.name, input: args },
            };
          }
          toolCallBuffers.clear();
        }
      }

      // 最终清理 - 发出剩余的工具调用
      for (const [, buffer] of toolCallBuffers) {
        let args = {};
        try {
          args = JSON.parse(buffer.argsJson || '{}');
        } catch {
          args = {};
        }
        yield {
          type: 'tool_use',
          tool: { id: buffer.id, name: buffer.name, input: args },
        };
      }
    } catch (err: any) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = err?.status || err?.statusCode || err?.response?.status;
      const responseBody = err?.response?.data || err?.error || err?.body;

      if (status === 401 || status === 403 || msg.includes('API key') || msg.includes('authentication')) {
        const detail = responseBody ? JSON.stringify(responseBody) : msg;
        throw new Error(
          `API 认证失败 (${status || '401'})\n` +
          `  地址: ${this.client.baseURL}\n` +
          `  详情: ${detail}`
        );
      }
      if (status === 429 || msg.includes('rate')) {
        throw new Error(`API 限流: ${msg}`);
      }
      yield { type: 'error', error: msg };
    }
  }

  async generatePlan(prompt: string): Promise<Plan> {
    const systemPrompt = `你是一个浏览器自动化专家。用户的任务可能较复杂，请先给出一个分步计划，以 JSON 格式输出：
{
  "plan": [
    { "id": "1", "description": "步骤描述", "status": "pending" },
    ...
  ]
}
只输出 JSON，不要其他内容。`;

    const response = await this.client.chat.completions.create({
      model: this.config.model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: prompt },
      ],
      max_tokens: this.config.max_tokens || 4096,
      temperature: 0,
    });

    const content = response.choices[0]?.message?.content;
    if (content) {
      try {
        const parsed = JSON.parse(content);
        return { items: parsed.plan || [] };
      } catch {
        return {
          items: [{ id: '1', description: prompt, status: 'pending' }],
        };
      }
    }

    return { items: [] };
  }
}
