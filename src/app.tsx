import React, { useState, useCallback, useRef, useEffect } from 'react';
import { Box, Text, useApp, useInput } from 'ink';
import { theme } from './ui/theme.js';
import { InputBox } from './ui/components/InputBox.js';
import type { PwCodeConfig } from './config/defaults.js';
import type { MCPManager } from './mcp/manager.js';
import type { MemoryManager } from './memory/manager.js';
import { createLLMProvider, type LLMProvider, type Tool } from './agent/llm-provider.js';
import { AgentLoop } from './agent/loop.js';
import type { AgentCallbacks, AgentCompletionSummary } from './agent/loop.js';
import { buildSystemPrompt } from './agent/prompt-builder.js';
import { getConfigLoader } from './config/loader.js';

interface AppProps {
  config: PwCodeConfig;
  mcpManager: MCPManager;
  memoryManager: MemoryManager;
}

interface ChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export function App({ config, mcpManager, memoryManager }: AppProps) {
  const { exit } = useApp();
  const [msgList, setMsgList] = useState<ChatMessage[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [action, setAction] = useState('');
  const [scroll, setScroll] = useState(0);
  const [steps, setSteps] = useState(0);

  // 模型菜单状态
  const [modelMenu, setModelMenu] = useState<{
    visible: boolean;
    selectedIndex: number;
    items: Array<{ label: string; value: string; provider: string; isCurrent: boolean }>;
  }>({ visible: false, selectedIndex: 0, items: [] });

  const historyRef = useRef<ChatMessage[]>([]);
  const llmRef = useRef<LLMProvider | null>(null);
  const toolsRef = useRef<Tool[]>([]);
  const abortRef = useRef(false);
  const agentRef = useRef<AgentLoop | null>(null);

  useEffect(() => { initLLM(); loadTools(); }, []);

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
    } catch {}
  }, [mcpManager]);

  const addMsg = useCallback((msg: ChatMessage) => {
    historyRef.current.push(msg);
    setMsgList([...historyRef.current]);
    setScroll(0);
  }, []);

  // ReAct 循环（通过 AgentLoop 驱动，支持 todo_write + 记忆 + 续行）
  const handleInput = useCallback(async (input: string) => {
    if (!llmRef.current) {
      addMsg({ role: 'system', content: '未配置模型，运行 /model 添加' });
      return;
    }

    const startTime = Date.now();
    setStreaming(true);
    setSteps(0);
    abortRef.current = false;
    addMsg({ role: 'user', content: input });

    let currentSteps = 0;
    let textBuffer = '';

    const callbacks: AgentCallbacks = {
      onText: (text: string) => {
        textBuffer += text;
      },
      onToolCall: (name: string, toolInput: Record<string, any>) => {
        // 刷新文本缓冲
        if (textBuffer.trim()) {
          addMsg({ role: 'assistant', content: textBuffer.trim() });
          textBuffer = '';
        }
        currentSteps++;
        setSteps(currentSteps);
        setAction(`${name}...`);
      },
      onToolResult: (name: string, result: string, isError: boolean) => {
        const prefix = isError ? '  [错误]' : '';
        addMsg({ role: 'system', content: `* ${name} ->${prefix} ${result}` });
        setAction('思考中...');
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
        // 刷新剩余文本
        if (textBuffer.trim()) {
          addMsg({ role: 'assistant', content: textBuffer.trim() });
          textBuffer = '';
        }
        const duration = (summary.totalDuration / 1000).toFixed(1);
        setAction('');
        setStreaming(false);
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

  // 斜杠命令
  const handleSlash = useCallback(async (cmd: string) => {
    const parts = cmd.slice(1).split(/\s+/);
    const c = parts[0]?.toLowerCase();
    const args = parts.slice(1);

    switch (c) {
      case 'model':
        if (args[0]) {
          config.model.default = args[0];
          addMsg({ role: 'system', content: `已切换: ${args[0]}` });
          await initLLM();
        } else {
          // 构建模型菜单
          const items: Array<{ label: string; value: string; provider: string; isCurrent: boolean }> = [];
          for (const [pk, pc] of Object.entries(config.model.providers)) {
            for (const m of pc.models) {
              items.push({
                label: `${m}  (${pk})`,
                value: m,
                provider: pk,
                isCurrent: m === config.model.default && pk === config.model.provider,
              });
            }
          }
          setModelMenu({ visible: true, selectedIndex: 0, items });
        }
        break;

      case 'help':
        addMsg({ role: 'system', content: '/help /model /status /config' });
        break;

      case 'status':
        addMsg({ role: 'system', content: `${config.model.provider}/${config.model.default} | ${toolsRef.current.length} tools` });
        break;

      case 'config':
        try {
          const loader = getConfigLoader();
          Object.assign(config, loader.load());
          await initLLM();
          addMsg({ role: 'system', content: '配置已重载' });
        } catch (e: any) {
          addMsg({ role: 'system', content: `重载失败: ${e.message}` });
        }
        break;

      default:
        addMsg({ role: 'system', content: `未知: /${c}` });
    }
  }, [config, initLLM, addMsg]);

  // 模型菜单键盘（独立 useInput，用 isActive 控制）
  useInput((input, key) => {
    if (key.upArrow) {
      setModelMenu(prev => ({ ...prev, selectedIndex: Math.max(0, prev.selectedIndex - 1) }));
    } else if (key.downArrow) {
      setModelMenu(prev => ({ ...prev, selectedIndex: Math.min(prev.items.length - 1, prev.selectedIndex + 1) }));
    } else if (key.return) {
      const selected = modelMenu.items[modelMenu.selectedIndex];
      if (!selected) return;
      config.model.default = selected.value;
      config.model.provider = selected.provider;
      setModelMenu({ visible: false, selectedIndex: 0, items: [] });
      createLLMProvider(config.model.provider, {
        api_key: config.model.providers[config.model.provider]?.api_key,
        base_url: config.model.providers[config.model.provider]?.base_url || '',
        model: config.model.default,
      }).then(provider => {
        llmRef.current = provider;
        addMsg({ role: 'system', content: `已切换: ${config.model.provider}/${selected.value}` });
      }).catch(e => {
        addMsg({ role: 'system', content: `切换失败: ${e.message}` });
      });
    } else if (key.escape) {
      setModelMenu({ visible: false, selectedIndex: 0, items: [] });
    }
  }, { isActive: modelMenu.visible });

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
  }, { isActive: !streaming && !modelMenu.visible });

  const showCount = 20;
  const end = Math.max(0, msgList.length - scroll);
  const start = Math.max(0, end - showCount);
  const visible = msgList.slice(start, end);

  return (
    <Box flexDirection="column" width="100%" height="100%">
      {/* 对话区域 */}
      <Box flexDirection="column" flexGrow={1}>
        {visible.length === 0 ? (
          <Box justifyContent="center" flexGrow={1}>
            <Text color={theme.colors.muted}>输入指令开始</Text>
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

      {/* 模型选择菜单 */}
      {modelMenu.visible && (
        <Box flexDirection="column" borderStyle="round" borderColor={theme.colors.primary} paddingX={1} marginBottom={1}>
          <Text bold color={theme.colors.primary}>选择模型</Text>
          {modelMenu.items.map((item, i) => (
            <Box key={i} paddingLeft={1}>
              <Text
                color={i === modelMenu.selectedIndex ? theme.colors.primary : item.isCurrent ? theme.colors.success : theme.colors.foreground}
                bold={i === modelMenu.selectedIndex}
              >
                {i === modelMenu.selectedIndex ? '> ' : '  '}
                {item.isCurrent ? '* ' : '  '}
                {item.label}
                {item.isCurrent ? ' (当前)' : ''}
              </Text>
            </Box>
          ))}
          <Box paddingTop={1}>
            <Text color={theme.colors.muted}>上下选择 | Enter 确认 | Esc 取消</Text>
          </Box>
        </Box>
      )}

      {/* 动作行 */}
      {(action || streaming) && !modelMenu.visible && (
        <Box paddingX={1}>
          <Text color={theme.colors.secondary}>{action || '思考中...'}</Text>
          {steps > 0 && <Text color={theme.colors.muted}> | {steps} 工具调用</Text>}
        </Box>
      )}

      {/* 输入框 */}
      {!modelMenu.visible && (
        <InputBox
          onSubmit={handleInput}
          onSlashCommand={handleSlash}
          onMenuVisibleChange={() => {}}
          isStreaming={streaming}
        />
      )}

      {/* 状态栏 */}
      <Box paddingX={1} justifyContent="space-between">
        <Text color={theme.colors.muted}>{config.model.provider}/{config.model.default}</Text>
        <Text color={theme.colors.muted}>{toolsRef.current.length} tools</Text>
      </Box>
    </Box>
  );
}
