import React, { useState, useMemo, useEffect } from 'react';
import { Box, Text, useInput } from 'ink';
import { theme } from '../theme.js';
import { SlashMenu, getFilteredCommands } from './SlashMenu.js';

interface InputBoxProps {
  onSubmit: (value: string) => void;
  onSlashCommand: (command: string) => void;
  onMenuVisibleChange: (visible: boolean) => void;
  isStreaming: boolean;
  disableKeys?: boolean;
}

/**
 * 自定义文本输入框，方式完全参照 browser-cli 的成熟实现：
 * - 单个 useInput（isActive: !isStreaming），不使用 ref
 * - Ink 每次渲染重新注册回调，直接读 state 不会产生 stale closure
 * - 全局中断（Ctrl+C / Esc）由 app.tsx 的 useInput 处理，此处不重复
 */
export function InputBox({
  onSubmit,
  onSlashCommand,
  onMenuVisibleChange,
  isStreaming,
  disableKeys,
}: InputBoxProps) {
  const [value, setValue] = useState('');
  const [cursorPos, setCursorPos] = useState(0);
  const [menuVisible, setMenuVisible] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);

  const filteredCommands = useMemo(() => getFilteredCommands(value), [value]);
  const clampedIndex = Math.min(selectedIndex, Math.max(0, filteredCommands.length - 1));

  // 通知父组件菜单可见性变化（app.tsx 用于 Esc 冲突判断）
  useEffect(() => {
    onMenuVisibleChange(menuVisible);
  }, [menuVisible, onMenuVisibleChange]);

  // 唯一的输入处理 —— 参照 browser-cli
  useInput((input, key) => {
    // ── 斜杠菜单导航 ──
    if (menuVisible && filteredCommands.length > 0) {
      if (key.upArrow) {
        setSelectedIndex((prev) => Math.max(0, prev - 1));
        return;
      }
      if (key.downArrow) {
        setSelectedIndex((prev) => Math.min(filteredCommands.length - 1, prev + 1));
        return;
      }
      if (key.tab) {
        const selected = filteredCommands[clampedIndex];
        if (selected) {
          const newValue = selected.name + (selected.args ? ' ' : '');
          setValue(newValue);
          setCursorPos(newValue.length);
          if (!selected.args) {
            setMenuVisible(false);
          }
        }
        return;
      }
      if (key.return) {
        const selected = filteredCommands[clampedIndex];
        if (selected) {
          if (selected.args) {
            const newValue = selected.name + ' ';
            setValue(newValue);
            setCursorPos(newValue.length);
            setMenuVisible(false);
          } else {
            onSlashCommand(selected.name);
            setValue('');
            setCursorPos(0);
            setMenuVisible(false);
          }
        }
        return;
      }
      if (key.escape) {
        setMenuVisible(false);
        return;
      }
    }

    // ── 回车提交 ──
    if (key.return) {
      const trimmed = value.trim();
      if (!trimmed) return;

      if (trimmed.startsWith('/')) {
        onSlashCommand(trimmed);
      } else {
        onSubmit(trimmed);
      }
      setValue('');
      setCursorPos(0);
      setMenuVisible(false);
      return;
    }

    // ── Backspace / Delete ──
    if (key.backspace || key.delete) {
      if (cursorPos > 0) {
        const newValue = value.slice(0, cursorPos - 1) + value.slice(cursorPos);
        setValue(newValue);
        setCursorPos(cursorPos - 1);
      }
      return;
    }

    // ── 光标移动 ──
    if (key.leftArrow) {
      setCursorPos((prev) => Math.max(0, prev - 1));
      return;
    }
    if (key.rightArrow) {
      setCursorPos((prev) => Math.min(value.length, prev + 1));
      return;
    }

    // ── 普通字符输入（含粘贴）──
    if (input && !key.ctrl && !key.meta) {
      const newValue = value.slice(0, cursorPos) + input + value.slice(cursorPos);
      setValue(newValue);
      setCursorPos(cursorPos + input.length);

      // 斜杠菜单显隐
      if (newValue.startsWith('/')) {
        setMenuVisible(true);
        setSelectedIndex(0);
      } else {
        setMenuVisible(false);
      }
    }
  }, { isActive: !isStreaming && !disableKeys });

  const borderColor = isStreaming
    ? theme.colors.secondary
    : menuVisible
      ? theme.colors.primary
      : theme.colors.border;

  const promptColor = isStreaming ? theme.colors.secondary : theme.colors.primary;

  const beforeCursor = value.slice(0, cursorPos);
  const atCursor = value[cursorPos] || ' ';
  const afterCursor = value.slice(cursorPos + 1);

  const placeholder = isStreaming
    ? '执行中... Esc 中断'
    : '输入指令或 /';

  const showPlaceholder = value.length === 0;

  return (
    <Box flexDirection="column">
      {/* 斜杠菜单 */}
      <SlashMenu
        inputValue={value}
        selectedIndex={clampedIndex}
        visible={menuVisible}
      />

      {/* 输入框 */}
      <Box
        borderStyle="round"
        borderColor={borderColor}
        paddingX={1}
      >
        <Text color={promptColor} bold>
          {'>'}{' '}
        </Text>
        {showPlaceholder ? (
          <Text color={theme.colors.muted}>{placeholder}</Text>
        ) : (
          <Text>
            {beforeCursor}
            <Text backgroundColor={theme.colors.primary} color={theme.colors.background}>{atCursor}</Text>
            {afterCursor}
          </Text>
        )}
      </Box>
    </Box>
  );
}
