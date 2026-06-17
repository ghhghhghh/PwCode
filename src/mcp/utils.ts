/**
 * MCP 工具函数
 * 动态解析 MCP 服务器入口
 */

import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';

const localRequire = createRequire(import.meta.url);

/**
 * 动态解析 MCP 服务器的入口文件
 * 确保版本升级后依然可用
 */
export function resolveMCPEntry(packageName: string): string {
  try {
    const pkgJsonPath = localRequire.resolve(`${packageName}/package.json`);
    const pkgJson = localRequire(pkgJsonPath);

    if (pkgJson.bin) {
      const binPath = typeof pkgJson.bin === 'string'
        ? pkgJson.bin
        : Object.values(pkgJson.bin)[0];
      return resolve(dirname(pkgJsonPath), binPath as string);
    }

    if (pkgJson.main) {
      return localRequire.resolve(packageName);
    }

    throw new Error(`Cannot find entry for ${packageName}`);
  } catch (error) {
    throw new Error(`Failed to resolve MCP entry for ${packageName}: ${error}`);
  }
}

/**
 * 解析环境变量引用
 */
export function resolveEnvVar(value: string): string {
  return value.replace(/\$\{(\w+)\}/g, (_, key) => process.env[key] || '');
}
