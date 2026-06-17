import React, { useState, useCallback, useRef, useEffect } from 'react';
import { Box, Text, useApp, useInput } from 'ink';
import { theme } from './ui/theme.js';
import { InputBox } from './ui/components/InputBox.js';
import type { PwCodeConfig } from './config/defaults.js';
import type { MCPManager } from './mcp/manager.js';
import type { MemoryManager } from './memory/manager.js';
import { createLLMProvider, type LLMProvider, type Message, type Tool } from './agent/llm-provider.js';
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

const SYSTEM_PROMPT = `你是浏览器自动化专家，用 Playwright MCP 工具控制浏览器。用中文回复。

工具：
- playwright_navigate(url) - 打开网页
- playwright_fill(selector, value) - 填写输入框（需元素可见）
- playwright_click(selector) - 点击元素（需元素可见）
- playwright_evaluate(expression) - 执行 JS（不要用 return）
- playwright_screenshot - 截图
- playwright_get_visible_text - 获取文本
- playwright_resize(width, height) - 调整窗口

如果 playwright_fill/playwright_click 超时，说明元素隐藏，用 playwright_evaluate 操作。
简单问候直接回复，不用工具。`;

export function App({ config, mcpManager, memoryManager }: AppProps) {
  const { exit } = useApp();
  const [msgList, setMsgList] = useState<ChatMessage[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [action, setAction] = useState('');
  const [scroll, setScroll] = useState(0);
  const [steps, setSteps] = useState(0);
  const [iter, setIter] = useState(0);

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

  // ReAct 循环
  const handleInput = useCallback(async (input: string) => {
    if (!llmRef.current) {
      addMsg({ role: 'system', content: '未配置模型，运行 /model 添加' });
      return;
    }

    const startTime = Date.now();
    setStreaming(true);
    setSteps(0); setIter(0);
    abortRef.current = false;
    addMsg({ role: 'user', content: input });

    const history: Message[] = [
      { role: 'system', content: SYSTEM_PROMPT },
      ...historyRef.current.map(m => ({ role: m.role, content: m.content })),
    ];

    let iterations = 0;
    let toolCount = 0;
    let taskComplete = false;

    while (!taskComplete && !abortRef.current && iterations < 10) {
      iterations++;
      setIter(iterations);
      setAction('思考中...');

      try {
        let response = '';
        let toolCalls: Array<{ name: string; args: any }> = [];

        const stream = llmRef.current.createMessage({
          model: config.model.default,
          messages: history,
          tools: toolsRef.current.length > 0 ? toolsRef.current : undefined,
          stream: true,
        });

        for await (const event of stream) {
          if (abortRef.current) break;
          if (event.type === 'text') response += event.content || '';
          else if (event.type === 'tool_use') toolCalls.push({ name: event.tool?.name || '', args: event.tool?.input || {} });
        }

        if (response.trim()) {
          addMsg({ role: 'assistant', content: response });
          history.push({ role: 'assistant', content: response });
        }

        if (toolCalls.length > 0) {
          for (const tc of toolCalls) {
            if (abortRef.current) break;
            toolCount++;
            setSteps(toolCount);
            setAction(`${tc.name}...`);

            try {
              const result = await mcpManager.callTool(tc.name, tc.args);
              let resultText = '';
              if (result?.content && Array.isArray(result.content)) {
                resultText = result.content.filter((r: any) => r.type === 'text').map((r: any) => r.text).join('\n');
              } else {
                resultText = JSON.stringify(result);
              }
              const brief = resultText.length > 80 ? resultText.slice(0, 80) + '...' : resultText;
              addMsg({ role: 'system', content: `* ${tc.name} -> ${brief}` });
              history.push({ role: 'assistant', content: `调用 ${tc.name}` });
              history.push({ role: 'user', content: `[工具结果] ${resultText}` });
            } catch (e: any) {
              addMsg({ role: 'system', content: `* ${tc.name} -> 错误: ${e.message}` });
              history.push({ role: 'user', content: `[工具错误] ${e.message}` });
            }
          }
        } else {
          taskComplete = true;
        }
      } catch (e: any) {
        addMsg({ role: 'system', content: `错误: ${e.message}` });
        taskComplete = true;
      }
    }

    const totalTime = ((Date.now() - startTime) / 1000).toFixed(1);
    setAction(''); setStreaming(false);
    addMsg({ role: 'system', content: abortRef.current ? `中断 (${totalTime}s)` : `完成 (${totalTime}s, ${iterations}轮, ${toolCount}工具)` });
  }, [config, addMsg, mcpManager]);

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
      if (streaming) { abortRef.current = true; } else { exit(); }
    }
    if (key.escape && streaming) { abortRef.current = true; }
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
          {iter > 0 && <Text color={theme.colors.muted}> | {iter}轮/{steps}工具</Text>}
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
