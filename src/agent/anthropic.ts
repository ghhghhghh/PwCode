/**
 * Anthropic LLM Provider 实现
 *
 * 关键修复:
 * 1. 流式 tool_use 参数收集 —— 通过 input_json_delta 拼接完整 JSON
 * 2. 消息格式转换 —— 将内部 Message[] 转为 Anthropic content block 格式
 */

import Anthropic from '@anthropic-ai/sdk';
import type {
  LLMProvider,
  LLMProviderConfig,
  Message,
  Tool,
  LLMEvent,
  Plan,
} from './llm-provider.js';

export class AnthropicProvider implements LLMProvider {
  private client: Anthropic;
  private config: LLMProviderConfig;

  constructor(config: LLMProviderConfig) {
    this.config = config;
    this.client = new Anthropic({
      apiKey: config.api_key,
      baseURL: config.base_url,
    });
  }

  getName(): string {
    return 'anthropic';
  }

  /**
   * 将内部 Message[] 转换为 Anthropic API 所需的格式
   *
   * Anthropic 的特殊之处:
   * - system prompt 走单独的 system 参数，不在 messages 里
   * - assistant 消息的 content 是 block 数组: [{type:'text'}, {type:'tool_use'}]
   * - tool_result 必须是 user 消息，content 是 [{type:'tool_result', tool_use_id}]
   */
  private convertMessages(messages: Message[]): {
    systemPrompt: string;
    anthropicMessages: Anthropic.MessageParam[];
  } {
    let systemPrompt = '';
    const anthropicMessages: Anthropic.MessageParam[] = [];

    // 暂存连续的 tool 结果，合并到同一条 user 消息中
    let pendingToolResults: Array<{ tool_use_id: string; content: string }> = [];

    const flushToolResults = () => {
      if (pendingToolResults.length > 0) {
        anthropicMessages.push({
          role: 'user',
          content: pendingToolResults.map(r => ({
            type: 'tool_result' as const,
            tool_use_id: r.tool_use_id,
            content: r.content,
          })),
        });
        pendingToolResults = [];
      }
    };

    for (const msg of messages) {
      switch (msg.role) {
        case 'system':
          systemPrompt = msg.content;
          break;

        case 'user':
          flushToolResults();
          anthropicMessages.push({
            role: 'user',
            content: msg.content,
          });
          break;

        case 'assistant': {
          flushToolResults();
          const blocks: Array<
            | { type: 'text'; text: string }
            | { type: 'tool_use'; id: string; name: string; input: Record<string, any> }
          > = [];

          if (msg.content) {
            blocks.push({ type: 'text', text: msg.content });
          }

          if (msg.tool_calls) {
            for (const tc of msg.tool_calls) {
              blocks.push({
                type: 'tool_use',
                id: tc.id,
                name: tc.name,
                input: tc.input,
              });
            }
          }

          if (blocks.length > 0) {
            anthropicMessages.push({
              role: 'assistant',
              content: blocks,
            });
          }
          break;
        }

        case 'tool':
          if (msg.tool_call_id) {
            pendingToolResults.push({
              tool_use_id: msg.tool_call_id,
              content: msg.content,
            });
          }
          break;
      }
    }

    flushToolResults();

    return { systemPrompt, anthropicMessages };
  }

  async *createMessage(params: {
    model: string;
    messages: Message[];
    tools?: Tool[];
    stream: true;
  }): AsyncGenerator<LLMEvent> {
    try {
      const { systemPrompt, anthropicMessages } = this.convertMessages(params.messages);

      const anthropicTools = params.tools?.map(t => ({
        name: t.name,
        description: t.description,
        input_schema: t.input_schema as Anthropic.Tool.InputSchema,
      }));

      const streamParams: Anthropic.MessageStreamParams = {
        model: params.model,
        max_tokens: this.config.max_tokens || 4096,
        messages: anthropicMessages,
      };

      if (systemPrompt) {
        streamParams.system = systemPrompt;
      }

      if (anthropicTools && anthropicTools.length > 0) {
        streamParams.tools = anthropicTools;
      }

      const stream = this.client.messages.stream(streamParams);

      // 状态追踪：用于正确收集流式 tool_use 参数
      let currentToolBlock: { id: string; name: string; jsonBuffer: string } | null = null;

      for await (const event of stream) {
        switch (event.type) {
          case 'content_block_start': {
            const block = event.content_block;
            if (block.type === 'tool_use') {
              // 记录 tool_use 块信息，初始化 JSON 缓冲
              currentToolBlock = {
                id: block.id,
                name: block.name,
                jsonBuffer: '',
              };
            }
            break;
          }

          case 'content_block_delta': {
            const delta = event.delta;
            if (delta.type === 'text_delta') {
              yield {
                type: 'text',
                content: delta.text,
              };
            } else if (delta.type === 'input_json_delta' && currentToolBlock) {
              // 关键修复：拼接 tool_use 的 JSON 参数片段
              currentToolBlock.jsonBuffer += delta.partial_json;
            }
            break;
          }

          case 'content_block_stop': {
            // tool_use 块结束，解析完整参数并 yield
            if (currentToolBlock) {
              let input: Record<string, any> = {};
              try {
                input = JSON.parse(currentToolBlock.jsonBuffer || '{}');
              } catch {
                console.warn(`[Anthropic] tool_use JSON 解析失败: ${currentToolBlock.jsonBuffer}`);
              }

              yield {
                type: 'tool_use',
                tool: {
                  id: currentToolBlock.id,
                  name: currentToolBlock.name,
                  input,
                },
              };
              currentToolBlock = null;
            }
            break;
          }
        }
      }
    } catch (error: any) {
      yield {
        type: 'error',
        error: error.message,
      };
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

    const response = await this.client.messages.create({
      model: this.config.model,
      max_tokens: this.config.max_tokens || 4096,
      system: systemPrompt,
      messages: [{ role: 'user', content: prompt }],
    });

    const content = response.content[0];
    if (content.type === 'text') {
      try {
        const parsed = JSON.parse(content.text);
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
