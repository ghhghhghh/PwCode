import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AgentLoop } from '../agent/loop.js';
import type { AgentCallbacks } from '../agent/loop.js';
import type { LLMProvider, LLMEvent, Tool, Message } from '../agent/llm-provider.js';

// ─── Mock factories ────────────────────────────────────────

function createMockProvider(events: LLMEvent[][] = []): LLMProvider {
  let callIndex = 0;

  return {
    createMessage: vi.fn(() => {
      const currentEvents = events[callIndex] || [];
      callIndex++;

      return (async function* () {
        for (const event of currentEvents) {
          yield event;
        }
      })();
    }),
  } as any;
}

function createMockMCPManager(toolResults: Record<string, any> = {}): any {
  return {
    getAllTools: vi.fn(() => [
      { name: 'playwright_navigate', description: 'Navigate to URL', inputSchema: { properties: { url: { type: 'string' } } } },
      { name: 'playwright_snapshot', description: 'Get page snapshot', inputSchema: { properties: {} } },
      { name: 'playwright_click', description: 'Click element', inputSchema: { properties: { ref: { type: 'string' } } } },
    ]),
    callTool: vi.fn(async (name: string, input: Record<string, any>) => {
      const result = toolResults[name] || { content: [{ type: 'text', text: `${name} executed` }] };
      return result;
    }),
  };
}

function createMockMemory(): any {
  return {
    getContext: vi.fn(() => ''),
    searchEpisodic: vi.fn(() => []),
    matchSkills: vi.fn(() => []),
    recordTaskExecution: vi.fn(),
    updateWorkingMemory: vi.fn(),
    incrementStepCount: vi.fn(),
    listSkills: vi.fn(() => []),
    saveEpisodic: vi.fn(),
  };
}

function createCallbacks(): AgentCallbacks & {
  texts: string[];
  toolCalls: Array<{ name: string; input: Record<string, any> }>;
  toolResults: Array<{ name: string; result: string; isError: boolean }>;
  plans: any[];
  errors: string[];
  completions: any[];
} {
  const cb = {
    texts: [] as string[],
    toolCalls: [] as Array<{ name: string; input: Record<string, any> }>,
    toolResults: [] as Array<{ name: string; result: string; isError: boolean }>,
    plans: [] as any[],
    errors: [] as string[],
    completions: [] as any[],
    onText: (text: string) => cb.texts.push(text),
    onToolCall: (name: string, input: Record<string, any>) => cb.toolCalls.push({ name, input }),
    onToolResult: (name: string, result: string, isError: boolean) => cb.toolResults.push({ name, result, isError }),
    onPlanUpdate: (items: any[]) => cb.plans.push(items),
    onError: (error: string) => cb.errors.push(error),
    onComplete: (summary: any) => cb.completions.push(summary),
  };
  return cb;
}

// ─── Tests ─────────────────────────────────────────────────

describe('AgentLoop - todo_write', () => {
  it('should handle todo_write tool call and update plan', async () => {
    // First LLM call: return a todo_write tool_use
    // Second LLM call: return final text
    const provider = createMockProvider([
      [
        { type: 'text', content: '让我来拆解这个任务。' },
        {
          type: 'tool_use',
          tool: {
            id: 'tc_1',
            name: 'todo_write',
            input: {
              todos: [
                { description: '导航到目标页面', status: 'in_progress' },
                { description: '搜索关键词', status: 'pending' },
                { description: '获取结果', status: 'pending' },
              ],
            },
          },
        },
      ],
      [
        { type: 'text', content: '已完成所有步骤。' },
      ],
    ]);

    const mcpManager = createMockMCPManager();
    const memory = createMockMemory();
    const callbacks = createCallbacks();

    const loop = new AgentLoop(provider, mcpManager, memory, {
      maxIterations: 10,
      model: 'test-model',
      providerName: 'test',
    });

    await loop.execute('帮我搜索', callbacks);

    // Should have received a plan update
    expect(callbacks.plans.length).toBeGreaterThan(0);
    expect(callbacks.plans[0]).toHaveLength(3);
    expect(callbacks.plans[0][0].description).toBe('导航到目标页面');
    expect(callbacks.plans[0][0].status).toBe('in_progress');

    // Should complete successfully
    expect(callbacks.completions.length).toBe(1);
    expect(callbacks.completions[0].success).toBe(true);
  });

  it('should return error for empty todos array', async () => {
    const provider = createMockProvider([
      [
        {
          type: 'tool_use',
          tool: {
            id: 'tc_1',
            name: 'todo_write',
            input: { todos: [] },
          },
        },
      ],
      [
        { type: 'text', content: '完成了' },
      ],
    ]);

    const mcpManager = createMockMCPManager();
    const memory = createMockMemory();
    const callbacks = createCallbacks();

    const loop = new AgentLoop(provider, mcpManager, memory, {
      maxIterations: 10,
      model: 'test-model',
      providerName: 'test',
    });

    await loop.execute('test', callbacks);

    // todo_write with empty array should produce error result
    expect(callbacks.toolResults.length).toBeGreaterThan(0);
    expect(callbacks.toolResults[0].isError).toBe(true);
  });
});

describe('AgentLoop - basic execution', () => {
  it('should execute a single tool call and complete', async () => {
    const provider = createMockProvider([
      [
        { type: 'text', content: '我来导航到目标页面。' },
        {
          type: 'tool_use',
          tool: {
            id: 'tc_1',
            name: 'playwright_navigate',
            input: { url: 'https://example.com' },
          },
        },
      ],
      [
        { type: 'tool_use', tool: { id: 'tc_2', name: 'playwright_snapshot', input: {} } },
      ],
      [
        { type: 'text', content: '页面加载完成，任务完成了。' },
      ],
    ]);

    const mcpManager = createMockMCPManager();
    const memory = createMockMemory();
    const callbacks = createCallbacks();

    const loop = new AgentLoop(provider, mcpManager, memory, {
      maxIterations: 10,
      model: 'test-model',
      providerName: 'test',
    });

    await loop.execute('打开 example.com', callbacks);

    expect(callbacks.toolCalls).toHaveLength(2);
    expect(callbacks.toolCalls[0].name).toBe('playwright_navigate');
    expect(callbacks.toolCalls[1].name).toBe('playwright_snapshot');
    expect(callbacks.completions[0].totalToolCalls).toBe(2);
    expect(callbacks.completions[0].success).toBe(true);
  });

  it('should record task execution in memory', async () => {
    const provider = createMockProvider([
      [
        {
          type: 'tool_use',
          tool: { id: 'tc_1', name: 'playwright_navigate', input: { url: 'https://example.com' } },
        },
      ],
      [
        { type: 'text', content: '完成了' },
      ],
    ]);

    const mcpManager = createMockMCPManager();
    const memory = createMockMemory();
    const callbacks = createCallbacks();

    const loop = new AgentLoop(provider, mcpManager, memory, {
      maxIterations: 10,
      model: 'test-model',
      providerName: 'test',
    });

    await loop.execute('打开 example.com', callbacks);

    expect(memory.recordTaskExecution).toHaveBeenCalledOnce();
    const record = memory.recordTaskExecution.mock.calls[0][0];
    expect(record.userInput).toBe('打开 example.com');
    expect(record.success).toBe(true);
    expect(record.toolCallCount).toBe(1);
    expect(record.toolSequence).toContain('playwright_navigate');
  });

  it('should not record aborted tasks in memory', async () => {
    // Provider with delay so stop() can interrupt
    let callCount = 0;
    const provider: LLMProvider = {
      createMessage: vi.fn(() => {
        callCount++;
        return (async function* () {
          await new Promise(r => setTimeout(r, 80));
          yield {
            type: 'tool_use' as const,
            tool: { id: `tc_${callCount}`, name: 'playwright_snapshot', input: {} },
          };
        })();
      }),
    } as any;

    const mcpManager = createMockMCPManager();
    const memory = createMockMemory();
    const callbacks = createCallbacks();

    const loop = new AgentLoop(provider, mcpManager, memory, {
      maxIterations: 10,
      model: 'test-model',
      providerName: 'test',
    });

    // Stop after 150ms
    const stopTimer = setTimeout(() => loop.stop(), 150);
    await loop.execute('打开 example.com', callbacks);
    clearTimeout(stopTimer);

    expect(callbacks.completions[0].aborted).toBe(true);
    expect(memory.recordTaskExecution).not.toHaveBeenCalled();
  });
});

describe('AgentLoop - overflow protection', () => {
  it('should extend iterations when active todos exist near limit', async () => {
    // Create events: first a todo_write, then many tool calls approaching the limit
    const events: LLMEvent[][] = [];

    // Iteration 1: todo_write
    events.push([
      {
        type: 'tool_use',
        tool: {
          id: 'tc_1',
          name: 'todo_write',
          input: {
            todos: [
              { description: 'Step 1', status: 'completed' },
              { description: 'Step 2', status: 'pending' },
            ],
          },
        },
      },
    ]);

    // Iterations 2-4: tool calls that complete step 1 and start step 2
    for (let i = 2; i <= 4; i++) {
      events.push([
        {
          type: 'tool_use',
          tool: { id: `tc_${i}`, name: 'playwright_snapshot', input: {} },
        },
      ]);
    }

    // Final iteration: completion text
    events.push([
      { type: 'text', content: '任务完成了' },
    ]);

    const provider = createMockProvider(events);
    const mcpManager = createMockMCPManager();
    const memory = createMockMemory();
    const callbacks = createCallbacks();

    // Set maxIterations to 5 so overflow triggers at iteration 4
    const loop = new AgentLoop(provider, mcpManager, memory, {
      maxIterations: 5,
      model: 'test-model',
      providerName: 'test',
    });

    await loop.execute('test', callbacks);

    // Should complete (not break due to iteration limit)
    expect(callbacks.completions.length).toBe(1);
  });
});

describe('AgentLoop - stop mechanism', () => {
  it('should stop execution when stop() is called', async () => {
    // Provider that returns tool_use with delay so stop() can interrupt
    let callCount = 0;
    const provider: LLMProvider = {
      createMessage: vi.fn(() => {
        callCount++;
        return (async function* () {
          await new Promise(r => setTimeout(r, 80));
          yield {
            type: 'tool_use' as const,
            tool: { id: `tc_${callCount}`, name: 'playwright_snapshot', input: {} },
          };
        })();
      }),
    } as any;

    const mcpManager = createMockMCPManager();
    const memory = createMockMemory();
    const callbacks = createCallbacks();

    const loop = new AgentLoop(provider, mcpManager, memory, {
      maxIterations: 30,
      model: 'test-model',
      providerName: 'test',
    });

    // Stop after 200ms (should interrupt during 2nd or 3rd iteration)
    const stopTimer = setTimeout(() => loop.stop(), 200);
    await loop.execute('test', callbacks);
    clearTimeout(stopTimer);

    expect(callbacks.completions[0].aborted).toBe(true);
    expect(callbacks.completions[0].success).toBe(false);
    // Should have stopped before completing all iterations
    expect(callbacks.toolCalls.length).toBeLessThan(5);
  });
});

describe('AgentLoop - tool result handling', () => {
  it('should handle tool errors gracefully', async () => {
    const provider = createMockProvider([
      [
        {
          type: 'tool_use',
          tool: { id: 'tc_1', name: 'playwright_click', input: { ref: '999' } },
        },
      ],
      [
        { type: 'text', content: '操作失败了，任务完成了' },
      ],
    ]);

    const mcpManager = createMockMCPManager({
      playwright_click: { content: [{ type: 'text', text: 'Element not found' }], isError: true },
    });
    const memory = createMockMemory();
    const callbacks = createCallbacks();

    const loop = new AgentLoop(provider, mcpManager, memory, {
      maxIterations: 10,
      model: 'test-model',
      providerName: 'test',
    });

    await loop.execute('点击按钮', callbacks);

    // Should have received the error result
    expect(callbacks.toolResults[0].isError).toBe(true);
    expect(callbacks.toolResults[0].result).toContain('Element not found');

    // Task should still complete (not crash)
    expect(callbacks.completions.length).toBe(1);
  });

  it('should handle MCP tool call exceptions', async () => {
    const mcpManager = createMockMCPManager();
    mcpManager.callTool = vi.fn(async () => {
      throw new Error('Connection lost');
    });

    const provider = createMockProvider([
      [
        {
          type: 'tool_use',
          tool: { id: 'tc_1', name: 'playwright_navigate', input: { url: 'https://example.com' } },
        },
      ],
      [
        { type: 'text', content: '完成了' },
      ],
    ]);

    const memory = createMockMemory();
    const callbacks = createCallbacks();

    const loop = new AgentLoop(provider, mcpManager, memory, {
      maxIterations: 10,
      model: 'test-model',
      providerName: 'test',
    });

    await loop.execute('test', callbacks);

    // Tool error should be captured
    expect(callbacks.toolResults[0].isError).toBe(true);
    expect(callbacks.toolResults[0].result).toContain('Connection lost');
  });
});

describe('AgentLoop - LLM error handling', () => {
  it('should handle LLM stream errors', async () => {
    const provider = createMockProvider([
      [
        { type: 'error', error: 'Internal server error' },
      ],
    ]);

    const mcpManager = createMockMCPManager();
    const memory = createMockMemory();
    const callbacks = createCallbacks();

    const loop = new AgentLoop(provider, mcpManager, memory, {
      maxIterations: 10,
      model: 'test-model',
      providerName: 'test',
    });

    await loop.execute('test', callbacks);

    expect(callbacks.errors.length).toBeGreaterThan(0);
    expect(callbacks.errors[0]).toContain('Internal server error');
  });
});
