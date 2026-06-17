/**
 * ModelManager - 模型管理组件
 * 支持：
 * - 显示当前所有已配置模型
 * - 选择模型切换默认
 * - 添加新模型
 * - 删除模型
 */

import React, { useState, useCallback } from 'react';
import { Box, Text, useInput } from 'ink';
import { theme } from '../theme.js';
import type { PwCodeConfig, ModelProviderConfig } from '../../config/defaults.js';

interface ModelManagerProps {
  config: PwCodeConfig;
  onSelectModel: (provider: string, model: string) => void;
  onAddModel: (provider: string, baseUrl: string, apiKey: string, model: string) => void;
  onDeleteModel: (provider: string, model: string) => void;
  onUpdateKey?: (provider: string, apiKey: string) => void;
  onClose: () => void;
}

type ViewMode = 'list' | 'add_provider' | 'add_url' | 'add_key' | 'add_model' | 'confirm' | 'update_key';

export function ModelManager({
  config,
  onSelectModel,
  onAddModel,
  onDeleteModel,
  onUpdateKey,
  onClose,
}: ModelManagerProps) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [viewMode, setViewMode] = useState<ViewMode>('list');
  const [inputValue, setInputValue] = useState('');

  // 新模型表单状态
  const [newProvider, setNewProvider] = useState('');
  const [newBaseUrl, setNewBaseUrl] = useState('');
  const [newApiKey, setNewApiKey] = useState('');
  const [newModelName, setNewModelName] = useState('');
  const [updateProvider, setUpdateProvider] = useState('');

  // 获取所有模型列表
  const allModels = Object.entries(config.model.providers).flatMap(([providerName, provider]) =>
    provider.models.map(model => ({
      provider: providerName,
      model,
      isDefault: model === config.model.default && providerName === config.model.provider,
    }))
  );

  // 添加新模型选项
  const menuItems = [
    ...allModels.map(m => ({
      label: `${m.isDefault ? '[当前] ' : ''}${m.model} (${m.provider})`,
      action: 'select' as const,
      data: m,
    })),
    { label: '[添加新模型]', action: 'add' as const, data: null },
    { label: '[返回]', action: 'close' as const, data: null },
  ];

  // 处理列表模式输入
  useInput((input, key) => {
    if (viewMode === 'list') {
      if (key.escape || input === 'q') {
        onClose();
        return;
      }

      if (key.upArrow || input === 'k') {
        setSelectedIndex(prev => Math.max(0, prev - 1));
        return;
      }

      if (key.downArrow || input === 'j') {
        setSelectedIndex(prev => Math.min(menuItems.length - 1, prev + 1));
        return;
      }

      if (key.return) {
        const item = menuItems[selectedIndex];
        if (!item) return;

        if (item.action === 'select' && item.data) {
          onSelectModel(item.data.provider, item.data.model);
          onClose();
        } else if (item.action === 'add') {
          setViewMode('add_provider');
          setInputValue('');
        } else if (item.action === 'close') {
          onClose();
        }
        return;
      }

      // 删除模型 (d 键)
      if (input === 'd' && selectedIndex < allModels.length) {
        const model = allModels[selectedIndex];
        if (model && !model.isDefault) {
          onDeleteModel(model.provider, model.model);
        }
        return;
      }

      // 更新 API Key (u 键)
      if (input === 'u' && selectedIndex < allModels.length) {
        const model = allModels[selectedIndex];
        if (model) {
          setUpdateProvider(model.provider);
          setViewMode('update_key');
          setInputValue('');
        }
        return;
      }
    }

    // 输入模式
    if (viewMode !== 'list') {
      if (key.escape) {
        setViewMode('list');
        setInputValue('');
        return;
      }

      if (key.return) {
        handleInputSubmit();
        return;
      }

      if (key.backspace) {
        setInputValue(prev => prev.slice(0, -1));
        return;
      }

      if (input && !key.ctrl && !key.meta) {
        setInputValue(prev => prev + input);
      }
    }
  });

  // 处理输入提交
  const handleInputSubmit = useCallback(() => {
    switch (viewMode) {
      case 'add_provider':
        setNewProvider(inputValue || 'openai');
        setViewMode('add_url');
        setInputValue('');
        break;

      case 'add_url':
        setNewBaseUrl(inputValue || 'https://api.openai.com/v1');
        setViewMode('add_key');
        setInputValue('');
        break;

      case 'add_key':
        setNewApiKey(inputValue);
        setViewMode('add_model');
        setInputValue('');
        break;

      case 'add_model':
        setNewModelName(inputValue);
        setViewMode('confirm');
        setInputValue('');
        break;

      case 'confirm':
        if (inputValue === 'y' || inputValue === 'Y' || inputValue === '') {
          onAddModel(newProvider, newBaseUrl, newApiKey, newModelName);
          setViewMode('list');
        } else {
          setViewMode('list');
        }
        setInputValue('');
        break;

      case 'update_key':
        if (inputValue && onUpdateKey) {
          onUpdateKey(updateProvider, inputValue);
        }
        setViewMode('list');
        setInputValue('');
        break;
    }
  }, [viewMode, inputValue, newProvider, newBaseUrl, newApiKey, newModelName, updateProvider, onAddModel, onUpdateKey]);

  // 渲染输入提示
  const renderInputPrompt = () => {
    switch (viewMode) {
      case 'add_provider':
        return (
          <Box flexDirection="column">
            <Text color={theme.colors.primary}>添加新模型 - 步骤 1/4</Text>
            <Text color={theme.colors.muted}>请输入 LLM 提供商名称:</Text>
            <Text color={theme.colors.muted}>  (例如: openai, anthropic, ollama, 自定义名称)</Text>
            <Text color={theme.colors.muted}>  直接回车使用默认: openai</Text>
            <Box marginTop={1}>
              <Text color={theme.colors.primary}>{'> '}</Text>
              <Text color={theme.colors.foreground}>{inputValue || '_'}</Text>
            </Box>
          </Box>
        );

      case 'add_url':
        return (
          <Box flexDirection="column">
            <Text color={theme.colors.primary}>添加新模型 - 步骤 2/4</Text>
            <Text color={theme.colors.muted}>提供商: {newProvider}</Text>
            <Text color={theme.colors.muted}>请输入 API 地址:</Text>
            <Text color={theme.colors.muted}>  直接回车使用默认: https://api.openai.com/v1</Text>
            <Box marginTop={1}>
              <Text color={theme.colors.primary}>{'> '}</Text>
              <Text color={theme.colors.foreground}>{inputValue || '_'}</Text>
            </Box>
          </Box>
        );

      case 'add_key':
        return (
          <Box flexDirection="column">
            <Text color={theme.colors.primary}>添加新模型 - 步骤 3/4</Text>
            <Text color={theme.colors.muted}>提供商: {newProvider}</Text>
            <Text color={theme.colors.muted}>API 地址: {newBaseUrl}</Text>
            <Text color={theme.colors.muted}>请输入 API Key:</Text>
            <Text color={theme.colors.muted}>  (输入后将安全存储)</Text>
            <Box marginTop={1}>
              <Text color={theme.colors.primary}>{'> '}</Text>
              <Text color={theme.colors.foreground}>{'*'.repeat(inputValue.length) || '_'}</Text>
            </Box>
          </Box>
        );

      case 'add_model':
        return (
          <Box flexDirection="column">
            <Text color={theme.colors.primary}>添加新模型 - 步骤 4/4</Text>
            <Text color={theme.colors.muted}>提供商: {newProvider}</Text>
            <Text color={theme.colors.muted}>API 地址: {newBaseUrl}</Text>
            <Text color={theme.colors.muted}>API Key: {'*'.repeat(newApiKey.length)}</Text>
            <Text color={theme.colors.muted}>请输入模型名称:</Text>
            <Text color={theme.colors.muted}>  (例如: gpt-4o, claude-3-opus, qwen2:7b)</Text>
            <Box marginTop={1}>
              <Text color={theme.colors.primary}>{'> '}</Text>
              <Text color={theme.colors.foreground}>{inputValue || '_'}</Text>
            </Box>
          </Box>
        );

      case 'confirm':
        return (
          <Box flexDirection="column">
            <Text color={theme.colors.primary}>确认添加模型</Text>
            <Box flexDirection="column" paddingX={2} paddingY={1} borderStyle="single" borderColor={theme.colors.border}>
              <Text color={theme.colors.foreground}>提供商: {newProvider}</Text>
              <Text color={theme.colors.foreground}>API 地址: {newBaseUrl}</Text>
              <Text color={theme.colors.foreground}>API Key: {'*'.repeat(newApiKey.length)}</Text>
              <Text color={theme.colors.foreground}>模型名称: {newModelName}</Text>
            </Box>
            <Text color={theme.colors.muted}>确认添加? (Y/n): </Text>
            <Box marginTop={1}>
              <Text color={theme.colors.primary}>{'> '}</Text>
              <Text color={theme.colors.foreground}>{inputValue || '_'}</Text>
            </Box>
          </Box>
        );

      case 'update_key':
        return (
          <Box flexDirection="column">
            <Text color={theme.colors.primary}>更新 API Key</Text>
            <Text color={theme.colors.muted}>提供商: {updateProvider}</Text>
            <Text color={theme.colors.muted}>当前 API Key: ***{config.model.providers[updateProvider]?.api_key?.slice(-4) || '未设置'}</Text>
            <Text color={theme.colors.muted}>请输入新的 API Key:</Text>
            <Box marginTop={1}>
              <Text color={theme.colors.primary}>{'> '}</Text>
              <Text color={theme.colors.foreground}>{'*'.repeat(inputValue.length) || '_'}</Text>
            </Box>
          </Box>
        );

      default:
        return null;
    }
  };

  // 列表模式
  if (viewMode === 'list') {
    return (
      <Box flexDirection="column" borderStyle="round" borderColor={theme.colors.primary} paddingX={1}>
        <Box marginBottom={1}>
          <Text color={theme.colors.primary} bold>
            {'>>'} 模型管理 {'<<'}
          </Text>
        </Box>

        <Box marginBottom={1}>
          <Text color={theme.colors.muted}>当前默认模型: </Text>
          <Text color={theme.colors.success}>{config.model.default}</Text>
          <Text color={theme.colors.muted}> ({config.model.provider})</Text>
        </Box>

        <Box>
          <Text color={theme.colors.border}>{'─'.repeat(50)}</Text>
        </Box>

        <Box flexDirection="column" paddingY={1}>
          {menuItems.map((item, index) => (
            <Box key={index}>
              <Text
                color={index === selectedIndex ? theme.colors.primary : theme.colors.foreground}
                bold={index === selectedIndex}
              >
                {index === selectedIndex ? ' > ' : '   '}
                {item.label}
              </Text>
              {item.action === 'select' && item.data && (
                <Text color={theme.colors.muted}>
                  {item.data.isDefault ? ' (当前)' : ' (d 删除, u 更新Key)'}
                </Text>
              )}
            </Box>
          ))}
        </Box>

        <Box>
          <Text color={theme.colors.border}>{'─'.repeat(50)}</Text>
        </Box>

        <Box>
          <Text color={theme.colors.muted}>
            上/下: 选择 | 回车: 确认 | d: 删除 | u: 更新Key | Esc: 返回
          </Text>
        </Box>
      </Box>
    );
  }

  // 输入模式
  return (
    <Box flexDirection="column" borderStyle="round" borderColor={theme.colors.primary} paddingX={1} paddingY={1}>
      {renderInputPrompt()}
      <Box marginTop={1}>
        <Text color={theme.colors.muted}>回车: 继续 | Esc: 取消</Text>
      </Box>
    </Box>
  );
}
