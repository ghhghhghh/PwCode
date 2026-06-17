#!/usr/bin/env node

/**
 * PwCode CLI 入口
 * 像 Claude Code 一样操控浏览器
 */

import { Command } from 'commander';
import { chatCommand } from './commands/chat.js';
import { loadConfig } from './config/loader.js';
import { setLogLevel, LogLevel } from './utils/logger.js';
import { loadFlow, listFlows, deleteFlow, renameFlow, generatePlaywrightScript } from './flows/manager.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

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
    const config = loadConfig();
    const flow = loadFlow(config.recording.storage_path, flowName);
    if (!flow) {
      console.error(`[PwCode] 流程 "${flowName}" 不存在。用 pwcode flows list 查看可用流程。`);
      process.exit(1);
    }
    console.log(`[PwCode] 回放流程: ${flow.name} (${flow.steps.length} 步)`);
    console.log(`[PwCode] 提示: CLI 回放需要 MCP 连接。建议在 TUI 中使用 /replay 命令。`);
    for (let i = 0; i < flow.steps.length; i++) {
      const step = flow.steps[i];
      console.log(`  [${i + 1}/${flow.steps.length}] ${step.tool}(${JSON.stringify(step.args).slice(0, 60)})`);
    }
  });

// export 子命令
program
  .command('export')
  .description('导出流程为 Playwright 脚本')
  .argument('<flow-name>', '流程名称')
  .option('--lang <lang>', '脚本语言 (ts|py)', 'ts')
  .option('--output <path>', '输出路径')
  .action(async (flowName: string, options: any) => {
    const config = loadConfig();
    const flow = loadFlow(config.recording.storage_path, flowName);
    if (!flow) {
      console.error(`[PwCode] 流程 "${flowName}" 不存在`);
      process.exit(1);
    }
    const lang = options.lang || 'ts';
    const code = generatePlaywrightScript(flow, lang);
    const ext = lang === 'py' ? 'py' : 'ts';
    const outputPath = options.output || `${flowName}.${ext}`;
    try {
      writeFileSync(outputPath, code, 'utf-8');
      console.log(`[PwCode] 已导出: ${outputPath} (${flow.steps.length} 步, ${lang})`);
    } catch (e: any) {
      console.error(`[PwCode] 导出失败: ${e.message}`);
      process.exit(1);
    }
  });

// flows 子命令
program
  .command('flows')
  .description('管理本地流程文件')
  .argument('[action]', '操作 (list|show|delete|rename)')
  .argument('[name]', '流程名称')
  .argument('[new-name]', '新名称（仅 rename 使用）')
  .action(async (action?: string, name?: string, newName?: string) => {
    const config = loadConfig();
    const storagePath = config.recording.storage_path;
    const op = action || 'list';

    switch (op) {
      case 'list':
      case 'ls': {
        const flows = listFlows(storagePath);
        if (flows.length === 0) {
          console.log('[PwCode] 没有已保存的流程。在 TUI 中用 /save <名称> 保存。');
        } else {
          console.log(`[PwCode] 已保存的流程 (${flows.length}):`);
          for (const f of flows) {
            console.log(`  ${f.name}  (${f.steps.length} 步, ${f.created?.slice(0, 10) || 'unknown'})`);
          }
        }
        break;
      }

      case 'show': {
        if (!name) { console.error('[PwCode] 用法: pwcode flows show <名称>'); process.exit(1); }
        const flow = loadFlow(storagePath, name);
        if (!flow) { console.error(`[PwCode] 流程 "${name}" 不存在`); process.exit(1); }
        console.log(`流程: ${flow.name}`);
        console.log(`创建: ${flow.created}`);
        console.log(`步骤 (${flow.steps.length}):`);
        flow.steps.forEach((s, i) => {
          console.log(`  ${i + 1}. ${s.tool}(${JSON.stringify(s.args).slice(0, 60)})`);
        });
        break;
      }

      case 'delete':
      case 'rm': {
        if (!name) { console.error('[PwCode] 用法: pwcode flows delete <名称>'); process.exit(1); }
        if (deleteFlow(storagePath, name)) {
          console.log(`[PwCode] 已删除: ${name}`);
        } else {
          console.error(`[PwCode] 流程 "${name}" 不存在`);
          process.exit(1);
        }
        break;
      }

      case 'rename':
      case 'mv': {
        if (!name || !newName) { console.error('[PwCode] 用法: pwcode flows rename <旧名> <新名>'); process.exit(1); }
        if (renameFlow(storagePath, name, newName)) {
          console.log(`[PwCode] 已重命名: ${name} -> ${newName}`);
        } else {
          console.error(`[PwCode] 重命名失败（旧名不存在或新名已存在）`);
          process.exit(1);
        }
        break;
      }

      default:
        console.error(`[PwCode] 未知操作: ${op}。可用: list, show, delete, rename`);
        process.exit(1);
    }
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
