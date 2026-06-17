/**
 * 日志工具
 */

import { theme } from '../ui/theme.js';

export enum LogLevel {
  DEBUG = 0,
  INFO = 1,
  WARN = 2,
  ERROR = 3,
}

let currentLogLevel: LogLevel = LogLevel.INFO;

export function setLogLevel(level: LogLevel): void {
  currentLogLevel = level;
}

export function debug(message: string, ...args: any[]): void {
  if (currentLogLevel <= LogLevel.DEBUG) {
    console.log(`${theme.symbols.info} [DEBUG] ${message}`, ...args);
  }
}

export function info(message: string, ...args: any[]): void {
  if (currentLogLevel <= LogLevel.INFO) {
    console.log(`${theme.symbols.info} ${message}`, ...args);
  }
}

export function warn(message: string, ...args: any[]): void {
  if (currentLogLevel <= LogLevel.WARN) {
    console.warn(`${theme.symbols.warning} ${message}`, ...args);
  }
}

export function error(message: string, ...args: any[]): void {
  if (currentLogLevel <= LogLevel.ERROR) {
    console.error(`${theme.symbols.error} ${message}`, ...args);
  }
}

export function tool(name: string, message: string): void {
  console.log(`${theme.symbols.tool} [${name}] ${message}`);
}

export function success(message: string): void {
  console.log(`${theme.symbols.success} ${message}`);
}

export function user(message: string): void {
  console.log(`${theme.symbols.user} ${message}`);
}

export function assistant(message: string): void {
  console.log(`${theme.symbols.assistant} ${message}`);
}
