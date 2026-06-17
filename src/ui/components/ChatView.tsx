/**
 * ChatView - 对话视图组件
 * 支持：
 * - 流式渲染消息
 * - 自动滚动到底部
 * - 文本复制粘贴（终端原生支持）
 */

import React, { useState, useEffect, useRef } from 'react';
import { Box, Text } from 'ink';
import { theme } from '../theme.js';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  timestamp: Date;
  toolName?: string;
}

interface ChatViewProps {
  messages: ChatMessage[];
  maxHeight?: number;
}

export function ChatView({ messages, maxHeight = 20 }: ChatViewProps) {
  const [scrollOffset, setScrollOffset] = useState(0);
  const prevMessagesLengthRef = useRef(messages.length);

  // 新消息到达时自动滚动到底部
  useEffect(() => {
    if (messages.length > prevMessagesLengthRef.current) {
      setScrollOffset(0);
    }
    prevMessagesLengthRef.current = messages.length;
  }, [messages.length]);

  // 计算可见消息
  const visibleMessages = messages.slice(
    Math.max(0, messages.length - maxHeight - scrollOffset),
    messages.length - scrollOffset
  );

  // 渲染消息角色前缀
  const getRolePrefix = (role: string, toolName?: string): string => {
    switch (role) {
      case 'user':
        return theme.symbols.user;
      case 'assistant':
        return theme.symbols.assistant;
      case 'system':
        return theme.symbols.system;
      case 'tool':
        return `${theme.symbols.tool} ${toolName || ''}`;
      default:
        return theme.symbols.dot;
    }
  };

  // 渲染消息颜色
  const getRoleColor = (role: string): string => {
    switch (role) {
      case 'user':
        return theme.colors.primary;
      case 'assistant':
        return theme.colors.success;
      case 'system':
        return theme.colors.muted;
      case 'tool':
        return theme.colors.warning;
      default:
        return theme.colors.foreground;
    }
  };

  return (
    <Box
      flexDirection="column"
      borderStyle="single"
      borderColor={theme.colors.border}
      padding={1}
      overflow="hidden"
      height={maxHeight + 2}
    >
      {/* 滚动提示 */}
      {scrollOffset > 0 && (
        <Box justifyContent="center" marginBottom={1}>
          <Text color={theme.colors.muted}>
            {theme.symbols.arrow_up} 向上滚动查看更多 ({scrollOffset} 条消息) {theme.symbols.arrow_up}
          </Text>
        </Box>
      )}

      {/* 消息列表 */}
      <Box flexDirection="column">
        {visibleMessages.length === 0 ? (
          <Box justifyContent="center" paddingY={2}>
            <Text color={theme.colors.muted}>
              欢迎使用 PwCode - AI 浏览器自动化工具
            </Text>
          </Box>
        ) : (
          visibleMessages.map((msg) => (
            <Box key={msg.id} flexDirection="column" marginBottom={1}>
              {/* 角色和时间 */}
              <Box>
                <Text color={getRoleColor(msg.role)} bold>
                  {getRolePrefix(msg.role, msg.toolName)}
                </Text>
                <Text color={theme.colors.muted}>
                  {' '}
                  {msg.timestamp.toLocaleTimeString()}
                </Text>
              </Box>

              {/* 消息内容 */}
              <Box paddingLeft={2} flexDirection="column">
                <Text color={theme.colors.foreground} wrap="wrap">
                  {msg.content}
                </Text>
              </Box>
            </Box>
          ))
        )}
      </Box>

      {/* 底部提示 */}
      {messages.length > maxHeight && (
        <Box justifyContent="center" marginTop={1}>
          <Text color={theme.colors.muted}>
            {scrollOffset === 0
              ? `${theme.symbols.arrow_up} 使用鼠标滚轮或键盘滚动查看历史 ${theme.symbols.arrow_up}`
              : `${theme.symbols.arrow_down} 按 G 滚动到底部 ${theme.symbols.arrow_down}`}
          </Text>
        </Box>
      )}

      {/* 复制粘贴提示 */}
      <Box justifyContent="center" marginTop={1}>
        <Text color={theme.colors.muted}>
          提示: 使用鼠标选择文本可复制，终端支持粘贴
        </Text>
      </Box>
    </Box>
  );
}
