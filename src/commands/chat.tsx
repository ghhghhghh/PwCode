/**
 * chat 子命令 - 核心交互对话
 * 使用 AgentLoop 驱动，不再内联 ReAct 循环
 */

import React from 'react';
import { render } from 'ink';
import { App } from '../app.js';
import { loadConfig } from '../config/loader.js';
import { MCPManager } from '../mcp/manager.js';
import { MemoryManager } from '../memory/manager.js';
import { createLLMProvider } from '../agent/llm-provider.js';
import { AgentLoop, type AgentCompletionSummary } from '../agent/loop.js';

export interface ChatOptions {
  config?: string;
  model?: string;
  provider?: string;
  headless?: boolean;
  verbose?: boolean;
}

export async function chatCommand(input?: string, options: ChatOptions = {}): Promise<void> {
  // 加载配置
  const config = loadConfig(options.config);

  // 应用命令行选项
  if (options.model) {
    config.model.default = options.model;
  }
  if (options.provider) {
    config.model.provider = options.provider;
  }
  if (options.headless) {
    config.browser.headless = true;
  }

  // 创建 MCP 管理器
  const mcpManager = new MCPManager(config);

  // 创建记忆管理器
  const memoryManager = new MemoryManager(config);

  // 启动 MCP 服务器
  try {
    await mcpManager.startAll();
  } catch (error) {
    console.error('[PwCode] MCP 服务器启动失败:', error);
  }

  // 如果有直接输入，执行后退出
  if (input) {
    await executeDirect(input, config, mcpManager, memoryManager);
    await mcpManager.stopAll();
    return;
  }

  // 启动 TUI 交互界面
  const { waitUntilExit } = render(
    <App
      config={config}
      mcpManager={mcpManager}
      memoryManager={memoryManager}
    />,
    { exitOnCtrlC: false }
  );

  await waitUntilExit();

  // 清理
  await mcpManager.stopAll();
}

/**
 * 直接执行模式（非 TUI）
 * 使用 AgentLoop，通过 callbacks 输出到 console
 */
async function executeDirect(
  input: string,
  config: any,
  mcpManager: MCPManager,
  memoryManager: MemoryManager,
): Promise<void> {
  // 创建 LLM Provider
  const provider = await createLLMProvider(config.model.provider, {
    api_key: config.model.providers[config.model.provider]?.api_key,
    base_url: config.model.providers[config.model.provider]?.base_url || '',
    model: config.model.default,
  });

  const agent = new AgentLoop(provider, mcpManager, memoryManager, {
    maxIterations: 20,
    autoPlan: true,
    model: config.model.default,
    providerName: config.model.provider,
  });

  console.log(`> You`);
  console.log(`  ${input}`);
  console.log('');

  let currentText = '';

  await agent.execute(input, {
    onText: (text: string) => {
      currentText += text;
      process.stdout.write(text);
    },

    onToolCall: (name: string, toolInput: Record<string, any>) => {
      if (currentText) {
        process.stdout.write('\n');
        currentText = '';
      }
      // 简洁参数显示：优先展示 url、value、ref
      let argsStr = '';
      if (toolInput.url) argsStr = String(toolInput.url);
      else if (toolInput.value && toolInput.ref) argsStr = `#${toolInput.ref} "${String(toolInput.value).slice(0, 20)}"`;
      else if (toolInput.value) argsStr = `"${String(toolInput.value).slice(0, 30)}"`;
      else if (toolInput.ref) argsStr = `#${toolInput.ref}`;
      else argsStr = Object.entries(toolInput).map(([k, v]) => `${k}=${typeof v === 'string' ? v.slice(0, 30) : JSON.stringify(v).slice(0, 30)}`).join(', ');
      console.log(`\n* ${name}(${argsStr})`);
    },

    onToolResult: (name: string, result: string, isError: boolean) => {
      if (name.includes('snapshot') || name.includes('visible_html') || name.includes('visible_text')) {
        if (isError) {
          console.log(`  !! ${name}: 失败`);
        } else {
          const firstLine = result.split('\n')[0].slice(0, 60);
          console.log(`  -> ${name}: ${firstLine}`);
        }
        return;
      }
      if (isError) {
        console.log(`  !! ${result.slice(0, 100)}`);
        return;
      }
      const display = result.length > 80 ? result.slice(0, 80) + '...' : result;
      console.log(`  -> ${display}`);
    },

    onPlanUpdate: (items) => {
      console.log('\n[计划]');
      for (const item of items) {
        const mark = item.status === 'completed' ? '[x]' : item.status === 'in_progress' ? '[>]' : '[ ]';
        console.log(`  ${mark} ${item.description}`);
      }
      console.log('');
    },

    onError: (error: string) => {
      console.error(`\n[错误] ${error}`);
    },

    onComplete: (summary: AgentCompletionSummary) => {
      const duration = (summary.totalDuration / 1000).toFixed(1);
      console.log(`\n---`);
      if (summary.aborted) {
        console.log(`中断 (${duration}s)`);
      } else {
        console.log(`完成 (${duration}s, ${summary.totalToolCalls} 工具调用)`);
      }
    },
  });
}
