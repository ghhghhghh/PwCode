/**
 * StatusBar - 状态栏组件
 * 显示浏览器状态、工具调用数、当前模型、记忆状态
 */

import React from 'react';
import { Box, Text } from 'ink';
import { theme } from '../theme.js';

interface StatusBarProps {
  url?: string;
  toolCount: number;
  model: string;
  memoryCount: number;
  isProcessing: boolean;
}

export function StatusBar({
  url,
  toolCount,
  model,
  memoryCount,
  isProcessing,
}: StatusBarProps) {
  return (
    <Box
      borderStyle="single"
      borderColor={theme.colors.border}
      padding={1}
      justifyContent="space-between"
    >
      {/* 左侧：浏览器状态 */}
      <Box>
        <Text color={theme.colors.info}>
          {url ? `[BROWSER] ${url}` : '[BROWSER] 未连接'}
        </Text>
      </Box>

      {/* 中间：工具调用数 */}
      <Box>
        <Text color={theme.colors.warning}>
          [TOOLS] {toolCount} 次调用
        </Text>
      </Box>

      {/* 右侧：模型和记忆 */}
      <Box>
        <Text color={theme.colors.success}>
          [MODEL] {model}
        </Text>
        <Text color={theme.colors.muted}> | </Text>
        <Text color={theme.colors.secondary}>
          [MEMORY] {memoryCount} 技能
        </Text>
        {isProcessing && (
          <>
            <Text color={theme.colors.muted}> | </Text>
            <Text color={theme.colors.warning}>
              [PROCESSING]{theme.symbols.loading}
            </Text>
          </>
        )}
      </Box>
    </Box>
  );
}
