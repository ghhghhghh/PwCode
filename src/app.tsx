import React, { useState, useCallback, useRef, useEffect } from 'react';
import { Box, Text, useApp, useInput } from 'ink';
import { theme } from './ui/theme.js';
import { InputBox } from './ui/components/InputBox.js';
import { ModelManager } from './ui/components/ModelManager.js';
import { SelectMenu, type SelectMenuItem } from './ui/components/SelectMenu.js';
import { CommandPalette, getDefaultCommands, type Command } from './ui/components/CommandPalette.js';
import { SLASH_COMMANDS } from './ui/components/SlashMenu.js';
import type { PwCodeConfig } from './config/defaults.js';
import type { MCPManager } from './mcp/manager.js';
import type { MemoryManager } from './memory/manager.js';
import { createLLMProvider, type LLMProvider, type Tool } from './agent/llm-provider.js';
import { AgentLoop } from './agent/loop.js';
import type { AgentCallbacks, AgentCompletionSummary } from './agent/loop.js';
import { getConfigLoader } from './config/loader.js';
import { parseSnapshotRefs, generatePlaywrightScript, parseScriptError, type FlowStep, type Flow, type FlowElementInfo } from './flows/manager.js';
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';

interface AppProps {
  config: PwCodeConfig;
  mcpManager: MCPManager;
  memoryManager: MemoryManager;
}

interface ChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: number;
}

// ─── 流程存储 ─────

function getFlowsDir(config: PwCodeConfig): string {
  return config.recording.storage_path.replace('~', homedir());
}

function saveFlowToDisk(config: PwCodeConfig, flow: Flow): void {
  const dir = getFlowsDir(config);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${flow.name}.json`), JSON.stringify(flow, null, 2), 'utf-8');
}

function loadFlowFromDisk(config: PwCodeConfig, name: string): Flow | null {
  const path = join(getFlowsDir(config), `${name}.json`);
  if (!existsSync(path)) return null;
  try { return JSON.parse(readFileSync(path, 'utf-8')); } catch { return null; }
}

function listFlowsFromDisk(config: PwCodeConfig): string[] {
  const dir = getFlowsDir(config);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(f => f.endsWith('.json')).map(f => f.replace('.json', ''));
}

function deleteFlowFromDisk(config: PwCodeConfig, name: string): boolean {
  const path = join(getFlowsDir(config), `${name}.json`);
  if (!existsSync(path)) return false;
  try { unlinkSync(path); return true; } catch { return false; }
}

// ─── 会话存储 ──────

function getSessionDir(): string {
  return join(homedir(), '.pwcode', 'sessions');
}

const AUTO_SESSION_NAME = '_current';

function saveSessionToDisk(name: string, messages: ChatMessage[]): void {
  const dir = getSessionDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.json`), JSON.stringify(messages, null, 2), 'utf-8');
}

function loadSessionFromDisk(name: string): ChatMessage[] | null {
  const path = join(getSessionDir(), `${name}.json`);
  if (!existsSync(path)) return null;
  try { return JSON.parse(readFileSync(path, 'utf-8')); } catch { return null; }
}

function listSessionsFromDisk(): string[] {
  const dir = getSessionDir();
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(f => f.endsWith('.json')).map(f => f.replace('.json', ''));
}

/** 自动保存当前会话到 _current.json */
function autoSaveSession(messages: ChatMessage[]): void {
  try { saveSessionToDisk(AUTO_SESSION_NAME, messages); } catch (e) {
    console.error('[App] 自动保存会话失败:', e);
  }
}

/** 启动时恢复上次会话 */
function autoRestoreSession(): ChatMessage[] {
  const messages = loadSessionFromDisk(AUTO_SESSION_NAME);
  return messages || [];
}

// ─── 稳定选择器提取 ────

/** 从 MCP 工具结果文本中提取稳定选择器（替代动态 ID） */
function extractStableSelector(result: string): string | null {
  const fillMatch = result.match(/^Filled\s+(.+?)\s+with:/);
  if (fillMatch) return fillMatch[1].trim();
  const clickMatch = result.match(/^Clicked element:\s*(.+)/);
  if (clickMatch) return clickMatch[1].trim();
  const typeMatch = result.match(/^Typed\s+".*?"\s+into\s+(.+)/);
  if (typeMatch) return typeMatch[1].trim();
  return null;
}

/** 从选择器字符串中提取元素属性（用于导出脚本的稳定定位器） */
function extractElementInfo(selector: string): FlowElementInfo | undefined {
  const info: FlowElementInfo = {};
  const tagMatch = selector.match(/^(\w+)/);
  if (tagMatch) info.tag = tagMatch[1];
  const phMatch = selector.match(/\[placeholder="([^"]+)"\]/);
  if (phMatch) info.placeholder = phMatch[1];
  const textMatch = selector.match(/\[text="([^"]+)"\]/);
  if (textMatch) info.text = textMatch[1];
  const roleTextMatch = selector.match(/^(\w+):has-text\("(.+?)"\)$/);
  if (roleTextMatch) { info.role = roleTextMatch[1]; info.name = roleTextMatch[2]; }
  return Object.keys(info).length > 0 ? info : undefined;
}

// ─── App 组件 ────

export function App({ config, mcpManager, memoryManager }: AppProps) {
  const { exit } = useApp();
  const [msgList, setMsgList] = useState<ChatMessage[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [action, setAction] = useState('');
  const [scroll, setScroll] = useState(0);
  const [steps, setSteps] = useState(0);
  const [totalToolCalls, setTotalToolCalls] = useState(0);

  // 通用选择菜单状态（用于 /model, /replay, /export, /flows, /load-session 等）
  const [selectMenu, setSelectMenu] = useState<{
    visible: boolean;
    title: string;
    items: SelectMenuItem[];
    onSelect: (item: SelectMenuItem) => void;
  }>({ visible: false, title: '', items: [], onSelect: () => {} });

  const closeSelectMenu = useCallback(() => {
    setSelectMenu(prev => ({ ...prev, visible: false }));
  }, []);

  const openPicker = useCallback((title: string, items: SelectMenuItem[], onSelect: (item: SelectMenuItem) => void) => {
    setSelectMenu({ visible: true, title, items, onSelect });
  }, []);

  // ModelManager 状态
  const [showModelManager, setShowModelManager] = useState(false);

  // CommandPalette 状态（Ctrl+K 触发）
  const [paletteVisible, setPaletteVisible] = useState(false);
  const [paletteFilter, setPaletteFilter] = useState('');

  const paletteCommands: Command[] = getDefaultCommands();

  const historyRef = useRef<ChatMessage[]>([]);
  const llmRef = useRef<LLMProvider | null>(null);
  const toolsRef = useRef<Tool[]>([]);
  const abortRef = useRef(false);
  const agentRef = useRef<AgentLoop | null>(null);
  const toolCallStack = useRef<FlowStep[]>([]);     // 当前任务的工具调用栈（用于 /save 和 /undo）
  const actionUndoStack = useRef<FlowStep[]>([]);    // 可撤销的操作栈
  const snapshotRefMap = useRef<Map<string, FlowElementInfo>>(new Map()); // snapshot ref → 元素信息缓存

  useEffect(() => { initLLM(); loadTools(); }, []);

  // 每次消息变化时自动保存会话
  useEffect(() => {
    if (historyRef.current.length > 0) {
      autoSaveSession(historyRef.current);
    }
  }, [msgList]);

  const initLLM = useCallback(async () => {
    try {
      const provider = await createLLMProvider(config.model.provider, {
        api_key: config.model.providers[config.model.provider]?.api_key,
        base_url: config.model.providers[config.model.provider]?.base_url || '',
        model: config.model.default,
      });
      llmRef.current = provider;
    } catch (e: any) {
      addMsg({ role: 'system', content: `初始化失败: ${e.message}` });
    }
  }, [config]);

  const loadTools = useCallback(async () => {
    try {
      const mcpTools = mcpManager.getAllTools();
      toolsRef.current = mcpTools.map((t: any) => ({
        name: t.name,
        description: t.description || '',
        input_schema: {
          type: 'object' as const,
          properties: t.inputSchema?.properties || {},
          required: t.inputSchema?.required || [],
        },
      }));
    } catch (e) {
      console.error('[App] 加载工具列表失败:', e);
    }
  }, [mcpManager]);

  const addMsg = useCallback((msg: Omit<ChatMessage, 'timestamp'>) => {
    const withTs = { ...msg, timestamp: Date.now() };
    historyRef.current.push(withTs);
    setMsgList([...historyRef.current]);
    setScroll(0);
  }, []);

  // ─── ReAct 循环 ────

  const handleInput = useCallback(async (input: string) => {
    if (!llmRef.current) {
      addMsg({ role: 'system', content: '未配置模型，运行 /model 添加' });
      return;
    }

    setStreaming(true);
    setSteps(0);
    abortRef.current = false;
    toolCallStack.current = [];
    addMsg({ role: 'user', content: input });

    let currentSteps = 0;
    let textBuffer = '';

    const callbacks: AgentCallbacks = {
      onText: (text: string) => {
        textBuffer += text;
      },
      onToolCall: (name: string, toolInput: Record<string, any>) => {
        if (textBuffer.trim()) {
          addMsg({ role: 'assistant', content: textBuffer.trim() });
          textBuffer = '';
        }
        currentSteps++;
        setSteps(currentSteps);
        setAction(`${name}...`);
        // 记录到工具调用栈（用于 /save 和 /undo），附带元素信息
        const step: FlowStep = { tool: name, args: { ...toolInput } };
        if (name.match(/click|fill|type/) && toolInput.ref) {
          const elem = snapshotRefMap.current.get(String(toolInput.ref));
          if (elem) step.element = elem;
        }
        // if_else: 把 condition/then/else 一并存入 FlowStep
        if (name === 'if_else') {
          step.condition = toolInput.condition;
          step.then = toolInput.then;
          step.else = toolInput.else;
        }
        toolCallStack.current.push(step);
        actionUndoStack.current.push(step);
      },
      onToolResult: (name: string, result: string, isError: boolean) => {
        const prefix = isError ? '  [错误]' : '';
        addMsg({ role: 'system', content: `* ${name} ->${prefix} ${result}` });
        setAction('思考中...');
      },
      onToolResultRaw: (name: string, resultText: string, isError: boolean) => {
        // 解析 snapshot 结果，缓存 ref → 元素信息映射
        if (!isError && (name.includes('snapshot') || name.includes('visible_text'))) {
          const refs = parseSnapshotRefs(resultText);
          if (refs.size > 0) {
            snapshotRefMap.current = refs;
          }
        }

        // 核心修复：从 MCP 结果文本中提取稳定选择器，替换动态 ID
        // MCP 返回类似 "Filled input[placeholder=\"...\"] with: value" 的文本
        if (!isError && name.match(/click|fill|type/)) {
          const lastStep = toolCallStack.current[toolCallStack.current.length - 1];
          if (lastStep && lastStep.tool === name) {
            const stableSelector = extractStableSelector(resultText);
            if (stableSelector) {
              lastStep.args.selector = stableSelector;
              const elemInfo = extractElementInfo(stableSelector);
              if (elemInfo && !lastStep.element) {
                lastStep.element = elemInfo;
              }
            }
          }
        }
      },
      onPlanUpdate: (items) => {
        const planLines = items.map(t => {
          const mark = t.status === 'completed' ? '[x]' : t.status === 'in_progress' ? '[>]' : '[ ]';
          return `  ${mark} ${t.description}`;
        });
        addMsg({ role: 'system', content: '[计划]\n' + planLines.join('\n') });
      },
      onError: (error: string) => {
        addMsg({ role: 'system', content: `[错误] ${error}` });
      },
      onComplete: (summary: AgentCompletionSummary) => {
        if (textBuffer.trim()) {
          addMsg({ role: 'assistant', content: textBuffer.trim() });
          textBuffer = '';
        }
        const duration = (summary.totalDuration / 1000).toFixed(1);
        setAction('');
        setStreaming(false);
        setTotalToolCalls(prev => prev + summary.totalToolCalls);
        if (summary.aborted) {
          addMsg({ role: 'system', content: `中断 (${duration}s)` });
        } else {
          addMsg({ role: 'system', content: `完成 (${duration}s, ${summary.totalToolCalls} 工具调用)` });
        }
      },
    };

    const agent = new AgentLoop(llmRef.current, mcpManager, memoryManager, {
      maxIterations: 30,
      model: config.model.default,
      providerName: config.model.provider,
    });
    agentRef.current = agent;

    await agent.execute(input, callbacks);
  }, [config, addMsg, mcpManager, memoryManager]);

  // ─── 斜杠命令辅助函数 ──────

  const doShowPage = useCallback(async (mode: string) => {
    if (streaming) { addMsg({ role: 'system', content: '执行中，请稍后' }); return; }
    addMsg({ role: 'system', content: `获取${mode === 'screenshot' ? '截图' : '快照'}...` });
    try {
      const toolName = mode === 'screenshot' ? 'playwright_screenshot' : 'playwright_snapshot';
      const result = await mcpManager.callTool(toolName, {});
      let text = '';
      if (result?.content && Array.isArray(result.content)) {
        text = result.content.filter((r: any) => r.type === 'text').map((r: any) => r.text).join('\n');
      } else {
        text = JSON.stringify(result);
      }
      addMsg({ role: 'system', content: text.length > 500 ? text.slice(0, 500) + '...' : text });
    } catch (e: any) {
      addMsg({ role: 'system', content: `获取失败: ${e.message}` });
    }
  }, [streaming, mcpManager, addMsg]);

  const flowActions = {
    replay: async (name: string) => {
      if (streaming) { addMsg({ role: 'system', content: '正在执行其他任务，请稍后' }); return; }
      const flow = loadFlowFromDisk(config, name);
      if (!flow) { addMsg({ role: 'system', content: `流程 "${name}" 不存在` }); return; }
      const REPLAY_SKIP = new Set(['todo_write', 'todo_read', 'playwright_visible_html', 'playwright_snapshot', 'playwright_visible_text', 'write_file']);
      const replaySteps = flow.steps.filter(s => !REPLAY_SKIP.has(s.tool));
      addMsg({ role: 'system', content: `开始回放 "${name}" (${replaySteps.length} 步)...` });
      setStreaming(true);
      let ok = 0, fail = 0;

      // 单步执行辅助函数（供 if_else 子步骤复用）
      const runStep = async (step: FlowStep, label: string): Promise<{ brief: string; success: boolean }> => {
        if (step.tool === 'assert_visible') {
          const result = await mcpManager.callTool('playwright_evaluate', {
            script: `(() => { const el = document.querySelector(${JSON.stringify(step.args.selector)}); return el ? (el.offsetParent !== null ? 'visible' : 'hidden') : 'not_found'; })()`
          });
          const text = result?.content?.[0]?.text || '';
          if (text.includes('visible')) return { brief: `✓ ${step.args.selector} 可见`, success: true };
          return { brief: `✗ ${step.args.selector} 不可见`, success: false };
        } else if (step.tool === 'assert_text') {
          const script = step.args.selector
            ? `(() => { const el = document.querySelector(${JSON.stringify(step.args.selector)}); return el ? el.textContent : ''; })()`
            : `(() => document.body.innerText)`;
          const result = await mcpManager.callTool('playwright_evaluate', { script });
          const pageText = result?.content?.[0]?.text || '';
          const found = pageText.includes(step.args.expected);
          const inverted = step.args.invert;
          if (found !== inverted) return { brief: `✓ ${inverted ? '不包含' : '包含'} "${step.args.expected}"`, success: true };
          return { brief: `✗ ${inverted ? '不应包含但包含' : '未找到'} "${step.args.expected}"`, success: false };
        } else if (step.tool === 'if_else' && step.condition) {
          // 回放 if_else: 求值条件，选分支，顺序回放子步骤
          let condResult = false;
          if (step.condition.type === 'visible') {
            const sel = step.condition.selector || '';
            const result = await mcpManager.callTool('playwright_evaluate', {
              script: `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return 'not_found'; return el.offsetParent !== null ? 'visible' : 'hidden'; })()`
            });
            condResult = (result?.content?.[0]?.text || '').includes('visible');
          } else {
            const sel = step.condition.selector || '';
            const script = sel
              ? `(() => { const el = document.querySelector(${JSON.stringify(sel)}); return el ? el.textContent : ''; })()`
              : `(() => document.body.innerText)`;
            const result = await mcpManager.callTool('playwright_evaluate', { script });
            condResult = (result?.content?.[0]?.text || '').includes(step.condition.expected || '');
          }
          if (step.condition.invert) condResult = !condResult;
          const branch = condResult ? (step.then || []) : (step.else || []);
          const branchName = condResult ? 'then' : 'else';
          addMsg({ role: 'system', content: `  ${label} if_else (${branchName}): 条件=${condResult}, ${branch.length}步` });
          for (let j = 0; j < branch.length; j++) {
            const r = await runStep(branch[j], `${label}.${j + 1}`);
            addMsg({ role: 'system', content: `  ${label}.${j + 1} ${branch[j].tool} -> ${r.brief}` });
            if (!r.success) return { brief: `分支${branchName}第${j + 1}步失败`, success: false };
          }
          return { brief: `if_else (${branchName}) 完成`, success: true };
        } else {
          const result = await mcpManager.callTool(step.tool, step.args);
          let brief = '';
          if (result?.content && Array.isArray(result.content)) {
            brief = result.content.filter((r: any) => r.type === 'text').map((r: any) => r.text).join('\n');
          }
          return { brief: brief.length > 80 ? brief.slice(0, 80) + '...' : brief, success: true };
        }
      };

      for (let i = 0; i < replaySteps.length; i++) {
        const step = replaySteps[i];
        setAction(`回放 ${i + 1}/${replaySteps.length}: ${step.tool}`);
        try {
          const r = await runStep(step, `${i + 1}`);
          addMsg({ role: 'system', content: `  [${i + 1}] ${step.tool} -> ${r.brief}` });
          if (r.success) ok++; else { fail++; }
        } catch (e: any) {
          addMsg({ role: 'system', content: `  [${i + 1}] ${step.tool} -> [错误] ${e.message}` });
          fail++;
          break;
        }
      }
      setAction('');
      setStreaming(false);
      addMsg({ role: 'system', content: `回放完成: ${ok} 成功${fail > 0 ? `, ${fail} 失败` : ''}` });
    },

    export: async (name: string, lang: string) => {
      const flow = loadFlowFromDisk(config, name);
      if (!flow) { addMsg({ role: 'system', content: `流程 "${name}" 不存在` }); return; }

      setStreaming(true);
      setAction('回测中...');

      const ext = lang === 'py' ? 'py' : 'ts';
      const outPath = join(getFlowsDir(config), `${name}.${ext}`);
      const MAX_FIX_ATTEMPTS = 3;
      let currentCode = generatePlaywrightScript(flow, lang);

      // 写入初始脚本
      writeFileSync(outPath, currentCode, 'utf-8');

      for (let attempt = 0; attempt <= MAX_FIX_ATTEMPTS; attempt++) {
        setAction(`回测中... (${attempt + 1}/${MAX_FIX_ATTEMPTS + 1})`);

        try {
          const cmd = lang === 'py' ? `python "${outPath}"` : `npx tsx "${outPath}"`;
          execSync(cmd, { timeout: 60000, stdio: 'pipe', encoding: 'utf-8' });
          // 成功
          setAction('');
          setStreaming(false);
          addMsg({ role: 'system', content: `回测通过，脚本保存成功: ${outPath}` });
          return;
        } catch (runErr: any) {
          const stderr = runErr.stderr || runErr.message || '';

          // 最后一次尝试失败
          if (attempt >= MAX_FIX_ATTEMPTS) {
            setAction('');
            setStreaming(false);
            addMsg({ role: 'system', content: `回测 ${MAX_FIX_ATTEMPTS + 1} 次未通过，脚本已保存但存在问题:\n${stderr.slice(0, 300)}` });
            // 记录到记忆
            const parsed = parseScriptError(stderr);
            if (parsed) {
              const navStep = flow.steps.find(s => s.tool.includes('navigate') && s.args.url);
              const domain = navStep ? (() => { try { return new URL(navStep.args.url).hostname; } catch { return ''; } })() : '';
              memoryManager.recordSelectorFailure(parsed.selector, parsed.error, parsed.fix, domain || undefined);
            }
            return;
          }

          setAction(`AI 修复中... (${attempt + 1}/${MAX_FIX_ATTEMPTS})`);

          // 用 AI 修复脚本（利用当前上下文）
          if (!llmRef.current) {
            setAction('');
            setStreaming(false);
            addMsg({ role: 'system', content: '未配置 AI，无法自动修复，脚本已保存' });
            return;
          }

          try {
            const fixPrompt = `以下 Playwright ${lang} 脚本运行报错，请修复。只输出修复后的完整脚本代码，不要其他解释。

脚本:
${currentCode}

错误:
${stderr.slice(0, 500)}

要求:
1. 只输出代码，不要 markdown 代码块
2. 修复选择器问题（如 strict mode violation 加 .first()）
3. 修复超时问题（增加等待或检查元素可见性）
4. 保持原有业务逻辑不变`;

            let fixedCode = '';
            const fixStream = llmRef.current.createMessage({
              model: config.model.default,
              messages: [
                { role: 'system', content: '你是 Playwright 脚本修复专家。只输出修复后的完整 Python/TypeScript 脚本代码，不要任何解释。' },
                { role: 'user', content: fixPrompt },
              ],
              stream: true,
            });

            for await (const event of fixStream) {
              if (event.type === 'text') fixedCode += event.content || '';
            }

            // 清理代码（去掉 markdown 代码块标记）
            fixedCode = fixedCode.replace(/^```(?:python|typescript|py|ts)?\s*\n?/m, '').replace(/\n?```\s*$/m, '').trim();

            if (fixedCode && fixedCode.length > 50) {
              currentCode = fixedCode;
              writeFileSync(outPath, currentCode, 'utf-8');
            } else {
              // AI 没给出有效修复，跳过
              continue;
            }
          } catch (fixErr: any) {
            // AI 修复出错，跳过本次
            continue;
          }
        }
      }

      setAction('');
      setStreaming(false);
    },

    delete: (name: string) => {
      if (deleteFlowFromDisk(config, name)) {
        addMsg({ role: 'system', content: `已删除: ${name}` });
      } else {
        addMsg({ role: 'system', content: `流程 "${name}" 不存在` });
      }
    },

    show: (name: string) => {
      const f = loadFlowFromDisk(config, name);
      if (!f) { addMsg({ role: 'system', content: `流程 "${name}" 不存在` }); return; }
      const stepLines = f.steps.map((s, i) => `  ${i + 1}. ${s.tool}(${JSON.stringify(s.args).slice(0, 60)})`);
      addMsg({ role: 'system', content: `流程: ${f.name}\n${stepLines.join('\n')}` });
    },
  };

  // ─── 斜杠命令 ──────

  const handleSlash = useCallback(async (cmd: string) => {
    const parts = cmd.slice(1).split(/\s+/);
    const c = parts[0]?.toLowerCase();
    const args = parts.slice(1);

    switch (c) {
      // ── 已有命令 ──
      case 'model':
        if (args[0]) {
          config.model.default = args[0];
          addMsg({ role: 'system', content: `已切换: ${args[0]}` });
          await initLLM();
        } else {
          const items: SelectMenuItem[] = [];
          for (const [pk, pc] of Object.entries(config.model.providers)) {
            for (const m of pc.models) {
              const isCurrent = m === config.model.default && pk === config.model.provider;
              items.push({
                label: `${isCurrent ? '* ' : '  '}${m}  (${pk})`,
                value: `${pk}:${m}`,
                description: isCurrent ? '当前' : undefined,
              });
            }
          }
          if (items.length === 0) {
            addMsg({ role: 'system', content: '没有已配置的模型。使用 /manage 添加。' });
          } else {
            openPicker('选择模型', items, async (item) => {
              const [provider, model] = item.value.split(':');
              config.model.default = model;
              config.model.provider = provider;
              closeSelectMenu();
              try {
                llmRef.current = await createLLMProvider(provider, {
                  api_key: config.model.providers[provider]?.api_key,
                  base_url: config.model.providers[provider]?.base_url || '',
                  model,
                });
                addMsg({ role: 'system', content: `已切换: ${provider}/${model}` });
              } catch (e: any) {
                addMsg({ role: 'system', content: `切换失败: ${e.message}` });
              }
            });
          }
        }
        break;

      case 'help':
        addMsg({ role: 'system', content: [
          '可用命令:',
          '  /status              显示状态（模型、工具、URL、记忆）',
          '  /model [名称]        切换模型',
          '  /manage              模型管理（添加/删除/更新Key）',
          '  /config              重载配置',
          '  /show snapshot       获取页面快照',
          '  /show screenshot     截图',
          '  /save <名称>         保存上次任务为流程',
          '  /replay <名称>       回放流程（无需 LLM）',
          '  /export <名称> [ts|py]  导出流程为脚本',
          '  /flows [list|delete|show]  管理流程',
          '  /undo                撤销上一步操作',
          '  /pause               暂停执行',
          '  /resume              继续执行',
          '  /user <内容>         记录用户偏好',
          '  /env <内容>          记录环境信息',
          '  /remember            手动存入工作记忆',
          '  /save-session [名称] 保存对话会话',
          '  /load-session <名称> 加载会话',
          '  /init                重新初始化配置',
          '',
          '快捷键: Ctrl+K 命令面板 | Esc 中断 | PgUp/PgDn 滚动',
        ].join('\n') });
        break;

      case 'config':
        try {
          const loader = getConfigLoader();
          Object.assign(config, loader.load());
          await initLLM();
          loadTools();
          addMsg({ role: 'system', content: '配置已重载' });
        } catch (e: any) {
          addMsg({ role: 'system', content: `重载失败: ${e.message}` });
        }
        break;

      case 'status': {
        const ctx = memoryManager.getContext();
        const urlMatch = ctx.match(/current_url:\s*(.+)/);
        const url = urlMatch ? urlMatch[1].trim() : '无';
        const skills = memoryManager.listSkills();
        addMsg({ role: 'system', content: [
          `模型: ${config.model.provider}/${config.model.default}`,
          `工具: ${toolsRef.current.length} 个可用`,
          `累计调用: ${totalToolCalls} 次`,
          `当前URL: ${url}`,
          `技能: ${skills.length} 个 (${skills.join(', ') || '无'})`,
        ].join('\n') });
        break;
      }

      // ── 页面操作 ──
      case 'show': {
        const mode = args[0];
        if (!mode) {
          openPicker('查看页面', [
            { label: '快照 (snapshot)', value: 'snapshot', description: '获取页面可访问性树' },
            { label: '截图 (screenshot)', value: 'screenshot', description: '获取页面截图' },
          ], async (item) => {
            closeSelectMenu();
            await doShowPage(item.value);
          });
        } else {
          await doShowPage(mode);
        }
        break;
      }

      // ── 流程管理 ──
      case 'save': {
        const name = args[0];
        if (!name) { addMsg({ role: 'system', content: '用法: /save <流程名称>' }); break; }
        if (toolCallStack.current.length === 0) {
          addMsg({ role: 'system', content: '没有可保存的工具调用。先执行一个任务，然后用 /save 保存。' });
          break;
        }
        const flow: Flow = {
          name,
          description: `由 ${toolCallStack.current.length} 步组成`,
          steps: [...toolCallStack.current],
          created: new Date().toISOString(),
        };
        try {
          saveFlowToDisk(config, flow);
          addMsg({ role: 'system', content: `流程 "${name}" 已保存 (${flow.steps.length} 步)。\n用 /replay ${name} 回放，或 /export ${name} 导出脚本。` });
        } catch (e: any) {
          addMsg({ role: 'system', content: `保存失败: ${e.message}` });
        }
        break;
      }

      case 'replay': {
        const name = args[0];
        if (!name) {
          const names = listFlowsFromDisk(config);
          if (names.length === 0) {
            addMsg({ role: 'system', content: '没有已保存的流程。执行任务后用 /save <名称> 保存。' });
          } else {
            openPicker('选择要回放的流程', names.map(n => ({
              label: n,
              value: n,
              description: (() => { const f = loadFlowFromDisk(config, n); return f ? `${f.steps.length} 步` : ''; })(),
            })), async (item) => {
              closeSelectMenu();
              await flowActions.replay(item.value);
            });
          }
          break;
        }
        await flowActions.replay(name);
        break;
      }

      case 'export': {
        const rawName = args[0];
        if (!rawName) {
          const names = listFlowsFromDisk(config);
          if (names.length === 0) {
            addMsg({ role: 'system', content: '没有已保存的流程。先执行任务，然后用 /save <名称> 保存。' });
          } else {
            openPicker('选择要导出的流程', names.map(n => ({
              label: n,
              value: n,
              description: (() => { const f = loadFlowFromDisk(config, n); return f ? `${f.steps.length} 步` : ''; })(),
            })), (flowItem) => {
              openPicker(`导出 "${flowItem.value}" 的语言`, [
                { label: 'TypeScript (.ts)', value: 'ts' },
                { label: 'Python (.py)', value: 'py' },
              ], (langItem) => {
                closeSelectMenu();
                flowActions.export(flowItem.value, langItem.value);
              });
            });
          }
          break;
        }

        // 自动识别 .py/.ts 后缀
        let flowName = rawName;
        let lang = args[1] || 'ts';
        if (rawName.endsWith('.py')) { flowName = rawName.slice(0, -3); lang = 'py'; }
        else if (rawName.endsWith('.ts')) { flowName = rawName.slice(0, -3); lang = 'ts'; }

        flowActions.export(flowName, lang);
        break;
      }

      case 'flows': {
        const sub = args[0];
        const flowName = args[1];
        if (!sub) {
          // 无子命令 → 显示操作选择器
          openPicker('流程管理', [
            { label: '查看所有流程', value: 'list' },
            { label: '回放流程', value: 'replay' },
            { label: '导出流程', value: 'export' },
            { label: '查看流程详情', value: 'show' },
            { label: '删除流程', value: 'delete' },
          ], (item) => {
            closeSelectMenu();
            if (item.value === 'list') {
              const names = listFlowsFromDisk(config);
              if (names.length === 0) {
                addMsg({ role: 'system', content: '没有已保存的流程。执行任务后用 /save <名称> 保存。' });
              } else {
                const lines = names.map(n => {
                  const f = loadFlowFromDisk(config, n);
                  return f ? `  ${f.name}  (${f.steps.length} 步, ${f.created.slice(0, 10)})` : `  ${n}`;
                });
                addMsg({ role: 'system', content: `已保存的流程 (${names.length}):\n${lines.join('\n')}` });
              }
            } else if (item.value === 'replay' || item.value === 'export' || item.value === 'show' || item.value === 'delete') {
              const names = listFlowsFromDisk(config);
              if (names.length === 0) {
                addMsg({ role: 'system', content: '没有已保存的流程。' });
                return;
              }
              const actionLabel = item.value === 'replay' ? '回放' : item.value === 'export' ? '导出' : item.value === 'show' ? '查看' : '删除';
              openPicker(`选择要${actionLabel}的流程`, names.map(n => ({
                label: n,
                value: n,
                description: (() => { const f = loadFlowFromDisk(config, n); return f ? `${f.steps.length} 步` : ''; })(),
              })), async (flowItem) => {
                closeSelectMenu();
                if (item.value === 'replay') await flowActions.replay(flowItem.value);
                else if (item.value === 'export') {
                  openPicker(`导出 "${flowItem.value}" 的语言`, [
                    { label: 'TypeScript (.ts)', value: 'ts' },
                    { label: 'Python (.py)', value: 'py' },
                  ], (langItem) => {
                    closeSelectMenu();
                    flowActions.export(flowItem.value, langItem.value);
                  });
                } else if (item.value === 'show') flowActions.show(flowItem.value);
                else if (item.value === 'delete') flowActions.delete(flowItem.value);
              });
            }
          });
          break;
        }
        if (sub === 'list' || sub === 'ls') {
          const names = listFlowsFromDisk(config);
          if (names.length === 0) {
            addMsg({ role: 'system', content: '没有已保存的流程。执行任务后用 /save <名称> 保存。' });
          } else {
            const lines = names.map(n => {
              const f = loadFlowFromDisk(config, n);
              return f ? `  ${f.name}  (${f.steps.length} 步, ${f.created.slice(0, 10)})` : `  ${n}`;
            });
            addMsg({ role: 'system', content: `已保存的流程 (${names.length}):\n${lines.join('\n')}` });
          }
        } else if (sub === 'delete' || sub === 'rm') {
          if (!flowName) {
            const names = listFlowsFromDisk(config);
            if (names.length === 0) { addMsg({ role: 'system', content: '没有已保存的流程。' }); break; }
            openPicker('选择要删除的流程', names.map(n => ({ label: n, value: n })), (item) => {
              closeSelectMenu();
              flowActions.delete(item.value);
            });
          } else {
            flowActions.delete(flowName);
          }
        } else if (sub === 'show') {
          if (!flowName) {
            const names = listFlowsFromDisk(config);
            if (names.length === 0) { addMsg({ role: 'system', content: '没有已保存的流程。' }); break; }
            openPicker('选择要查看的流程', names.map(n => ({
              label: n, value: n,
              description: (() => { const f = loadFlowFromDisk(config, n); return f ? `${f.steps.length} 步` : ''; })(),
            })), (item) => {
              closeSelectMenu();
              flowActions.show(item.value);
            });
          } else {
            flowActions.show(flowName);
          }
        } else {
          addMsg({ role: 'system', content: '用法: /flows [list|delete|show] [名称]' });
        }
        break;
      }

      // ── 操作控制 ──
      case 'undo': {
        if (streaming) { addMsg({ role: 'system', content: '执行中无法撤销' }); break; }
        const last = actionUndoStack.current.pop();
        if (!last) { addMsg({ role: 'system', content: '没有可撤销的操作' }); break; }
        addMsg({ role: 'system', content: `撤销: ${last.tool}(${JSON.stringify(last.args).slice(0, 60)})` });
        try {
          if (last.tool.includes('navigate')) {
            await mcpManager.callTool('playwright_evaluate', { expression: 'history.back()' });
            addMsg({ role: 'system', content: '  已后退一页' });
          } else if (last.tool.includes('fill') && (last.args.ref || last.args.selector)) {
            const ref = last.args.ref || last.args.selector;
            await mcpManager.callTool('playwright_fill', { ref, value: '' });
            addMsg({ role: 'system', content: `  已清空: ${ref}` });
          } else if (last.tool.includes('click')) {
            addMsg({ role: 'system', content: '  点击操作无法自动撤销，请手动处理' });
          } else {
            addMsg({ role: 'system', content: `  ${last.tool} 操作无法自动撤销` });
          }
        } catch (e: any) {
          addMsg({ role: 'system', content: `  撤销失败: ${e.message}` });
        }
        break;
      }

      case 'pause': {
        if (!streaming) { addMsg({ role: 'system', content: '当前没有正在执行的任务' }); break; }
        abortRef.current = true;
        agentRef.current?.stop();
        addMsg({ role: 'system', content: '已暂停。用 /resume 继续或输入新指令。' });
        break;
      }

      case 'resume': {
        addMsg({ role: 'system', content: '提示: 直接输入剩余任务描述即可继续，AgentLoop 会自动衔接上下文。' });
        break;
      }

      // ── 记忆管理 ──
      case 'user': {
        const content = args.join(' ');
        if (!content) { addMsg({ role: 'system', content: '用法: /user <你想记住的用户偏好>' }); break; }
        memoryManager.saveUserPreference(content);
        addMsg({ role: 'system', content: `已保存到 USER.md: ${content}` });
        break;
      }

      case 'env': {
        const content = args.join(' ');
        if (!content) { addMsg({ role: 'system', content: '用法: /env <你想记录的环境信息>' }); break; }
        memoryManager.saveEnvInfo(content);
        addMsg({ role: 'system', content: `已保存到 ENV.md: ${content}` });
        break;
      }

      case 'remember': {
        const skills = memoryManager.listSkills();
        addMsg({ role: 'system', content: `当前记忆状态:\n  技能: ${skills.length} 个 (${skills.join(', ') || '无'})\n  工作记忆已注入系统提示词\n  情景记忆自动记录已完成任务` });
        break;
      }

      // ── 会话持久化 ──
      case 'save-session': {
        const sessionName = args[0] || `session_${new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-')}`;
        try {
          saveSessionToDisk(sessionName, historyRef.current);
          addMsg({ role: 'system', content: `会话已保存: ${sessionName} (${historyRef.current.length} 条消息)\n用 /load-session ${sessionName} 恢复。` });
        } catch (e: any) {
          addMsg({ role: 'system', content: `保存失败: ${e.message}` });
        }
        break;
      }

      case 'load-session': {
        const sessionName = args[0];
        if (!sessionName) {
          const sessions = listSessionsFromDisk().filter(s => s !== AUTO_SESSION_NAME);
          if (sessions.length === 0) {
            addMsg({ role: 'system', content: '没有已保存的会话。用 /save-session [名称] 保存。' });
          } else {
            openPicker('选择要加载的会话', sessions.map(s => ({
              label: s,
              value: s,
              description: (() => {
                const msgs = loadSessionFromDisk(s);
                return msgs ? `${msgs.length} 条消息` : '';
              })(),
            })), (item) => {
              closeSelectMenu();
              const loaded = loadSessionFromDisk(item.value);
              if (loaded) {
                historyRef.current = loaded;
                setMsgList(loaded);
                setScroll(0);
                addMsg({ role: 'system', content: `已加载会话: ${item.value} (${loaded.length} 条消息)` });
              }
            });
          }
          break;
        }
        const loaded = loadSessionFromDisk(sessionName);
        if (!loaded) { addMsg({ role: 'system', content: `会话 "${sessionName}" 不存在` }); break; }
        historyRef.current = loaded;
        setMsgList(loaded);
        setScroll(0);
        addMsg({ role: 'system', content: `已加载会话: ${sessionName} (${loaded.length} 条消息)` });
        break;
      }

      // ── 初始化 ──
      case 'init': {
        try {
          const loader = getConfigLoader();
          loader.load(); // 触发默认配置创建
          addMsg({ role: 'system', content: '配置已初始化。配置文件: ~/.pwcode/config.yaml\n用 /config 重载，或 /model 切换模型。' });
        } catch (e: any) {
          addMsg({ role: 'system', content: `初始化失败: ${e.message}` });
        }
        break;
      }

      case 'manage':
        setShowModelManager(true);
        break;

      default:
        addMsg({ role: 'system', content: `未知命令: /${c}。输入 /help 查看可用命令。` });
    }
  }, [config, initLLM, addMsg, streaming, totalToolCalls, mcpManager, memoryManager, loadTools]);

  // ─── ModelManager 回调 ────

  const handleModelSelect = useCallback(async (provider: string, model: string) => {
    config.model.default = model;
    config.model.provider = provider;
    await initLLM();
    loadTools();
    addMsg({ role: 'system', content: `已切换: ${provider}/${model}` });
  }, [config, initLLM, addMsg, loadTools]);

  const handleModelAdd = useCallback(async (provider: string, baseUrl: string, apiKey: string, model: string) => {
    if (!config.model.providers[provider]) {
      config.model.providers[provider] = { base_url: baseUrl, models: [] };
    }
    const p = config.model.providers[provider];
    p.base_url = baseUrl;
    if (apiKey) p.api_key = apiKey;
    if (!p.models.includes(model)) p.models.push(model);
    config.model.default = model;
    config.model.provider = provider;
    try {
      getConfigLoader().save(config);
    } catch {}
    await initLLM();
    loadTools();
    addMsg({ role: 'system', content: `已添加并切换: ${provider}/${model}` });
  }, [config, initLLM, addMsg, loadTools]);

  const handleModelDelete = useCallback((provider: string, model: string) => {
    const p = config.model.providers[provider];
    if (p) {
      p.models = p.models.filter(m => m !== model);
      if (config.model.default === model && config.model.provider === provider) {
        // 切换到第一个可用模型
        const allModels = Object.entries(config.model.providers).flatMap(([pk, pc]) =>
          pc.models.map(m => ({ provider: pk, model: m }))
        );
        if (allModels.length > 0) {
          config.model.provider = allModels[0].provider;
          config.model.default = allModels[0].model;
        }
      }
      try { getConfigLoader().save(config); } catch {}
      addMsg({ role: 'system', content: `已删除模型: ${provider}/${model}` });
    }
  }, [config, addMsg]);

  const handleModelUpdateKey = useCallback((provider: string, apiKey: string) => {
    const p = config.model.providers[provider];
    if (p) {
      p.api_key = apiKey;
      try { getConfigLoader().save(config); } catch {}
      addMsg({ role: 'system', content: `已更新 ${provider} 的 API Key` });
    }
  }, [config, addMsg]);

  // ─── CommandPalette 回调 ─────

  const handlePaletteSelect = useCallback((command: Command) => {
    setPaletteVisible(false);
    setPaletteFilter('');
    handleSlash(command.name);
  }, [handleSlash]);

  // Ctrl+K 打开命令面板
  useInput((input, key) => {
    if (key.ctrl && input === 'k') {
      setPaletteVisible(prev => !prev);
      setPaletteFilter('');
    }
  }, { isActive: !showModelManager });

  // 命令面板过滤输入
  useInput((input, key) => {
    if (key.escape) {
      setPaletteVisible(false);
      setPaletteFilter('');
      return;
    }
    if (key.backspace) {
      setPaletteFilter(prev => prev.slice(0, -1));
      return;
    }
    if (input && !key.ctrl && !key.meta) {
      setPaletteFilter(prev => prev + input);
    }
  }, { isActive: paletteVisible });

  // SelectMenu 内部的键盘处理由组件自身 useInput 负责，无需外部监听

  // 全局快捷键
  useInput((input, key) => {
    if (key.ctrl && input === 'c') {
      if (streaming) { abortRef.current = true; agentRef.current?.stop(); } else { exit(); }
    }
    if (key.escape && streaming) { abortRef.current = true; agentRef.current?.stop(); }
  });

  // 滚动
  useInput((input, key) => {
    if (key.pageUp) setScroll(s => s + 15);
    if (key.pageDown) setScroll(s => Math.max(0, s - 15));
    if (key.upArrow) setScroll(s => s + 1);
    if (key.downArrow) setScroll(s => Math.max(0, s - 1));
  }, { isActive: !streaming && !selectMenu.visible && !showModelManager && !paletteVisible });

  const showCount = 20;
  const end = Math.max(0, msgList.length - scroll);
  const start = Math.max(0, end - showCount);
  const visible = msgList.slice(start, end);

  // 模型管理器全屏模式
  if (showModelManager) {
    return (
      <Box flexDirection="column" width="100%" height="100%">
        <ModelManager
          config={config}
          onSelectModel={handleModelSelect}
          onAddModel={handleModelAdd}
          onDeleteModel={handleModelDelete}
          onUpdateKey={handleModelUpdateKey}
          onClose={() => setShowModelManager(false)}
        />
      </Box>
    );
  }

  return (
    <Box flexDirection="column" width="100%" height="100%">
      {/* 对话区域 */}
      <Box flexDirection="column" flexGrow={1}>
        {visible.length === 0 ? (
          <Box justifyContent="center" flexGrow={1}>
            <Text color={theme.colors.muted}>输入指令开始，/ 查看命令，Ctrl+K 命令面板</Text>
          </Box>
        ) : (
          visible.map((msg, i) => {
            if (!msg.content.trim()) return null;
            const isUser = msg.role === 'user';
            const isSystem = msg.role === 'system';
            const color = isUser ? theme.colors.primary : isSystem ? theme.colors.muted : theme.colors.success;
            const icon = isUser ? '>' : isSystem ? '*' : '#';
            return (
              <Box key={start + i} flexDirection="column" paddingLeft={1}>
                <Text color={color} bold>{icon} {isUser ? 'You' : isSystem ? '' : 'AI'}</Text>
                {msg.content.split('\n').map((line, j) => <Text key={j}>  {line}</Text>)}
              </Box>
            );
          })
        )}
        {scroll > 0 && <Box justifyContent="center"><Text color={theme.colors.muted}>已滚动 | PageDown 回到底部</Text></Box>}
      </Box>

      {/* 通用选择菜单 */}
      <SelectMenu
        visible={selectMenu.visible}
        title={selectMenu.title}
        items={selectMenu.items}
        onSelect={selectMenu.onSelect}
        onClose={closeSelectMenu}
      />

      {/* 命令面板（Ctrl+K） */}
      {paletteVisible && (
        <CommandPalette
          commands={paletteCommands}
          filter={paletteFilter}
          visible={paletteVisible}
          onSelect={handlePaletteSelect}
          onClose={() => { setPaletteVisible(false); setPaletteFilter(''); }}
        />
      )}

      {/* 动作行 */}
      {(action || streaming) && !selectMenu.visible && !paletteVisible && (
        <Box paddingX={1}>
          <Text color={theme.colors.secondary}>{action || '思考中...'}</Text>
          {steps > 0 && <Text color={theme.colors.muted}> | {steps} 工具调用</Text>}
        </Box>
      )}

      {/* 输入框 */}
      {!selectMenu.visible && (
        <InputBox
          onSubmit={handleInput}
          onSlashCommand={handleSlash}
          onMenuVisibleChange={() => {}}
          isStreaming={streaming}
          disableKeys={paletteVisible}
        />
      )}

      {/* 底部状态行 */}
      {!selectMenu.visible && !showModelManager && (
        <Box paddingX={1} justifyContent="space-between">
          <Text color={theme.colors.muted}>{config.model.provider}/{config.model.default}</Text>
          <Text color={theme.colors.muted}>{toolsRef.current.length} tools</Text>
        </Box>
      )}
    </Box>
  );
}
