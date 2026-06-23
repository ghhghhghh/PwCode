#!/usr/bin/env node

/**
 * PwCode CLI 入口
 * 
 */

import { Command } from 'commander';
import { chatCommand } from './commands/chat.js';
import { loadConfig } from './config/loader.js';
import { setLogLevel, LogLevel } from './utils/logger.js';
import { loadFlow, listFlows, deleteFlow, renameFlow, generatePlaywrightScript } from './flows/manager.js';
import { MCPManager } from './mcp/manager.js';
import { getConfigLoader } from './config/loader.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const program = new Command();

program
  .name('pwcode')
  .description('AI 浏览器自动化 CLI 工具')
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
    const REPLAY_SKIP = new Set(['todo_write', 'todo_read', 'playwright_visible_html', 'playwright_snapshot', 'playwright_visible_text', 'write_file']);
    const replaySteps = flow.steps.filter(s => !REPLAY_SKIP.has(s.tool));
    const mcpManager = new MCPManager(config);
    try {
      await mcpManager.startAll();
    } catch (error) {
      console.error('[PwCode] MCP 服务器启动失败:', error);
      process.exit(1);
    }
    let ok = 0, fail = 0;
    for (let i = 0; i < replaySteps.length; i++) {
      const step = replaySteps[i];
      try {
        let brief = '';

        if (step.tool === 'assert_visible') {
          const result = await mcpManager.callTool('playwright_evaluate', {
            script: `(() => { const el = document.querySelector(${JSON.stringify(step.args.selector)}); return el ? (el.offsetParent !== null ? 'visible' : 'hidden') : 'not_found'; })()`
          });
          const text = result?.content?.[0]?.text || '';
          if (text.includes('visible')) {
            brief = `✓ ${step.args.selector} 可见`;
          } else {
            brief = `✗ ${step.args.selector} 不可见`;
            fail++;
            console.log(`  [${i + 1}/${replaySteps.length}] ${step.tool} -> ${brief}`);
            continue;
          }
        } else if (step.tool === 'assert_text') {
          const script = step.args.selector
            ? `(() => { const el = document.querySelector(${JSON.stringify(step.args.selector)}); return el ? el.textContent : ''; })()`
            : `(() => document.body.innerText)`;
          const result = await mcpManager.callTool('playwright_evaluate', { script });
          const pageText = result?.content?.[0]?.text || '';
          const found = pageText.includes(step.args.expected);
          const inverted = step.args.invert;
          if (found !== inverted) {
            brief = `✓ ${inverted ? '不包含' : '包含'} "${step.args.expected}"`;
          } else {
            brief = `✗ ${inverted ? '不应包含但包含' : '未找到'} "${step.args.expected}"`;
            fail++;
            console.log(`  [${i + 1}/${replaySteps.length}] ${step.tool} -> ${brief}`);
            continue;
          }
        } else {
          const result = await mcpManager.callTool(step.tool, step.args);
          if (result?.content && Array.isArray(result.content)) {
            brief = result.content.filter((r: any) => r.type === 'text').map((r: any) => r.text).join('\n');
          }
          brief = brief.length > 80 ? brief.slice(0, 80) + '...' : brief;
        }

        console.log(`  [${i + 1}/${replaySteps.length}] ${step.tool} -> ${brief}`);
        ok++;
      } catch (e: any) {
        console.error(`  [${i + 1}/${replaySteps.length}] ${step.tool} -> [错误] ${e.message}`);
        fail++;
        break;
      }
    }
    console.log(`[PwCode] 回放完成: ${ok} 成功${fail > 0 ? `, ${fail} 失败` : ''}`);
    await mcpManager.stopAll();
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
    const config = loadConfig();
    const op = action || 'list';
    switch (op) {
      case 'list':
      case 'ls':
        if (config.mcp_servers.length === 0) {
          console.log('[PwCode] 没有配置额外的 MCP 服务器。使用 `pwcode mcp add <entry>` 添加。');
        } else {
          console.log(`[PwCode] 已配置的 MCP 服务器 (${config.mcp_servers.length}):`);
          for (const s of config.mcp_servers) {
            console.log(`  - ${s}`);
          }
        }
        break;
      case 'add':
        if (!name) { console.error('[PwCode] 用法: pwcode mcp add <服务器入口路径>'); process.exit(1); }
        config.mcp_servers.push(name);
        getConfigLoader().save(config);
        console.log(`[PwCode] 已添加: ${name}`);
        break;
      case 'remove':
      case 'rm':
        if (!name) { console.error('[PwCode] 用法: pwcode mcp remove <名称或路径>'); process.exit(1); }
        const idx = config.mcp_servers.indexOf(name);
        if (idx === -1) { console.error(`[PwCode] 未找到: ${name}`); process.exit(1); }
        config.mcp_servers.splice(idx, 1);
        getConfigLoader().save(config);
        console.log(`[PwCode] 已移除: ${name}`);
        break;
      default:
        console.error('[PwCode] 未知操作。可用: list, add, remove');
        process.exit(1);
    }
  });

// 解析命令行参数（chat 是 isDefault，无参数时自动触发 action）
program.parse();
