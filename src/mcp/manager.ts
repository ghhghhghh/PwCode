/**
 * MCP 服务器管理器
 * 管理内置 Playwright MCP 和用户自定义 MCP 服务器
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { resolveMCPEntry } from './utils.js';
import type { PwCodeConfig } from '../config/defaults.js';

export interface MCPServerInfo {
  name: string;
  transport: StdioClientTransport;
  client: Client;
  tools: any[];
}

export class MCPManager {
  private servers: Map<string, MCPServerInfo> = new Map();
  private toolIndex: Map<string, MCPServerInfo> = new Map();
  private config: PwCodeConfig;
  private playwrightEntry: string;

  constructor(config: PwCodeConfig) {
    this.config = config;

    // 动态解析 Playwright MCP 入口
    try {
      this.playwrightEntry = resolveMCPEntry('@executeautomation/playwright-mcp-server');
    } catch (error) {
      console.error('[MCP] 无法解析 Playwright MCP 入口:', error);
      this.playwrightEntry = '';
    }
  }

  /**
   * 启动所有 MCP 服务器
   */
  async startAll(): Promise<void> {
    // 启动内置 Playwright MCP（强制）
    await this.startPlaywright();

    // 启动用户自定义 MCP 服务器
    for (const serverPath of this.config.mcp_servers) {
      try {
        await this.startServer(serverPath);
      } catch (error) {
        console.error(`[MCP] 启动服务器失败 ${serverPath}:`, error);
      }
    }

    // 所有服务器启动后重建索引
    this.rebuildToolIndex();
  }

  /**
   * 启动内置 Playwright MCP 服务器
   */
  private async startPlaywright(): Promise<void> {
    if (!this.playwrightEntry) {
      console.warn('[MCP] Playwright MCP 入口未找到，跳过启动');
      return;
    }

    try {
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [this.playwrightEntry],
        env: {
          ...(process.env as Record<string, string>),
          HEADLESS: this.config.browser.headless ? 'true' : 'false',
        },
      });

      const client = new Client(
        { name: 'pwcode', version: '1.0.0' },
        { capabilities: {} }
      );

      await client.connect(transport);

      // 获取可用工具列表
      const toolsResult = await client.listTools();
      const tools = toolsResult.tools || [];

      this.servers.set('playwright', {
        name: 'playwright',
        transport,
        client,
        tools,
      });

      console.log(`[MCP] Playwright MCP 已启动，可用工具: ${tools.length}`);
    } catch (error) {
      console.error('[MCP] Playwright MCP 启动失败:', error);
    }
  }

  /**
   * 启动自定义 MCP 服务器
   */
  private async startServer(serverPath: string): Promise<void> {
    try {
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [serverPath],
        env: Object.assign({}, process.env) as Record<string, string>,
      });

      const client = new Client(
        { name: 'pwcode-custom', version: '1.0.0' },
        { capabilities: {} }
      );

      await client.connect(transport);

      const toolsResult = await client.listTools();
      const tools = toolsResult.tools || [];

      this.servers.set(serverPath, {
        name: serverPath,
        transport,
        client,
        tools,
      });

      console.log(`[MCP] 自定义服务器已启动: ${serverPath}，可用工具: ${tools.length}`);
    } catch (error) {
      console.error(`[MCP] 启动自定义服务器失败 ${serverPath}:`, error);
      throw error;
    }
  }

  /**
   * 停止所有服务器
   */
  async stopAll(): Promise<void> {
    for (const [name, server] of this.servers) {
      try {
        await server.client.close();
        console.log(`[MCP] 服务器已停止: ${name}`);
      } catch (error) {
        console.error(`[MCP] 停止服务器失败 ${name}:`, error);
      }
    }
    this.servers.clear();
    this.toolIndex.clear();
  }

  /**
   * 重建工具名 -> 服务器的索引（O(1) 查找）
   */
  private rebuildToolIndex(): void {
    this.toolIndex.clear();
    for (const server of this.servers.values()) {
      for (const tool of server.tools) {
        const qualifiedName = `${server.name}_${tool.name}`;
        if (!this.toolIndex.has(tool.name)) {
          this.toolIndex.set(tool.name, server);
        }
        this.toolIndex.set(qualifiedName, server);
      }
    }
  }

  /**
   * 获取所有可用工具
   */
  getAllTools(): any[] {
    const tools: any[] = [];
    for (const server of this.servers.values()) {
      tools.push(...server.tools);
    }
    return tools;
  }

  /**
   * 调用工具（通过索引 O(1) 查找）
   */
  async callTool(toolName: string, args: Record<string, any>): Promise<any> {
    const server = this.toolIndex.get(toolName);
    if (server) {
      return await server.client.callTool({ name: toolName, arguments: args });
    }

    // 索引未命中，尝试刷新后重试（可能工具列表已更新）
    this.rebuildToolIndex();
    const retriedServer = this.toolIndex.get(toolName);
    if (retriedServer) {
      return await retriedServer.client.callTool({ name: toolName, arguments: args });
    }

    throw new Error(`工具未找到: ${toolName}`);
  }

  /**
   * 获取 Playwright 客户端
   */
  getPlaywrightClient(): Client | null {
    const server = this.servers.get('playwright');
    return server?.client || null;
  }

  /**
   * 检查服务器是否运行
   */
  isRunning(name: string): boolean {
    return this.servers.has(name);
  }
}
