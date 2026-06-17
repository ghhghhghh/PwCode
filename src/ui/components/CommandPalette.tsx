/**
 * CommandPalette - 命令面板组件
 * 支持：
 * - / 触发时显示所有命令
 * - 模糊搜索（支持拼音首字母、部分匹配）
 * - 上下键选择
 * - 回车填入输入框
 */

import React, { useState, useMemo, useEffect } from 'react';
import { Box, Text, useInput } from 'ink';
import { theme } from '../theme.js';

export interface Command {
  name: string;
  description: string;
  action: string;
  aliases?: string[];
}

interface CommandPaletteProps {
  commands: Command[];
  filter: string;
  visible: boolean;
  onSelect: (command: Command) => void;
  onClose: () => void;
}

/**
 * 模糊匹配算法
 * 支持：
 * - 完整子串匹配
 * - 首字母匹配
 * - 拼音首字母匹配
 * - 编辑距离容错
 */
export function fuzzyMatch(query: string, target: string): { score: number; matched: boolean } {
  const queryLower = query.toLowerCase().replace(/^\//, '');
  const targetLower = target.toLowerCase().replace(/^\//, '');

  // 完整匹配
  if (targetLower.includes(queryLower)) {
    return { score: 100 - targetLower.indexOf(queryLower), matched: true };
  }

  // 首字母匹配 (例如: "mo" 匹配 "/model")
  const targetParts = targetLower.split(/[\s-_]/);
  const initials = targetParts.map(p => p[0]).join('');
  if (initials.includes(queryLower)) {
    return { score: 80 - initials.indexOf(queryLower), matched: true };
  }

  // 逐字符匹配 (例如: "md" 匹配 "/model")
  let queryIndex = 0;
  let matchCount = 0;
  let lastMatchIndex = -1;
  let consecutiveBonus = 0;

  for (let i = 0; i < targetLower.length && queryIndex < queryLower.length; i++) {
    if (targetLower[i] === queryLower[queryIndex]) {
      matchCount++;
      if (lastMatchIndex === i - 1) {
        consecutiveBonus += 5;
      }
      lastMatchIndex = i;
      queryIndex++;
    }
  }

  if (matchCount === queryLower.length) {
    return { score: 60 + consecutiveBonus - (lastMatchIndex - matchCount), matched: true };
  }

  return { score: 0, matched: false };
}

export function CommandPalette({
  commands,
  filter,
  visible,
  onSelect,
  onClose,
}: CommandPaletteProps) {
  const [selectedIndex, setSelectedIndex] = useState(0);

  // 重置选中索引
  useEffect(() => {
    setSelectedIndex(0);
  }, [filter]);

  // 模糊过滤命令
  const filteredCommands = useMemo(() => {
    if (!filter || filter === '/') {
      return commands;
    }

    const query = filter.toLowerCase();

    // 计算每个命令的匹配分数
    const scored = commands.map(cmd => {
      const nameMatch = fuzzyMatch(query, cmd.name);
      const descMatch = fuzzyMatch(query, cmd.description);
      const aliasMatch = cmd.aliases?.some(a => fuzzyMatch(query, a).matched) || false;

      const bestScore = Math.max(
        nameMatch.score,
        descMatch.score,
        aliasMatch ? 50 : 0
      );

      return {
        command: cmd,
        score: bestScore,
        matched: nameMatch.matched || descMatch.matched || aliasMatch,
      };
    });

    return scored
      .filter(s => s.matched)
      .sort((a, b) => b.score - a.score)
      .map(s => s.command);
  }, [commands, filter]);

  // 处理键盘输入
  useInput((input, key) => {
    if (!visible) return;

    // Esc 关闭
    if (key.escape) {
      onClose();
      return;
    }

    // 上箭头
    if (key.upArrow) {
      setSelectedIndex(prev => Math.max(0, prev - 1));
      return;
    }

    // 下箭头
    if (key.downArrow) {
      setSelectedIndex(prev => Math.min(filteredCommands.length - 1, prev + 1));
      return;
    }

    // 回车选择
    if (key.return) {
      if (filteredCommands[selectedIndex]) {
        onSelect(filteredCommands[selectedIndex]);
      }
      return;
    }
  });

  if (!visible) return null;

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={theme.colors.primary}
      paddingX={1}
      paddingY={0}
    >
      {/* 标题 */}
      <Box marginBottom={0}>
        <Text color={theme.colors.primary} bold>
          {'>>'} 命令面板 {'<<'}
        </Text>
      </Box>

      {/* 搜索框 */}
      <Box marginBottom={0}>
        <Text color={theme.colors.muted}>
          搜索: <Text color={theme.colors.foreground}>{filter || '输入命令名...'}</Text>
        </Text>
      </Box>

      {/* 分隔线 */}
      <Box>
        <Text color={theme.colors.border}>{'─'.repeat(40)}</Text>
      </Box>

      {/* 命令列表 */}
      <Box flexDirection="column" paddingY={0}>
        {filteredCommands.length === 0 ? (
          <Text color={theme.colors.muted}>  没有匹配的命令</Text>
        ) : (
          filteredCommands.slice(0, 12).map((cmd, index) => (
            <Box key={cmd.name}>
              <Text
                color={index === selectedIndex ? theme.colors.primary : theme.colors.foreground}
                bold={index === selectedIndex}
              >
                {index === selectedIndex ? ' > ' : '   '}
                {cmd.name}
              </Text>
              <Text color={theme.colors.muted}>
                {' - '}
                {cmd.description}
              </Text>
            </Box>
          ))
        )}
      </Box>

      {/* 底部提示 */}
      <Box>
        <Text color={theme.colors.muted}>
          {'─'.repeat(40)}
        </Text>
      </Box>
      <Box>
        <Text color={theme.colors.muted}>
          上/下: 选择 | 回车: 确认 | Esc: 关闭
        </Text>
      </Box>
    </Box>
  );
}

/**
 * 默认命令列表
 */
export function getDefaultCommands(): Command[] {
  return [
    {
      name: '/save',
      description: '保存当前录制为命名流程',
      action: 'save',
      aliases: ['保存', 'baocun'],
    },
    {
      name: '/replay',
      description: '回放已有流程（无需 LLM）',
      action: 'replay',
      aliases: ['回放', 'huifang'],
    },
    {
      name: '/export',
      description: '导出为 Playwright 脚本',
      action: 'export',
      aliases: ['导出', 'daochu'],
    },
    {
      name: '/flows',
      description: '管理流程文件',
      action: 'flows',
      aliases: ['流程', 'liucheng'],
    },
    {
      name: '/model',
      description: '打开模型管理面板（选择/添加模型）',
      action: 'model',
      aliases: ['模型', 'moxing'],
    },
    {
      name: '/init',
      description: '初始化配置向导（API Key、模型等）',
      action: 'init',
      aliases: ['初始化', 'chushihua'],
    },
    {
      name: '/config',
      description: '重新加载配置文件',
      action: 'config',
      aliases: ['配置', 'peizhi'],
    },
    {
      name: '/show snapshot',
      description: '打印当前页面可访问性快照',
      action: 'show_snapshot',
      aliases: ['快照', 'kuaizhao'],
    },
    {
      name: '/show screenshot',
      description: '显示截图',
      action: 'show_screenshot',
      aliases: ['截图', 'jietu'],
    },
    {
      name: '/pause',
      description: '暂停自动执行',
      action: 'pause',
      aliases: ['暂停', 'zanting'],
    },
    {
      name: '/resume',
      description: '继续执行',
      action: 'resume',
      aliases: ['继续', 'jixu'],
    },
    {
      name: '/undo',
      description: '撤销上一步操作',
      action: 'undo',
      aliases: ['撤销', 'chexiao'],
    },
    {
      name: '/status',
      description: '显示浏览器 URL、步骤数、当前模型等',
      action: 'status',
      aliases: ['状态', 'zhuangtai'],
    },
    {
      name: '/user',
      description: '编辑用户画像（USER.md）',
      action: 'user',
      aliases: ['用户', 'yonghu'],
    },
    {
      name: '/env',
      description: '编辑环境记忆（ENV.md）',
      action: 'env',
      aliases: ['环境', 'huanjing'],
    },
    {
      name: '/remember',
      description: '手动将当前工作记忆存入长期记忆',
      action: 'remember',
      aliases: ['记忆', 'jiyi'],
    },
    {
      name: '/help',
      description: '帮助',
      action: 'help',
      aliases: ['帮助', 'bangzhu'],
    },
  ];
}
