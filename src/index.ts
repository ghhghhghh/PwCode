#!/usr/bin/env node

/**
 * PwCode CLI 入口
 * 像 Claude Code 一样操控浏览器
 */

import { Command } from 'commander';
import { chatCommand } from './commands/chat.js';
import { loadConfig } from './config/loader.js';
import { setLogLevel, LogLevel } from './utils/logger.js';

const program = new Command();

program
  .name('pwcode')
  .description('AI 浏览器自动化 CLI 工具 - 像 Claude Code 一样操控浏览器')
  .version('1.0.0');

// 全局选项
program
  .option('--config <path>', '指定配置文件路径')
  .option('--model <id>', '临时覆盖默认模型')
  .option('--provider <name>', '临时切换 LLM 提供商')
  .option('--headless', '浏览器无头模式')
  .option('--verbose', '详细日志')
  .hook('preAction', (thisCommand) => {
    const opts = thisCommand.opts();
    if (opts.verbose) {
      setLogLevel(LogLevel.DEBUG);
    }
  });

// chat 子命令（默认）
program
  .command('chat', { isDefault: true })
  .description('启动交互式 TUI 会话')
  .argument('[input]', '直接执行的任务')
  .action(async (input?: string) => {
    const opts = program.opts();
    await chatCommand(input, {
      config: opts.config,
      model: opts.model,
      provider: opts.provider,
      headless: opts.headless,
      verbose: opts.verbose,
    });
  });

// replay 子命令
program
  .command('replay')
  .description('回放已保存的流程')
  .argument('<flow-name>', '流程名称')
  .option('--var <key=value...>', '传入变量')
  .action(async (flowName: string, options: any) => {
    console.log(`[PwCode] 回放流程: ${flowName}`);
    // TODO: 实现回放功能
  });

// export 子命令
program
  .command('export')
  .description('导出流程为 Playwright 脚本')
  .argument('<flow-name>', '流程名称')
  .option('--lang <lang>', '脚本语言 (ts|py)', 'ts')
  .option('--output <path>', '输出路径')
  .action(async (flowName: string, options: any) => {
    console.log(`[PwCode] 导出流程: ${flowName}`);
    // TODO: 实现导出功能
  });

// flows 子命令
program
  .command('flows')
  .description('管理本地流程文件')
  .argument('[action]', '操作 (list|show|delete|rename)')
  .argument('[name]', '流程名称')
  .action(async (action?: string, name?: string) => {
    console.log('[PwCode] 流程管理');
    // TODO: 实现流程管理
  });

// init 子命令
program
  .command('init')
  .description('初始化用户目录和配置')
  .action(async () => {
    console.log('[PwCode] 初始化配置...');
    const config = loadConfig();
    console.log('[PwCode] 配置已初始化: ~/.pwcode/config.yaml');
  });

// mcp 子命令
program
  .command('mcp')
  .description('管理额外的 MCP 服务器')
  .argument('[action]', '操作 (list|add|remove)')
  .argument('[name]', '服务器名称')
  .action(async (action?: string, name?: string) => {
    console.log('[PwCode] MCP 管理');
    // TODO: 实现 MCP 管理
  });

// 解析命令行参数
program.parse();

// 如果没有参数，启动 chat
if (!process.argv.slice(2).length) {
  chatCommand(undefined, {
    config: program.opts().config,
    model: program.opts().model,
    provider: program.opts().provider,
    headless: program.opts().headless,
    verbose: program.opts().verbose,
  });
}
