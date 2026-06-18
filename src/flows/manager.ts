/**
 * Flow 管理器 - 流程的存储、加载、列表、删除、导出
 * 供 TUI (app.tsx) 和 CLI (index.ts) 共用
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, unlinkSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

export interface FlowElementInfo {
  tag?: string;
  role?: string;
  name?: string;
  testId?: string;
  placeholder?: string;
  text?: string;
  ariaLabel?: string;
}

export interface FlowStep {
  tool: string;
  args: Record<string, any>;
  element?: FlowElementInfo;
}

export interface Flow {
  name: string;
  description: string;
  steps: FlowStep[];
  created: string;
}

function getFlowsDir(storagePath?: string): string {
  return (storagePath || '~/.pwcode/flows').replace('~', homedir());
}

export function saveFlow(storagePath: string, flow: Flow): void {
  const dir = getFlowsDir(storagePath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${flow.name}.json`), JSON.stringify(flow, null, 2), 'utf-8');
}

export function loadFlow(storagePath: string, name: string): Flow | null {
  const path = join(getFlowsDir(storagePath), `${name}.json`);
  if (!existsSync(path)) return null;
  try { return JSON.parse(readFileSync(path, 'utf-8')); } catch { return null; }
}

export function listFlows(storagePath: string): Flow[] {
  const dir = getFlowsDir(storagePath);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter(f => f.endsWith('.json'))
    .map(f => {
      try { return JSON.parse(readFileSync(join(dir, f), 'utf-8')) as Flow; }
      catch { return null; }
    })
    .filter(Boolean) as Flow[];
}

export function deleteFlow(storagePath: string, name: string): boolean {
  const path = join(getFlowsDir(storagePath), `${name}.json`);
  if (!existsSync(path)) return false;
  try { unlinkSync(path); return true; } catch { return false; }
}

export function renameFlow(storagePath: string, oldName: string, newName: string): boolean {
  const dir = getFlowsDir(storagePath);
  const oldPath = join(dir, `${oldName}.json`);
  const newPath = join(dir, `${newName}.json`);
  if (!existsSync(oldPath) || existsSync(newPath)) return false;
  try {
    const flow = JSON.parse(readFileSync(oldPath, 'utf-8')) as Flow;
    flow.name = newName;
    writeFileSync(newPath, JSON.stringify(flow, null, 2), 'utf-8');
    unlinkSync(oldPath);
    return true;
  } catch { return false; }
}

/**
 * 从 snapshot 文本中解析 ref → 元素信息映射
 * 支持多种常见的 Playwright MCP snapshot 格式
 */
export function parseSnapshotRefs(snapshotText: string): Map<string, FlowElementInfo> {
  const map = new Map<string, FlowElementInfo>();
  const lines = snapshotText.split('\n');

  for (const line of lines) {
    const info: FlowElementInfo = {};

    // 尝试匹配各种 snapshot 格式

    // [ref=e42] button "Submit"
    let m = line.match(/\[ref=(\w+)\]\s+(\w+)\s+"([^"]*)"/);
    if (m) {
      info.tag = m[2].toLowerCase();
      info.role = m[2].toLowerCase();
      info.name = m[3];
      map.set(m[1], info);
      continue;
    }

    // - button "Submit" [ref=e42]
    m = line.match(/-\s+(\w+)\s+"([^"]*)"\s+\[ref=(\w+)\]/);
    if (m) {
      info.tag = m[1].toLowerCase();
      info.role = m[1].toLowerCase();
      info.name = m[2];
      map.set(m[3], info);
      continue;
    }

    // ref=e42 button "Submit"
    m = line.match(/ref=(\w+)\s+(\w+)\s+"([^"]*)"/);
    if (m) {
      info.tag = m[2].toLowerCase();
      info.role = m[2].toLowerCase();
      info.name = m[3];
      map.set(m[1], info);
      continue;
    }

    // [ref=e42] textbox placeholder="Search..." aria-label="..."
    m = line.match(/\[ref=(\w+)\]\s+(\w+)(.*)/);
    if (m) {
      const refId = m[1];
      const role = m[2].toLowerCase();
      const rest = m[3] || '';
      info.tag = role;
      info.role = role;

      const placeholderMatch = rest.match(/placeholder="([^"]*)"/);
      if (placeholderMatch) info.placeholder = placeholderMatch[1];

      const ariaLabelMatch = rest.match(/aria-label="([^"]*)"/);
      if (ariaLabelMatch) info.ariaLabel = ariaLabelMatch[1];

      const nameMatch = rest.match(/^"([^"]*)"/);
      if (nameMatch) info.name = nameMatch[1];

      if (!info.name && !info.placeholder && !info.ariaLabel) {
        info.text = rest.trim() || undefined;
      }

      map.set(refId, info);
      continue;
    }
  }

  return map;
}

/**
 * 从原始选择器字符串中提取信息，区分 CSS 选择器、MCP 文本选择器、纯文本
 *
 * 返回:
 *   - type: 'css' (CSS 选择器) | 'text' (纯文本/可提取文本) | 'role_text' (role+text 组合)
 *   - value: 提取出的值
 *   - role: 仅 role_text 时的角色名
 */
function parseRawSelector(raw: string): { type: 'css' | 'text' | 'role_text'; value: string; role?: string } {
  if (!raw) return { type: 'text', value: '' };

  // MCP :text("xxx") 格式
  const textMatch = raw.match(/^:text\("(.+?)"\)$/);
  if (textMatch) return { type: 'text', value: textMatch[1] };

  // MCP tag:has-text("xxx") 格式，如 button:has-text("搜索")
  const roleTextMatch = raw.match(/^(\w+):has-text\("(.+?)"\)$/);
  if (roleTextMatch) return { type: 'role_text', value: roleTextMatch[2], role: roleTextMatch[1] };

  // CSS 选择器特征: 包含 [, ., #, >, ~, +, :, *, |, ^, $
  if (/[[\].#>~+*|^$:=]/.test(raw)) return { type: 'css', value: raw };

  // 默认为纯文本
  return { type: 'text', value: raw };
}

/** 根据 FlowElementInfo 生成 TypeScript Playwright 定位器 */
function tsLocator(step: FlowStep): string {
  const e = step.element;
  const fallback = step.args.ref || step.args.selector || '';

  if (!e || (!e.testId && !e.role && !e.name && !e.placeholder && !e.ariaLabel && !e.text)) {
    // 无稳定元素信息，根据原始选择器类型生成
    const parsed = parseRawSelector(fallback);
    if (parsed.type === 'css') return `page.locator(${JSON.stringify(parsed.value)})`;
    if (parsed.type === 'role_text') return `page.getByRole(${JSON.stringify(parsed.role)}, { name: ${JSON.stringify(parsed.value)} })`;
    return `page.getByText(${JSON.stringify(parsed.value)})`;
  }

  if (e.testId) return `page.getByTestId(${JSON.stringify(e.testId)})`;
  if (e.role && e.name) return `page.getByRole(${JSON.stringify(e.role)}, { name: ${JSON.stringify(e.name)} })`;
  if (e.placeholder) return `page.getByPlaceholder(${JSON.stringify(e.placeholder)})`;
  if (e.ariaLabel) return `page.getByLabel(${JSON.stringify(e.ariaLabel)})`;
  if (e.name) return `page.getByText(${JSON.stringify(e.name)})`;
  if (e.text) return `page.getByText(${JSON.stringify(e.text)})`;
  return `page.locator(${JSON.stringify(fallback)})`;
}

/** 根据 FlowElementInfo 生成 Python Playwright 定位器 */
function pyLocator(step: FlowStep): string {
  const e = step.element;
  const fallback = step.args.ref || step.args.selector || '';

  if (!e || (!e.testId && !e.role && !e.name && !e.placeholder && !e.ariaLabel && !e.text)) {
    // 无稳定元素信息，根据原始选择器类型生成
    const parsed = parseRawSelector(fallback);
    if (parsed.type === 'css') return `page.locator(${JSON.stringify(parsed.value)})`;
    if (parsed.type === 'role_text') return `page.get_by_role(${JSON.stringify(parsed.role)}, name=${JSON.stringify(parsed.value)})`;
    return `page.get_by_text(${JSON.stringify(parsed.value)})`;
  }

  if (e.testId) return `page.get_by_test_id(${JSON.stringify(e.testId)})`;
  if (e.role && e.name) return `page.get_by_role(${JSON.stringify(e.role)}, name=${JSON.stringify(e.name)})`;
  if (e.placeholder) return `page.get_by_placeholder(${JSON.stringify(e.placeholder)})`;
  if (e.ariaLabel) return `page.get_by_label(${JSON.stringify(e.ariaLabel)})`;
  if (e.name) return `page.get_by_text(${JSON.stringify(e.name)})`;
  if (e.text) return `page.get_by_text(${JSON.stringify(e.text)})`;
  return `page.locator(${JSON.stringify(fallback)})`;
}

/**
 * 从 Flow 生成 Playwright 脚本
 * - todo_write 步骤转为有意义的步骤注释（队列式对齐到下一个操作）
 * - 优先使用 FlowStep.element 中的稳定属性
 * - 跳过 snapshot/visible_text（只读操作）、空 evaluate、内部工具
 * - Python 脚本所有异步调用添加 await
 */
export function generatePlaywrightScript(flow: Flow, lang: string): string {
  const isPy = lang === 'py';
  const cmt = isPy ? '#' : '//';
  const sc = isPy ? '' : ';';
  const lines: string[] = [];

  // 内部工具集合：不出现在脚本中
  const INTERNAL_TOOLS = new Set([
    'todo_write', 'todo_read', 'playwright_visible_html', 'playwright_snapshot', 'playwright_visible_text',
  ]);

  // 队列式步骤注释：todo_write 中的 in_progress 描述存入队列，
  // 遇到下一个真实操作时弹出作为注释，确保注释与代码行对齐
  const pendingDescs: string[] = [];
  const seen = new Set<string>();

  for (const s of flow.steps) {
    // 提取 todo_write 中新的 in_progress 描述
    if (s.tool === 'todo_write' && s.args.todos && Array.isArray(s.args.todos)) {
      for (const todo of s.args.todos) {
        if (todo.status === 'in_progress' && !seen.has(todo.description)) {
          seen.add(todo.description);
          pendingDescs.push(todo.description);
        }
      }
      continue;
    }

    // 跳过内部工具
    if (INTERNAL_TOOLS.has(s.tool)) continue;

    const a = s.args;
    let code: string | null = null;

    if (s.tool.includes('navigate')) {
      code = `await page.goto(${JSON.stringify(a.url || '')})${sc}`;
    } else if (s.tool.includes('click')) {
      code = `await ${isPy ? pyLocator(s) : tsLocator(s)}.click()${sc}`;
    } else if (s.tool.includes('fill')) {
      code = `await ${isPy ? pyLocator(s) : tsLocator(s)}.fill(${JSON.stringify(a.value || '')})${sc}`;
    } else if (s.tool.includes('type')) {
      code = `await ${isPy ? pyLocator(s) : tsLocator(s)}.type(${JSON.stringify(a.text || a.value || '')})${sc}`;
    } else if (s.tool.includes('evaluate') && a.expression) {
      code = `await page.evaluate(${JSON.stringify(a.expression)})${sc}`;
    } else if (s.tool.includes('screenshot')) {
      code = isPy
        ? `await page.screenshot(path="screenshot.png")`
        : `await page.screenshot({ path: 'screenshot.png' });`;
    } else if (!s.tool.includes('evaluate')) {
      // 未知工具输出为注释（空 evaluate 静默跳过）
      code = `${cmt} ${s.tool}(${JSON.stringify(a)})`;
    }

    if (code !== null) {
      // 弹出待输出的步骤描述作为注释
      if (pendingDescs.length > 0) {
        lines.push(`${cmt} Step ${lines.filter(l => l.startsWith(cmt + ' Step')).length + 1}: ${pendingDescs.shift()}`);
      }
      lines.push(code);
    }
  }

  if (isPy) {
    return `# Auto-generated by PwCode - Flow: ${flow.name}
import asyncio
from playwright.async_api import async_playwright

async def main():
    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=False)
        page = await browser.new_page()
${lines.map(l => '        ' + l).join('\n')}
        await browser.close()

asyncio.run(main())
`;
  }

  // TypeScript (default)
  return `// Auto-generated by PwCode - Flow: ${flow.name}
import { chromium } from 'playwright';

async function main() {
  const browser = await chromium.launch({ headless: false });
  const page = await browser.newPage();
${lines.map(l => '  ' + l).join('\n')}
  await browser.close();
}

main();
`;
}
