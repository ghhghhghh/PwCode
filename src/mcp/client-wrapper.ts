/**
 * MCP 客户端封装
 * 提供简化的工具调用接口
 */

import type { MCPManager } from './manager.js';

export interface ToolCallResult {
  success: boolean;
  data?: any;
  error?: string;
}

export class MCPClientWrapper {
  private manager: MCPManager;

  constructor(manager: MCPManager) {
    this.manager = manager;
  }

  /**
   * 浏览器导航
   */
  async navigate(url: string): Promise<ToolCallResult> {
    try {
      const result = await this.manager.callTool('browser_navigate', { url });
      return { success: true, data: result };
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  }

  /**
   * 点击元素
   */
  async click(ref: string): Promise<ToolCallResult> {
    try {
      const result = await this.manager.callTool('browser_click', { ref });
      return { success: true, data: result };
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  }

  /**
   * 输入文本
   */
  async type(ref: string, text: string): Promise<ToolCallResult> {
    try {
      const result = await this.manager.callTool('browser_type', { ref, text });
      return { success: true, data: result };
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  }

  /**
   * 获取页面快照
   */
  async snapshot(): Promise<ToolCallResult> {
    try {
      const result = await this.manager.callTool('browser_snapshot', {});
      return { success: true, data: result };
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  }

  /**
   * 截图
   */
  async screenshot(): Promise<ToolCallResult> {
    try {
      const result = await this.manager.callTool('browser_screenshot', {});
      return { success: true, data: result };
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  }

  /**
   * 通用工具调用
   */
  async callTool(name: string, args: Record<string, any>): Promise<ToolCallResult> {
    try {
      const result = await this.manager.callTool(name, args);
      return { success: true, data: result };
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  }
}
