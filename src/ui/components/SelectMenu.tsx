import React, { useState, useEffect } from 'react';
import { Box, Text, useInput } from 'ink';
import { theme } from '../theme.js';

export interface SelectMenuItem {
  label: string;
  value: string;
  description?: string;
}

interface SelectMenuProps {
  visible: boolean;
  title: string;
  items: SelectMenuItem[];
  onSelect: (item: SelectMenuItem) => void;
  onClose: () => void;
}

/**
 * 通用选择器组件 - 上下键选择 + 回车确认
 * 用于 /model, /replay, /export, /flows, /load-session 等需要选择的命令
 */
export function SelectMenu({ visible, title, items, onSelect, onClose }: SelectMenuProps) {
  const [selectedIndex, setSelectedIndex] = useState(0);

  useEffect(() => { setSelectedIndex(0); }, [items, visible]);

  useInput((_input, key) => {
    if (!visible) return;
    if (key.upArrow) {
      setSelectedIndex(prev => Math.max(0, prev - 1));
      return;
    }
    if (key.downArrow) {
      setSelectedIndex(prev => Math.min(items.length - 1, prev + 1));
      return;
    }
    if (key.return) {
      const item = items[selectedIndex];
      if (item) onSelect(item);
      return;
    }
    if (key.escape) {
      onClose();
      return;
    }
  }, { isActive: visible });

  if (!visible || items.length === 0) return null;

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={theme.colors.primary} paddingX={1} marginBottom={1}>
      <Text bold color={theme.colors.primary}>{title}</Text>
      {items.map((item, i) => (
        <Box key={item.value + i} paddingLeft={1}>
          <Text
            color={i === selectedIndex ? theme.colors.primary : theme.colors.foreground}
            bold={i === selectedIndex}
          >
            {i === selectedIndex ? '> ' : '  '}
            {item.label}
          </Text>
          {item.description && (
            <Text color={theme.colors.muted}>  {item.description}</Text>
          )}
        </Box>
      ))}
      <Box paddingTop={0}>
        <Text color={theme.colors.muted}>上下选择 | Enter 确认 | Esc 取消</Text>
      </Box>
    </Box>
  );
}
