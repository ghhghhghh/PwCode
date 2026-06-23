/**
 * Agent ReAct 主循环
 *
 * 核心设计:
 * - AI 是调度员，MCP 工具是执行者
 * - 使用 MCPManager 动态获取工具列表，不硬编码
 * - 消息格式正确适配 Anthropic / OpenAI（由各 Provider 内部转换）
 * - 支持 TODO 拆解（LLM 通过 todo_write 工具主动拆分子步骤）
 * - 集成记忆系统（任务型输入注入历史经验，闲聊不触发）
 * - 任务完成后自动写入情景记忆 + 技能提炼
 * - 上下文压缩防止 token 膨胀
 * - 串行执行：每收到一个 tool_use 立即执行，结果回写后重新调用 LLM
 */

import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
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
import { parseSnapshotRefs, type FlowElementInfo } from '../flows/manager.js';
import { buildSystemPrompt, isTaskInput, buildMemoryContext } from './prompt-builder.js';

export interface AgentConfig {
  maxIterations: number;
  model: string;
  providerName: string;
  /** 上下文最大 token 预算（粗略估算，1 token ≈ 2 中文字 / 4 英文字符） */
  maxContextTokens?: number;
}

export interface AgentCallbacks {
  onText?: (text: string) => void;
  onToolCall?: (name: string, input: Record<string, any>) => void;
  onToolResult?: (name: string, result: string, isError: boolean) => void;
  /** 未截断的原始工具结果，用于解析 snapshot 等需要完整数据的场景 */
  onToolResultRaw?: (name: string, resultText: string, isError: boolean) => void;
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
  element?: FlowElementInfo; // 稳定的元素定位器信息（用于记忆回放）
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
  private todos: Array<{ description: string; status: string }> = [];
  private isRunning: boolean = false;
  private abortController: AbortController | null = null;

  // ─── 任务追踪（用于记忆写入） ───
  private taskToolSequence: string[] = [];
  private taskToolDetails: TaskStepDetail[] = [];
  private taskFailedSteps: TaskStepDetail[] = [];
  private taskToolCount: number = 0;
  private taskHasError: boolean = false;
  private taskErrorSummary: string = '';
  private taskDomain: string = '';

  // ─── Snapshot 元素缓存（用于记忆中的稳定定位器） ──────
  private snapshotRefMap: Map<string, FlowElementInfo> = new Map();

  // ─── 重试追踪器：同一选择器连续失败次数 ──────
  private retryTracker: Map<string, number> = new Map();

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
    this.retryTracker.clear();
    this.taskHasError = false;
    this.taskErrorSummary = '';
    this.taskDomain = '';
    this.todos = [];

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

      // 设置工作记忆的 task_progress
      this.memory.updateWorkingMemory({
        task_progress: input.length > 80 ? input.slice(0, 80) + '...' : input,
      });

      this.messages.push({ role: 'user', content: input });

      // 3. 进入 ReAct 循环
      await this.executeReActLoop(callbacks);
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
   * 核心 ReAct 循环（串行执行，照搬 browser-cli）
   * 每收到一个 tool_use 立即执行，结果写入对话后重新调用 LLM
   * 浏览器操作天然串行：必须先导航再操作，不能并行
   */
  private async executeReActLoop(callbacks: AgentCallbacks): Promise<void> {
    let iterations = 0;
    let textOnlyCount = 0; // 连续纯文本响应计数（无 tool_use）
    let overflowGranted = false; // 是否已授予额外迭代
    let rateLimitCount = 0; // 连续限流计数
    const MAX_TEXT_ONLY_CONTINUATIONS = 3;
    const MAX_RATE_LIMIT_RETRIES = 5; // 最大限流重试次数
    const OVERFLOW_BUFFER = 10; // 有活跃 todo 时额外允许的迭代数
    const signal = this.abortController?.signal;

    while (iterations < this.config.maxIterations && this.isRunning) {
      if (signal?.aborted) break;
      iterations++;

      // 到达上限前一轮，检查是否有未完成的 todo => 注入完成提示并授予额外迭代
      if (iterations === this.config.maxIterations - 1 && !overflowGranted) {
        const hasActiveTodo = this.todos.some(t => t.status === 'pending' || t.status === 'in_progress');
        if (hasActiveTodo) {
          overflowGranted = true;
          const remaining = this.todos.filter(t => t.status !== 'completed').map(t => t.description);
          this.messages.push({
            role: 'user',
            content: `工具调用次数即将达到上限，请尽快完成剩余步骤: ${remaining.join('; ')}。如果无法继续，给出当前进度总结。`,
          });
          // 扩展上限
          this.config.maxIterations += OVERFLOW_BUFFER;
        }
      }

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
        let rateLimitHit = false;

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

            case 'error': {
              const errMsg = event.error || '';
              // 429 限流 => 标记重试，不当作致命错误
              if (errMsg.includes('429') || errMsg.toLowerCase().includes('rate') || errMsg.toLowerCase().includes('too many')) {
                rateLimitHit = true;
              } else {
                callbacks.onError?.(errMsg || '未知错误');
                this.taskHasError = true;
                this.taskErrorSummary = errMsg || 'LLM 返回错误';
              }
              break;
            }
          }

          // 收到 tool_use 或限流都跳出流循环
          if (receivedToolCall || rateLimitHit) break;
        }

        // 限流重试：等待后 continue 下一轮
        if (rateLimitHit && !signal?.aborted) {
          rateLimitCount++;
          if (rateLimitCount <= MAX_RATE_LIMIT_RETRIES) {
            const delay = Math.min(5000 * Math.pow(2, rateLimitCount - 1), 30000);
            callbacks.onText?.(`\n[限流 ${rateLimitCount}/${MAX_RATE_LIMIT_RETRIES}，等待 ${Math.round(delay / 1000)}s 后重试]\n`);
            await new Promise(r => setTimeout(r, delay));
            continue; // 重试本轮
          }
          // 重试耗尽
          callbacks.onError?.('API 限流重试次数已耗尽');
          this.taskHasError = true;
          this.taskErrorSummary = '429 rate limit exceeded after retries';
          break;
        }

        // 成功调用 => 重置限流计数
        rateLimitCount = 0;

        // 构建 assistant 消息
        const assistantMsg: Message = {
          role: 'assistant',
          content: assistantText,
        };
        if (receivedToolCall) {
          assistantMsg.tool_calls = [receivedToolCall];
        }
        this.messages.push(assistantMsg);

        // 没有工具调用 => 判断是否需要续行
        if (!receivedToolCall) {
          textOnlyCount++;

          // 优先级 1: 有未完成的 todo => 强制续行
          const hasActiveTodo = this.todos.some(t => t.status === 'pending' || t.status === 'in_progress');
          if (hasActiveTodo && textOnlyCount <= MAX_TEXT_ONLY_CONTINUATIONS) {
            const nextPending = this.todos.find(t => t.status === 'pending');
            const currentInProgress = this.todos.find(t => t.status === 'in_progress');
            const hint = nextPending
              ? `请继续执行 pending 步骤: "${nextPending.description}"。先标记为 in_progress，然后调用工具执行。`
              : currentInProgress
                ? `请继续执行 in_progress 步骤: "${currentInProgress.description}"。调用工具完成操作。`
                : '任务尚未完成，请继续执行下一步。';
            this.messages.push({ role: 'user', content: hint });
            continue;
          }

          // 优先级 2: 无 todo 但文本像中间步骤 => 尝试续行
          if (textOnlyCount <= MAX_TEXT_ONLY_CONTINUATIONS && this.looksLikeIntermediate(assistantText)) {
            this.messages.push({
              role: 'user',
              content: '任务尚未完成，请继续执行下一步。调用工具完成剩余操作，不要只输出文字。',
            });
            continue;
          }
          break;
        }

        // 有工具调用 => 重置连续文本计数
        textOnlyCount = 0;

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

        // 解析 snapshot 结果，缓存 ref → 元素信息（用于记忆中的稳定定位器）
        if (!isError && (tc.name.includes('snapshot') || tc.name.includes('visible_text'))) {
          const refs = parseSnapshotRefs(resultText);
          if (refs.size > 0) {
            this.snapshotRefMap = refs;
          }
        }

        // todo_write 后通知 UI 更新计划显示
        if (tc.name === 'todo_write') {
          const todoItems: TodoItem[] = this.todos.map((t, i) => ({
            id: `todo_${i}`,
            description: t.description,
            status: t.status as 'pending' | 'in_progress' | 'completed',
          }));
          callbacks.onPlanUpdate?.(todoItems);
        }

        // 回填详细步骤的结果 + 元素定位器信息
        const lastDetail = this.taskToolDetails[this.taskToolDetails.length - 1];
        lastDetail.result = resultText.slice(0, 60);
        lastDetail.ok = !isError;

        // 为交互工具附加元素信息（从 snapshot 缓存中查找）
        if (tc.name.match(/click|fill|type/)) {
          if (tc.input.ref) {
            const elem = this.snapshotRefMap.get(String(tc.input.ref));
            if (elem) {
              lastDetail.element = elem;
              // 用稳定定位器替换动态 ref，使记忆回放更可靠
              const stableLocator = elem.placeholder || (elem.role && elem.name ? `${elem.role} "${elem.name}"` : '') || elem.ariaLabel || '';
              if (stableLocator) {
                const valuePart = tc.input.value ? ` value="${String(tc.input.value).slice(0, 30)}"` : '';
                const textPart = tc.input.text ? ` "${String(tc.input.text).slice(0, 30)}"` : '';
                lastDetail.args = stableLocator + valuePart + textPart;
              }
            }
          }

          // 兜底：当 ref 查找没有结果时，从 MCP 结果文本中解析稳定选择器
          if (!isError && !lastDetail.element) {
            const fillMatch = resultText.match(/^Filled\s+(.+?)\s+with:/);
            const clickMatch = resultText.match(/^Clicked element:\s*(.+)/);
            const typeMatch = resultText.match(/^Typed\s+".*?"\s+into\s+(.+)/);
            const stableSelector = (fillMatch || clickMatch || typeMatch)?.[1]?.trim();
            if (stableSelector) {
              lastDetail.args = stableSelector + (tc.input.value ? ` value="${String(tc.input.value).slice(0, 30)}"` : '') + (tc.input.text ? ` "${String(tc.input.text).slice(0, 30)}"` : '');
              // 提取元素属性
              const info: Record<string, string> = {};
              const tagMatch = stableSelector.match(/^(\w+)/);
              if (tagMatch) info.tag = tagMatch[1];
              const phMatch = stableSelector.match(/\[placeholder="([^"]+)"\]/);
              if (phMatch) info.placeholder = phMatch[1];
              if (Object.keys(info).length > 0) lastDetail.element = info as any;
            }
          }
        }

        // 记录失败步骤，用于经验教训
        if (isError) {
          this.taskFailedSteps.push({
            name: tc.name,
            args: lastDetail.args,
            result: resultText.slice(0, 80),
            ok: false,
            element: lastDetail.element,
          });
        }

        if (isError) {
          this.taskHasError = true;
          this.taskErrorSummary = `${tc.name}: ${resultText.slice(0, 80)}`;
        }

        // ── 重试追踪：同一选择器连续失败 2 次后注入警告 ──
        const selectorKey = tc.input.selector || tc.input.ref || tc.name;
        if (isError) {
          const count = (this.retryTracker.get(selectorKey) || 0) + 1;
          this.retryTracker.set(selectorKey, count);
          if (count >= 2) {
            const warning = `[警告] 选择器 "${selectorKey}" 已连续失败 ${count} 次。请换一种方法：用 assert_visible 检查元素状态，或用 evaluate 直接操作 DOM，或换用其他选择器。不要重复相同的操作。`;
            this.messages.push({ role: 'user', content: warning });
          }
        } else {
          // 成功则重置计数
          this.retryTracker.delete(selectorKey);
        }

        callbacks.onToolResult?.(tc.name, truncateForUI(resultText), isError);
        callbacks.onToolResultRaw?.(tc.name, resultText, isError);

        // 将结果写入对话历史，下一轮 LLM 调用会看到
        this.messages.push({
          role: 'tool',
          content: truncateForLLM(resultText),
          tool_call_id: tc.id,
        });

      } catch (error: any) {
        const errMsg = error.message || '';
        // 429 限流 => 重试
        if ((errMsg.includes('429') || errMsg.toLowerCase().includes('rate') || errMsg.toLowerCase().includes('too many'))
            && !signal?.aborted) {
          rateLimitCount++;
          if (rateLimitCount <= MAX_RATE_LIMIT_RETRIES) {
            const delay = Math.min(5000 * Math.pow(2, rateLimitCount - 1), 30000);
            callbacks.onText?.(`\n[限流 ${rateLimitCount}/${MAX_RATE_LIMIT_RETRIES}，等待 ${Math.round(delay / 1000)}s 后重试]\n`);
            await new Promise(r => setTimeout(r, delay));
            continue; // 重试本轮
          }
          callbacks.onError?.('API 限流重试次数已耗尽');
        } else {
          callbacks.onError?.(errMsg);
        }
        this.taskHasError = true;
        this.taskErrorSummary = errMsg.slice(0, 100) || '未知错误';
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
   * 判断 LLM 文本输出是否为中间步骤（任务未完成）
   * 检测"现在XX"、"接下来"、"下一步"等未完成信号
   */
  private looksLikeIntermediate(text: string): boolean {
    const trimmed = text.trim();
    if (trimmed.length === 0) return false;

    // 明显的完成信号 => 不是中间步骤
    const completionSignals = [
      '已完成', '完成了', '任务完成', '全部完成', '搞定',
      'done', 'completed', 'finished', 'all done',
    ];
    const lower = trimmed.toLowerCase();
    for (const signal of completionSignals) {
      if (lower.includes(signal)) return false;
    }

    // 未完成信号 => 是中间步骤
    const continuationSignals = [
      '现在', '接下来', '下一步', '然后', '继续', '还需',
      '接下来要', '现在来', '现在需要', '马上', '准备',
      '正在', '让我', '我来', '现在填写', '现在点击', '现在搜索',
      'now', 'next', 'then', 'will now', 'let me', 'proceed',
      'continuing', 'about to',
    ];
    for (const signal of continuationSignals) {
      if (lower.includes(signal)) return true;
    }

    return false;
  }

  /**
   * 执行单个工具调用
   */
  private async executeToolCall(
    name: string,
    input: Record<string, any>,
  ): Promise<{ resultText: string; isError: boolean }> {
    // 拦截内置 todo_write 工具
    if (name === 'todo_write') {
      return this.handleTodoWrite(input);
    }

    // 拦截内置 write_file 工具（直接写本地文件）
    if (name === 'write_file') {
      return this.handleWriteFile(input);
    }

    // 拦截内置 dblclick 工具（通过 evaluate 实现双击）
    if (name === 'dblclick') {
      return this.handleDblclick(input);
    }

    // 拦截内置断言工具
    if (name === 'assert_text') {
      return this.handleAssertText(input);
    }
    if (name === 'assert_visible') {
      return this.handleAssertVisible(input);
    }

    // 拦截内置 if_else 工具（条件分支）
    if (name === 'if_else') {
      return this.handleIfElse(input);
    }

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
   * 处理 todo_write 工具调用（LLM 驱动的任务拆解）
   * 参照 claude-code-rev 模式：LLM 主动调用，返回续行提示
   */
  private handleTodoWrite(
    input: Record<string, any>,
  ): { resultText: string; isError: boolean } {
    const todos = input.todos as Array<{ description: string; status: string }>;
    if (!Array.isArray(todos) || todos.length === 0) {
      return { resultText: '错误: todos 数组为空', isError: true };
    }

    this.todos = todos;

    // 统计各状态数量
    const pending = todos.filter(t => t.status === 'pending');
    const inProgress = todos.filter(t => t.status === 'in_progress');
    const completed = todos.filter(t => t.status === 'completed');

    // 构建状态展示
    const lines = todos.map(t => {
      const mark = t.status === 'completed' ? '[x]' : t.status === 'in_progress' ? '[>]' : '[ ]';
      return `  ${mark} ${t.description}`;
    });

    // 构建续行提示
    let nudge = '';
    if (pending.length > 0) {
      const nextStep = pending[0].description;
      nudge = `\n\n请继续执行下一个 pending 步骤: "${nextStep}"。开始前先用 todo_write 将其标记为 in_progress。`;
    } else if (inProgress.length > 0) {
      const currentStep = inProgress[0].description;
      nudge = `\n\n请继续执行当前 in_progress 步骤: "${currentStep}"。完成后用 todo_write 标记为 completed。`;
    } else {
      nudge = '\n\n所有步骤已完成，请给出最终结果总结。';
    }

    const resultText = `任务清单已更新 (${completed.length}/${todos.length} 完成):\n${lines.join('\n')}${nudge}`;
    return { resultText, isError: false };
  }

  /**
   * 处理 write_file 工具调用（直接写本地文件）
   * 文件保存到用户的下载目录，文件名和扩展名完全可控
   */
  private handleWriteFile(
    input: Record<string, any>,
  ): { resultText: string; isError: boolean } {
    const filename = input.filename as string;
    const content = input.content as string;

    if (!filename || !content) {
      return { resultText: '错误: filename 和 content 都不能为空', isError: true };
    }

    try {
      // 保存到用户下载目录
      const downloadsDir = join(homedir(), 'Downloads');
      mkdirSync(downloadsDir, { recursive: true });
      const filePath = join(downloadsDir, filename);

      writeFileSync(filePath, content, 'utf-8');

      return {
        resultText: `文件已保存到: ${filePath} (${content.length} 字符)`,
        isError: false,
      };
    } catch (error: any) {
      return {
        resultText: `文件写入失败: ${error.message}`,
        isError: true,
      };
    }
  }

  /**
   * 双击元素（通过 MCP playwright_evaluate 实现）
   * 执行后检查是否有弹窗/对话框出现，提供更好的反馈
   */
  private async handleDblclick(
    input: Record<string, any>,
  ): Promise<{ resultText: string; isError: boolean }> {
    const selector = input.selector as string;
    if (!selector) {
      return { resultText: '错误: selector 不能为空', isError: true };
    }
    try {
      const result = await this.mcpManager.callTool('playwright_evaluate', {
        script: `(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return 'Element not found: ' + ${JSON.stringify(selector)};
          const opts = { bubbles: true, cancelable: true, view: window };
          el.dispatchEvent(new MouseEvent('dblclick', opts));
          // 如果匹配到 td/th，同时双击父行 tr（表格组件常见模式）
          const tag = el.tagName.toLowerCase();
          if (tag === 'td' || tag === 'th') {
            const row = el.closest('tr');
            if (row && row !== el) row.dispatchEvent(new MouseEvent('dblclick', opts));
          }
          // 等待一小段时间后检查是否有弹窗出现
          return new Promise(resolve => {
            setTimeout(() => {
              const dialogs = document.querySelectorAll('.el-dialog, .el-overlay, .modal, [role="dialog"], .vxe-modal, .ant-modal');
              const visibleDialogs = Array.from(dialogs).filter(d => {
                const style = window.getComputedStyle(d);
                return style.display !== 'none' && style.visibility !== 'hidden';
              });
              const dialogInfo = visibleDialogs.length > 0
                ? '弹窗已打开: ' + visibleDialogs.map(d => d.className.slice(0, 30)).join(', ')
                : '未检测到弹窗';
              resolve('Double-clicked: ' + ${JSON.stringify(selector)} + ' (' + el.tagName + ') -> ' + dialogInfo);
            }, 500);
          });
        })()`,
      });
      const text = result?.content?.[0]?.text || '';
      if (text.includes('not found')) {
        return { resultText: text, isError: true };
      }
      return { resultText: text, isError: false };
    } catch (error: any) {
      return { resultText: `双击失败: ${error.message}`, isError: true };
    }
  }

  /**
   * 断言文本内容
   */
  private async handleAssertText(
    input: Record<string, any>,
  ): Promise<{ resultText: string; isError: boolean }> {
    const { selector, expected, invert } = input as { selector?: string; expected: string; invert?: boolean };
    try {
      const script = selector
        ? `(() => { const el = document.querySelector(${JSON.stringify(selector)}); return el ? el.textContent : ''; })()`
        : `(() => document.body.innerText)`;
      const result = await this.mcpManager.callTool('playwright_evaluate', { script });
      const pageText = result?.content?.[0]?.text || '';
      const found = pageText.includes(expected);
      if (found !== !!invert) {
        return { resultText: `断言通过: ${invert ? '不包含' : '包含'} "${expected}"`, isError: false };
      }
      return { resultText: `断言失败: 页面${invert ? '包含' : '不包含'} "${expected}"`, isError: false };
    } catch (error: any) {
      return { resultText: `断言执行出错: ${error.message}`, isError: true };
    }
  }

  /**
   * 断言元素可见
   */
  private async handleAssertVisible(
    input: Record<string, any>,
  ): Promise<{ resultText: string; isError: boolean }> {
    const selector = input.selector as string;
    if (!selector) {
      return { resultText: '错误: selector 不能为空', isError: true };
    }
    try {
      const result = await this.mcpManager.callTool('playwright_evaluate', {
        script: `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return 'not_found'; return el.offsetParent !== null ? 'visible' : 'hidden'; })()`,
      });
      const text = result?.content?.[0]?.text || '';
      if (text.includes('visible')) {
        return { resultText: `断言通过: ${selector} 可见`, isError: false };
      }
      if (text.includes('not_found')) {
        return { resultText: `断言失败: ${selector} 元素不存在`, isError: false };
      }
      return { resultText: `断言失败: ${selector} 不可见`, isError: false };
    } catch (error: any) {
      return { resultText: `断言执行出错: ${error.message}`, isError: true };
    }
  }

  /**
   * 处理 if_else 工具调用（条件分支）
   * 求值条件，按结果选 then/else，循环执行子步骤
   */
  private async handleIfElse(
    input: Record<string, any>,
  ): Promise<{ resultText: string; isError: boolean }> {
    const { condition, then: thenSteps, else: elseSteps } = input as {
      condition: { type: string; selector?: string; expected?: string; invert?: boolean };
      then: Array<{ tool: string; args: Record<string, any> }>;
      else?: Array<{ tool: string; args: Record<string, any> }>;
    };

    if (!condition || !thenSteps || !Array.isArray(thenSteps)) {
      return { resultText: '错误: if_else 需要 condition 和 then 数组', isError: true };
    }

    // 求值条件（复用 assert 的 evaluate 逻辑）
    let conditionResult = false;
    try {
      if (condition.type === 'visible') {
        const sel = condition.selector || '';
        if (!sel) {
          return { resultText: '错误: visible 条件需要 selector', isError: true };
        }
        const result = await this.mcpManager.callTool('playwright_evaluate', {
          script: `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return 'not_found'; return el.offsetParent !== null ? 'visible' : 'hidden'; })()`,
        });
        const text = result?.content?.[0]?.text || '';
        conditionResult = text.includes('visible');
      } else {
        // text 模式
        const sel = condition.selector || '';
        const expected = condition.expected || '';
        const script = sel
          ? `(() => { const el = document.querySelector(${JSON.stringify(sel)}); return el ? el.textContent : ''; })()`
          : `(() => document.body.innerText)`;
        const result = await this.mcpManager.callTool('playwright_evaluate', { script });
        const pageText = result?.content?.[0]?.text || '';
        conditionResult = pageText.includes(expected);
      }

      if (condition.invert) conditionResult = !conditionResult;
    } catch (error: any) {
      return { resultText: `条件求值失败: ${error.message}`, isError: true };
    }

    // 选择分支
    const branch = conditionResult ? thenSteps : (elseSteps || []);
    const branchName = conditionResult ? 'then' : 'else';

    // 执行子步骤
    const results: string[] = [];
    for (let i = 0; i < branch.length; i++) {
      const step = branch[i];
      try {
        const r = await this.executeToolCall(step.tool, step.args);
        results.push(`[${i + 1}] ${step.tool} -> ${r.isError ? '[错误] ' : ''}${r.resultText.slice(0, 60)}`);
        if (r.isError) {
          return {
            resultText: `if_else (${branchName}): 条件=${conditionResult}, 第${i + 1}步失败\n${results.join('\n')}`,
            isError: false, // 分支内的失败不算整体失败，让 LLM 决定下一步
          };
        }
      } catch (error: any) {
        results.push(`[${i + 1}] ${step.tool} -> 异常: ${error.message}`);
        return {
          resultText: `if_else (${branchName}): 条件=${conditionResult}, 第${i + 1}步异常\n${results.join('\n')}`,
          isError: false,
        };
      }
    }

    return {
      resultText: `if_else (${branchName}): 条件=${conditionResult}, 执行${branch.length}步\n${results.join('\n')}`,
      isError: false,
    };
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
      const mcpTools = this.mcpManager.getAllTools().map((t: any) => ({
        name: t.name,
        description: t.description || '',
        input_schema: {
          type: 'object' as const,
          properties: t.inputSchema?.properties || {},
          required: t.inputSchema?.required || [],
        },
      }));

      // 追加内置 todo_write 工具
      mcpTools.push({
        name: 'todo_write',
        description: '创建或更新任务清单。用于多步骤任务时，将任务拆分为具体步骤，每完成一步更新状态。每次更新时提交完整列表。',
        input_schema: {
          type: 'object' as const,
          properties: {
            todos: {
              type: 'array',
              description: '任务列表（每次提交完整列表）',
              items: {
                type: 'object',
                properties: {
                  description: { type: 'string', description: '步骤描述' },
                  status: {
                    type: 'string',
                    enum: ['pending', 'in_progress', 'completed'],
                    description: '状态',
                  },
                },
                required: ['description', 'status'],
              },
            },
          },
          required: ['todos'],
        },
      });

      // 追加内置 write_file 工具（直接写文件到本地，比浏览器下载更可靠）
      mcpTools.push({
        name: 'write_file',
        description: '将数据内容写入本地文件。用于保存 CSV、JSON、TXT、HTML 等数据文件到用户下载目录。比 evaluate + Blob 下载更可靠，文件名和扩展名完全可控。优先使用此工具保存文件。',
        input_schema: {
          type: 'object' as const,
          properties: {
            filename: {
              type: 'string',
              description: '文件名（含扩展名），如 "数据.csv"、"report.json"、"notes.txt"',
            },
            content: {
              type: 'string',
              description: '文件内容',
            },
          },
          required: ['filename', 'content'],
        },
      });

      // 追加内置 dblclick 工具（MCP 没有原生双击，用 evaluate 模拟）
      mcpTools.push({
        name: 'dblclick',
        description: '双击页面元素。当需要双击打开弹窗、编辑单元格等场景时使用此工具，不要用 evaluate 模拟双击。',
        input_schema: {
          type: 'object' as const,
          properties: {
            selector: {
              type: 'string',
              description: 'CSS 选择器，如 ".el-table__row:first-child"、"button.edit"',
            },
          },
          required: ['selector'],
        },
      });

      // 追加内置断言工具
      mcpTools.push({
        name: 'assert_text',
        description: '断言页面或指定元素包含/不包含某段文本。用于验证操作结果（如搜索后是否出现某条记录）。',
        input_schema: {
          type: 'object' as const,
          properties: {
            selector: {
              type: 'string',
              description: '可选。CSS 选择器，指定时只检查该元素文本，不指定则检查整个页面',
            },
            expected: {
              type: 'string',
              description: '期望包含的文本',
            },
            invert: {
              type: 'boolean',
              description: '可选。为 true 时断言不包含该文本',
            },
          },
          required: ['expected'],
        },
      });

      mcpTools.push({
        name: 'assert_visible',
        description: '断言指定 CSS 选择器的元素在页面上可见。用于验证弹窗、下拉框等是否已打开。',
        input_schema: {
          type: 'object' as const,
          properties: {
            selector: {
              type: 'string',
              description: 'CSS 选择器，如 ".el-dialog"、".modal"',
            },
          },
          required: ['selector'],
        },
      });

      // 追加内置 if_else 工具（条件分支，导出为真正的 if/else）
      mcpTools.push({
        name: 'if_else',
        description: '条件分支工具。当任务包含条件判断（如"如果有值则修改，如果没有则填写"）时，用此工具一次性给出条件和两个分支的子步骤。子步骤只能用 fill/click/type/dblclick/upload 等动作类工具。',
        input_schema: {
          type: 'object' as const,
          properties: {
            condition: {
              type: 'object',
              description: '判断条件',
              properties: {
                type: {
                  type: 'string',
                  enum: ['text', 'visible'],
                  description: 'text: 检查文本包含; visible: 检查元素可见',
                },
                selector: {
                  type: 'string',
                  description: '可选。CSS 选择器，不传则查整页（text 模式）',
                },
                expected: {
                  type: 'string',
                  description: 'text 模式的期望文本',
                },
                invert: {
                  type: 'boolean',
                  description: '可选。为 true 时取反',
                },
              },
              required: ['type'],
            },
            then: {
              type: 'array',
              description: '条件成立时执行的子步骤',
              items: {
                type: 'object',
                properties: {
                  tool: { type: 'string', description: '工具名' },
                  args: { type: 'object', description: '工具参数' },
                },
                required: ['tool', 'args'],
              },
            },
            else: {
              type: 'array',
              description: '条件不成立时执行的子步骤',
              items: {
                type: 'object',
                properties: {
                  tool: { type: 'string', description: '工具名' },
                  args: { type: 'object', description: '工具参数' },
                },
                required: ['tool', 'args'],
              },
            },
          },
          required: ['condition', 'then'],
        },
      });

      return mcpTools;
    } catch {
      return [];
    }
  }

  private buildMemoryInjection(input: string): string {
    const episodicResults = this.memory.searchEpisodic(input, 3);
    const skillMatches = this.memory.matchSkills(input);
    return buildMemoryContext(episodicResults, skillMatches);
  }

  private updateWorkingMemory(toolName: string, toolInput: Record<string, any>): void {
    this.memory.incrementStepCount();

    const toolDescriptions: Record<string, string> = {
      playwright_navigate: '导航到页面',
      browser_navigate: '导航到页面',
      playwright_click: '点击元素',
      browser_click: '点击元素',
      playwright_fill: '填写输入框',
      browser_fill: '填写输入框',
      playwright_type: '输入文本',
      browser_type: '输入文本',
      playwright_snapshot: '获取页面快照',
      browser_snapshot: '获取页面快照',
      playwright_screenshot: '截图',
      browser_screenshot: '截图',
      playwright_evaluate: '执行脚本',
      browser_evaluate: '执行脚本',
    };

    const actionLabel = toolDescriptions[toolName] || toolName;

    if (toolName.includes('navigate') || toolName.includes('goto')) {
      const url = toolInput.url || '';
      this.memory.updateWorkingMemory({
        current_url: url,
        last_action: `${actionLabel}: ${url}`,
        task_progress: `正在 ${actionLabel}: ${url}`,
      });
      if (!this.taskDomain) {
        this.taskDomain = this.extractDomain(url);
      }
    } else {
      const argsBrief = Object.entries(toolInput)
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

  stop(): void {
    this.isRunning = false;
    try {
      this.abortController?.abort();
    } catch { /* ignore */ }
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
