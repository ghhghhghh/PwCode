/**
 * PwCode 配置加载器
 * 支持 YAML 配置文件加载和热重载
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { getDefaultConfig, type PwCodeConfig } from './defaults.js';

const CONFIG_DIR = join(homedir(), '.pwcode');
const CONFIG_FILE = join(CONFIG_DIR, 'config.yaml');

export class ConfigLoader {
  private config: PwCodeConfig;
  private configPath: string;

  constructor(configPath?: string) {
    this.configPath = configPath || CONFIG_FILE;
    this.config = getDefaultConfig();
  }

  /**
   * 加载配置文件
   */
  load(): PwCodeConfig {
    try {
      if (existsSync(this.configPath)) {
        const content = readFileSync(this.configPath, 'utf-8');
        const parsed = parseYaml(content);
        this.config = this.mergeConfig(getDefaultConfig(), parsed);
      } else {
        // 首次运行，创建默认配置
        this.save(this.config);
      }
    } catch (error) {
      console.error(`[PwCode] 配置加载失败，使用默认配置: ${error}`);
    }

    // 处理环境变量
    this.resolveEnvVars();

    return this.config;
  }

  /**
   * 保存配置到文件
   */
  save(config: PwCodeConfig): void {
    try {
      const dir = dirname(this.configPath);
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true });
      }

      const content = stringifyYaml(config, {
        indent: 2,
        lineWidth: 120,
      });

      writeFileSync(this.configPath, content, 'utf-8');
      this.config = config;
    } catch (error) {
      console.error(`[PwCode] 配置保存失败: ${error}`);
    }
  }

  /**
   * 获取当前配置
   */
  getConfig(): PwCodeConfig {
    return this.config;
  }

  /**
   * 更新配置
   */
  update(partial: Partial<PwCodeConfig>): void {
    this.config = this.mergeConfig(this.config, partial);
    this.save(this.config);
  }

  /**
   * 深度合并配置
   */
  private mergeConfig(base: any, override: any): any {
    if (!override) return base;
    if (typeof base !== 'object' || typeof override !== 'object') {
      return override;
    }

    const result = { ...base };
    for (const key of Object.keys(override)) {
      if (key in base && typeof base[key] === 'object' && !Array.isArray(base[key])) {
        result[key] = this.mergeConfig(base[key], override[key]);
      } else {
        result[key] = override[key];
      }
    }
    return result;
  }

  /**
   * 解析环境变量引用
   */
  private resolveEnvVars(): void {
    const resolve = (obj: any): any => {
      if (typeof obj === 'string') {
        return obj.replace(/\$\{(\w+)\}/g, (_, key) => process.env[key] || '');
      }
      if (Array.isArray(obj)) {
        return obj.map(resolve);
      }
      if (typeof obj === 'object' && obj !== null) {
        const result: any = {};
        for (const [key, value] of Object.entries(obj)) {
          result[key] = resolve(value);
        }
        return result;
      }
      return obj;
    };

    this.config = resolve(this.config);
  }
}

// 单例
let loader: ConfigLoader | null = null;

export function getConfigLoader(configPath?: string): ConfigLoader {
  if (!loader) {
    loader = new ConfigLoader(configPath);
  }
  return loader;
}

export function loadConfig(configPath?: string): PwCodeConfig {
  return getConfigLoader(configPath).load();
}
