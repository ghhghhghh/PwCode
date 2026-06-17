/**
 * Agent ReAct 主循环
 *
 * 核心设计:
 * - AI 是调度员，MCP 工具是执行者
 * - 使用 MCPManager 动态获取工具列表，不硬编码
 * - 消息格式正确适配 Anthropic / OpenAI（由各 Provider 内部转换）
 * - 支持 TODO 拆解（长任务自动拆解为子步骤）
 * - 集成记忆系统（任务型输入注入历史经验，闲聊不触发）
 * - 任务完成后自动写入情景记忆 + 技能提炼
 * - 上下文压缩防止 token 膨胀
 * - 同一轮多工具调用并行执行
 */

import type {
  LLMProvider,
  Message,
  Tool,
  LLMEvent,
  TodoItem,
  ToolCallInfo,
} from './llm-provider.js';
import type { MCPManager } from '../mcp/manager.js';
import type { MemoryManager, TaskExecutionRecord } from '../memory/manager.js';
import { buildSystemPrompt, isTaskInput, buildMemoryContext } from './prompt-builder.js';

export interface AgentConfig {
  maxIterations: number;
  autoPlan: boolean;
  model: string;
  providerName: string;
  /** 上下文最大 token 预算（粗略估算，1 token ≈ 2 中文字 / 4 英文字符） */
  maxContextTokens?: number;
}

export interface AgentCallbacks {
  onText?: (text: string) => void;
  onToolCall?: (name: string, input: Record<string, any>) => void;
  onToolResult?: (name: string, result: string, isError: boolean) => void;
  onPlanUpdate?: (items: TodoItem[]) => void;
  onError?: (error: string) => void;
  onComplete?: (summary: AgentCompletionSummary) => void;
  /** 工具调用开始前的通知 */
  onToolStart?: (name: string) => void;
}

export interface AgentCompletionSummary {
  totalDuration: number;   // 毫秒
  totalIterations: number;
  totalToolCalls: number;
  success: boolean;
  aborted: boolean;
}

export interface TaskStepDetail {
  name: string;
  args: string;    // 关键参数摘要
  result: string;  // 结果摘要（60字）
  ok: boolean;
}

/** 工具结果截断阈值 */
const TOOL_RESULT_MAX_CHARS = 8000;
const TOOL_RESULT_KEEP_HEAD = 3000;
const TOOL_RESULT_KEEP_TAIL = 3000;

/** UI 显示截断阈值 */
const UI_DISPLAY_MAX_CHARS = 120;

/** 默认上下文 token 预算 */
const DEFAULT_MAX_CONTEXT_TOKENS = 40000;

/** 最少保留的近期消息轮数 */
const MIN_RECENT_TURNS = 6;

export class AgentLoop {
  private provider: LLMProvider;
  private mcpManager: MCPManager;
  private memory: MemoryManager;
  private config: AgentConfig;
  private messages: Message[] = [];
  private plan: TodoItem[] = [];
  private isRunning: boolean = false;
  private abortController: AbortController | null = null;

  // ─── 任务追踪（用于记忆写入） ────────────────────────
  private taskToolSequence: string[] = [];
  private taskToolDetails: TaskStepDetail[] = [];
  private taskFailedSteps: TaskStepDetail[] = [];
  private taskToolCount: number = 0;
  private taskHasError: boolean = false;
  private taskErrorSummary: string = '';
  private taskDomain: string = '';

  constructor(
    provider: LLMProvider,
    mcpManager: MCPManager,
    memory: MemoryManager,
    config: AgentConfig,
  ) {
    this.provider = provider;
    this.mcpManager = mcpManager;
    this.memory = memory;
    this.config = {
      ...config,
      maxContextTokens: config.maxContextTokens ?? DEFAULT_MAX_CONTEXT_TOKENS,
    };
  }

  /**
   * 执行用户输入（主入口）
   */
  async execute(input: string, callbacks: AgentCallbacks): Promise<void> {
    this.isRunning = true;
    this.abortController = new AbortController();
    const startTime = Date.now();
    this.taskToolSequence = [];
    this.taskToolDetails = [];
    this.taskFailedSteps = [];
    this.taskToolCount = 0;
    this.taskHasError = false;
    this.taskErrorSummary = '';
    this.taskDomain = '';

    let success = true;
    let aborted = false;

    try {
      // 1. 构建 system prompt（含冻结记忆 + 工具列表）
      const tools = this.getTools();
      const systemPrompt = buildSystemPrompt(tools, this.memory);

      // 2. 首轮消息：system + 可选记忆注入 + 用户输入
      this.messages = [{ role: 'system', content: systemPrompt }];

      // 对任务型输入注入历史经验
      const isTask = isTaskInput(input);
      if (isTask) {
        const memoryInjection = this.buildMemoryInjection(input);
        if (memoryInjection) {
          this.messages.push({ role: 'user', content: memoryInjection });
          this.messages.push({
            role: 'assistant',
            content: '好的，我已了解历史经验，会参考执行。',
          });
        }

        // 尝试从输入中提取域名
        this.taskDomain = this.extractDomain(input);
      }

      this.messages.push({ role: 'user', content: input });

      // 3. 判断是否需要先做计划
      if (this.config.autoPlan && this.shouldPlan(input)) {
        await this.executeWithPlan(input, callbacks);
      } else {
        await this.executeReActLoop(callbacks);
      }
    } catch (error: any) {
      callbacks.onError?.(error.message);
      success = false;
      this.taskHasError = true;
      this.taskErrorSummary = error.message?.slice(0, 100) || '未知错误';
    } finally {
      if (!this.isRunning) {
        aborted = true;
        success = false;
      }

      this.isRunning = false;
      this.abortController = null;

      const summary: AgentCompletionSummary = {
        totalDuration: Date.now() - startTime,
        totalIterations: this.taskToolCount,
        totalToolCalls: this.taskToolCount,
        success,
        aborted,
      };

      callbacks.onComplete?.(summary);

      // 4. 任务完成后自动写入记忆（仅对有工具调用的任务）
      if (this.taskToolCount > 0 && !aborted) {
        this.recordTaskMemory(input, summary);
      }
    }
  }

  /**
   * 记录任务执行到记忆系统
   */
  private recordTaskMemory(userInput: string, summary: AgentCompletionSummary): void {
    try {
      const record: TaskExecutionRecord = {
        userInput,
        success: summary.success,
        aborted: summary.aborted,
        duration: summary.totalDuration,
        toolCallCount: summary.totalToolCalls,
        toolSequence: this.taskToolSequence,
        toolDetails: this.taskToolDetails,
        failedSteps: this.taskFailedSteps.length > 0 ? this.taskFailedSteps : undefined,
        errorSummary: this.taskHasError ? this.taskErrorSummary : undefined,
        domain: this.taskDomain || undefined,
      };
      this.memory.recordTaskExecution(record);
    } catch (error) {
      // 记忆写入失败不影响主流程
      console.error('[AgentLoop] 记忆写入失败:', error);
    }
  }

  /**
   * 带计划的执行
   */
  private async executeWithPlan(input: string, callbacks: AgentCallbacks): Promise<void> {
    const plan = await this.provider.generatePlan(input);
    this.plan = plan.items;
    callbacks.onPlanUpdate?.(this.plan);

    for (const item of this.plan) {
      if (!this.isRunning) break;

      item.status = 'in_progress';
      callbacks.onPlanUpdate?.([...this.plan]);

      // 将子步骤作为指令追加到对话
      this.messages.push({
        role: 'user',
        content: `现在执行计划步骤: ${item.description}`,
      });
      await this.executeReActLoop(callbacks);

      item.status = 'completed';
      callbacks.onPlanUpdate?.([...this.plan]);
    }
  }

  /**
   * 核心 ReAct 循环（串行执行，照搬 browser-cli）
   * 每收到一个 tool_use 立即执行，结果写入对话后重新调用 LLM
   * 浏览器操作天然串行：必须先导航再操作，不能并行
   */
  private async executeReActLoop(callbacks: AgentCallbacks): Promise<void> {
    let iterations = 0;
    const signal = this.abortController?.signal;

    while (iterations < this.config.maxIterations && this.isRunning) {
      if (signal?.aborted) break;
      iterations++;

      // 上下文压缩（在调 LLM 前执行）
      this.compressContextIfNeeded();

      let stream: AsyncGenerator<LLMEvent> | null = null;

      try {
        // 调用 LLM
        stream = this.provider.createMessage({
          model: this.config.model,
          messages: this.messages,
          tools: this.getTools(),
          stream: true,
        });

        // 收集本轮 LLM 输出
        let assistantText = '';
        let receivedToolCall: ToolCallInfo | null = null;

        for await (const event of stream) {
          if (!this.isRunning || signal?.aborted) break;

          switch (event.type) {
            case 'text':
              assistantText += event.content || '';
              callbacks.onText?.(event.content || '');
              break;

            case 'tool_use':
              if (event.tool) {
                receivedToolCall = {
                  id: event.tool.id || `tc_${Date.now()}_0`,
                  name: event.tool.name,
                  input: event.tool.input,
                };
                callbacks.onToolCall?.(receivedToolCall.name, receivedToolCall.input);
              }
              // 收到工具调用就停止流，立即执行
              break;

            case 'error':
              callbacks.onError?.(event.error || '未知错误');
              this.taskHasError = true;
              this.taskErrorSummary = event.error || 'LLM 返回错误';
              break;
          }

          // 关键：收到 tool_use 就跳出流循环
          if (receivedToolCall) break;
        }

        // 构建 assistant 消息
        const assistantMsg: Message = {
          role: 'assistant',
          content: assistantText,
        };
        if (receivedToolCall) {
          assistantMsg.tool_calls = [receivedToolCall];
        }
        this.messages.push(assistantMsg);

        // 没有工具调用 => 对话轮次结束
        if (!receivedToolCall) {
          break;
        }

        // 中断检查
        if (!this.isRunning || signal?.aborted) break;

        // ── 立即执行单个工具调用 ──
        const tc = receivedToolCall;
        callbacks.onToolStart?.(tc.name);
        this.taskToolCount++;
        this.taskToolSequence.push(tc.name);
        this.taskToolDetails.push({
          name: tc.name,
          args: summarizeArgs(tc.input),
          result: '', // 执行后填充
          ok: true,   // 执行后更新
        });
        this.updateWorkingMemory(tc.name, tc.input);

        const { resultText, isError } = await this.executeToolCall(tc.name, tc.input);

        // 回填详细步骤的结果
        const lastDetail = this.taskToolDetails[this.taskToolDetails.length - 1];
        lastDetail.result = resultText.slice(0, 60);
        lastDetail.ok = !isError;

        // 记录失败步骤，用于经验教训
        if (isError) {
          this.taskFailedSteps.push({
            name: tc.name,
            args: summarizeArgs(tc.input),
            result: resultText.slice(0, 80),
            ok: false,
          });
        }

        if (isError) {
          this.taskHasError = true;
          this.taskErrorSummary = `${tc.name}: ${resultText.slice(0, 80)}`;
        }

        callbacks.onToolResult?.(tc.name, truncateForUI(resultText), isError);

        // 将结果写入对话历史，下一轮 LLM 调用会看到
        this.messages.push({
          role: 'tool',
          content: truncateForLLM(resultText),
          tool_call_id: tc.id,
        });

      } catch (error: any) {
        callbacks.onError?.(error.message);
        this.taskHasError = true;
        this.taskErrorSummary = error.message?.slice(0, 100) || '未知错误';
        break;
      } finally {
        // 清理流连接，释放 HTTP 资源
        if (stream && typeof stream.return === 'function') {
          try { await stream.return(undefined); } catch { /* ignore */ }
        }
      }
    }
  }

  /**
   * 执行单个工具调用
   */
  private async executeToolCall(
    name: string,
    input: Record<string, any>,
  ): Promise<{ resultText: string; isError: boolean }> {
    try {
      const result = await this.mcpManager.callTool(name, input);

      if (result?.content && Array.isArray(result.content)) {
        const text = result.content
          .filter((r: any) => r.type === 'text')
          .map((r: any) => r.text)
          .join('\n');
        return { resultText: text, isError: result.isError === true };
      }

      return { resultText: JSON.stringify(result), isError: false };
    } catch (error: any) {
      return { resultText: `工具调用失败: ${error.message}`, isError: true };
    }
  }

  /**
   * 上下文压缩：当历史消息超过 token 预算时，折叠早期对话为摘要
   *
   * 策略:
   * - system prompt（messages[0]）永远保留
   * - 保留最近 N 轮对话（MIN_RECENT_TURNS）
   * - 早期消息折叠为一条摘要消息
   */
  private compressContextIfNeeded(): void {
    const totalChars = this.messages.reduce((sum, m) => sum + m.content.length, 0);
    // 粗略估算: 1 token ≈ 2 中文字符 / 4 英文字符，取平均 3
    const estimatedTokens = totalChars / 3;

    if (estimatedTokens <= (this.config.maxContextTokens || DEFAULT_MAX_CONTEXT_TOKENS)) {
      return;
    }

    // system 消息（index 0）永远保留
    // 保留最后 MIN_RECENT_TURNS * 2 条消息（每轮大约 2-3 条）
    const keepFromIndex = Math.max(1, this.messages.length - MIN_RECENT_TURNS * 2);

    if (keepFromIndex <= 1) return; // 没什么可以压缩的

    // 折叠早期消息
    const earlyMessages = this.messages.slice(1, keepFromIndex);
    const summary = this.buildCompressedSummary(earlyMessages);

    // 重建消息数组: system + 压缩摘要 + 近期消息
    const recentMessages = this.messages.slice(keepFromIndex);
    this.messages = [
      this.messages[0],  // system prompt
      { role: 'user', content: summary },
      { role: 'assistant', content: '好的，我已了解之前的对话上下文。' },
      ...recentMessages,
    ];
  }

  /**
   * 将多条消息压缩为一条简短摘要
   */
  private buildCompressedSummary(messages: Message[]): string {
    const actions: string[] = [];
    let toolCount = 0;
    let firstUserMsg = '';

    for (const msg of messages) {
      if (msg.role === 'user' && !firstUserMsg) {
        firstUserMsg = msg.content.slice(0, 100);
      }
      if (msg.role === 'tool') {
        toolCount++;
      }
      // 提取 assistant 文本中的关键信息
      if (msg.role === 'assistant' && msg.content) {
        const brief = msg.content.slice(0, 80);
        if (brief.trim()) actions.push(brief);
      }
    }

    return `[上下文摘要] 用户最初请求: "${firstUserMsg}" | 中间执行了 ${toolCount} 次工具调用 | ` +
      `AI 回应: ${actions.slice(-3).join(' → ')}`;
  }

  // ─── 辅助方法 ──────────────────────────────────────────

  private getTools(): Tool[] {
    try {
      return this.mcpManager.getAllTools().map((t: any) => ({
        name: t.name,
        description: t.description || '',
        input_schema: {
          type: 'object' as const,
          properties: t.inputSchema?.properties || {},
          required: t.inputSchema?.required || [],
        },
      }));
    } catch {
      return [];
    }
  }

  private buildMemoryInjection(input: string): string {
    const episodicResults = this.memory.searchEpisodic(input, 3);
    const skillMatches = this.memory.matchSkills(input);
    return buildMemoryContext(episodicResults, skillMatches);
  }

  private updateWorkingMemory(toolName: string, input: Record<string, any>): void {
    this.memory.incrementStepCount();

    if (toolName.includes('navigate') || toolName.includes('goto')) {
      const url = input.url || '';
      this.memory.updateWorkingMemory({
        current_url: url,
        last_action: `${toolName}: ${url}`,
      });
      // 同时更新任务域名追踪
      if (!this.taskDomain) {
        this.taskDomain = this.extractDomain(url);
      }
    } else {
      const argsBrief = Object.entries(input)
        .slice(0, 3)
        .map(([k, v]) => `${k}=${typeof v === 'string' ? v.slice(0, 30) : String(v).slice(0, 30)}`)
        .join(', ');
      this.memory.updateWorkingMemory({
        last_action: `${toolName}(${argsBrief})`,
      });
    }
  }

  private extractDomain(text: string): string {
    const urlMatch = text.match(/https?:\/\/([^/\s]+)/);
    if (urlMatch) return urlMatch[1];
    const domainMatch = text.match(/([\w-]+\.\w{2,})/);
    if (domainMatch && domainMatch[1].includes('.')) return domainMatch[1];
    return '';
  }

  private shouldPlan(input: string): boolean {
    const planKeywords = ['所有', '每个', '依次', '批量', '全部', '一系列', '分别'];
    const hasPlanKeyword = planKeywords.some(kw => input.includes(kw));
    const isLongTask = input.length > 100;
    return hasPlanKeyword || isLongTask;
  }

  stop(): void {
    this.isRunning = false;
    try {
      this.abortController?.abort();
    } catch { /* ignore */ }
  }

  getPlan(): TodoItem[] {
    return this.plan;
  }
}

// ─── 工具函数 ────────────────────────────────────────────

function truncateForLLM(text: string): string {
  if (text.length <= TOOL_RESULT_MAX_CHARS) return text;
  return (
    text.slice(0, TOOL_RESULT_KEEP_HEAD) +
    `\n\n[... 省略 ${text.length - TOOL_RESULT_KEEP_HEAD - TOOL_RESULT_KEEP_TAIL} 字符 ...]\n\n` +
    text.slice(-TOOL_RESULT_KEEP_TAIL)
  );
}

function truncateForUI(text: string): string {
  if (text.length <= UI_DISPLAY_MAX_CHARS) return text;
  return text.slice(0, UI_DISPLAY_MAX_CHARS) + '...';
}

/** 提取工具参数的关键摘要，用于记忆存储 */
function summarizeArgs(input: Record<string, any>): string {
  if (input.url) return String(input.url);
  if (input.ref && input.value) return `ref=${input.ref} value="${String(input.value).slice(0, 30)}"`;
  if (input.ref) return `ref=${input.ref}`;
  if (input.value) return `"${String(input.value).slice(0, 30)}"`;
  if (input.text) return `"${String(input.text).slice(0, 30)}"`;
  if (input.expression) return String(input.expression).slice(0, 50);
  if (input.selector) return String(input.selector).slice(0, 50);
  // 兜底：取第一个有意义的参数
  const keys = Object.keys(input).filter(k => input[k] !== undefined && input[k] !== '');
  if (keys.length > 0) {
    const v = input[keys[0]];
    return `${keys[0]}=${typeof v === 'string' ? v.slice(0, 30) : JSON.stringify(v).slice(0, 30)}`;
  }
  return '';
}
