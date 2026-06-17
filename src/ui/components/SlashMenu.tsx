import React from 'react';
import { Box, Text } from 'ink';
import { theme } from '../theme.js';

export interface SlashCommandDef {
  name: string;
  description: string;
  args?: string;
}

// 所有可用的斜杠命令
export const SLASH_COMMANDS: SlashCommandDef[] = [
  { name: '/help', description: '显示所有可用命令' },
  { name: '/init', description: '重新运行初始化向导' },
  { name: '/save', description: '保存当前录制为命名流程', args: '<名称>' },
  { name: '/replay', description: '回放已保存的流程', args: '<名称>' },
  { name: '/export', description: '导出流程为 Playwright 脚本', args: '<名称> [--lang ts|py]' },
  { name: '/model', description: '查看或切换当前模型', args: '[模型名]' },
  { name: '/config', description: '重新加载配置文件' },
  { name: '/show', description: '显示页面信息', args: 'snapshot|screenshot' },
  { name: '/pause', description: '暂停自动执行' },
  { name: '/resume', description: '继续执行' },
  { name: '/status', description: '显示当前状态' },
];

interface SlashMenuProps {
  inputValue: string;
  selectedIndex: number;
  visible: boolean;
}

/**
 * 斜杠命令自动补全菜单
 * 输入 / 后显示过滤后的命令列表
 */
export function SlashMenu({ inputValue, selectedIndex, visible }: SlashMenuProps) {
  if (!visible || !inputValue.startsWith('/')) return null;

  const query = inputValue.toLowerCase();
  const filtered = SLASH_COMMANDS.filter((cmd) =>
    cmd.name.toLowerCase().startsWith(query)
  );

  if (filtered.length === 0) return null;

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={theme.colors.border}
      paddingX={1}
      marginBottom={1}
    >
      <Text color={theme.colors.muted}>
        斜杠命令 ({filtered.length})
      </Text>
      {filtered.map((cmd, i) => {
        const isSelected = i === selectedIndex;
        return (
          <Box key={cmd.name} paddingLeft={1}>
            <Text color={isSelected ? theme.colors.primary : theme.colors.foreground} bold={isSelected}>
              {isSelected ? '> ' : '  '}
              {cmd.name}
              {cmd.args ? ` ${cmd.args}` : ''}
            </Text>
            <Text color={theme.colors.muted}>
              {'  '}{cmd.description}
            </Text>
          </Box>
        );
      })}
      <Box paddingTop={0}>
        <Text color={theme.colors.muted}>
          上下选择  Tab 补全  Enter 确认  Esc 取消
        </Text>
      </Box>
    </Box>
  );
}

/**
 * 获取过滤后的斜杠命令
 */
export function getFilteredCommands(input: string): SlashCommandDef[] {
  if (!input.startsWith('/')) return [];
  const query = input.toLowerCase();
  return SLASH_COMMANDS.filter((cmd) =>
    cmd.name.toLowerCase().startsWith(query)
  );
}
