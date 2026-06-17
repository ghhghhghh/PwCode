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

/** 根据 FlowElementInfo 生成 TypeScript Playwright 定位器 */
function tsLocator(step: FlowStep): string {
  const e = step.element;
  const fallback = step.args.ref || step.args.selector || '';

  if (!e) return `page.getByText(${JSON.stringify(fallback)})`;

  if (e.testId) return `page.getByTestId(${JSON.stringify(e.testId)})`;
  if (e.role && e.name) return `page.getByRole(${JSON.stringify(e.role)}, { name: ${JSON.stringify(e.name)} })`;
  if (e.placeholder) return `page.getByPlaceholder(${JSON.stringify(e.placeholder)})`;
  if (e.ariaLabel) return `page.getByLabel(${JSON.stringify(e.ariaLabel)})`;
  if (e.name) return `page.getByText(${JSON.stringify(e.name)})`;
  if (e.text) return `page.getByText(${JSON.stringify(e.text)})`;
  return `page.getByText(${JSON.stringify(fallback)})`;
}

/** 根据 FlowElementInfo 生成 Python Playwright 定位器 */
function pyLocator(step: FlowStep): string {
  const e = step.element;
  const fallback = step.args.ref || step.args.selector || '';

  if (!e) return `page.get_by_text(${JSON.stringify(fallback)})`;

  if (e.testId) return `page.get_by_test_id(${JSON.stringify(e.testId)})`;
  if (e.role && e.name) return `page.get_by_role(${JSON.stringify(e.role)}, name=${JSON.stringify(e.name)})`;
  if (e.placeholder) return `page.get_by_placeholder(${JSON.stringify(e.placeholder)})`;
  if (e.ariaLabel) return `page.get_by_label(${JSON.stringify(e.ariaLabel)})`;
  if (e.name) return `page.get_by_text(${JSON.stringify(e.name)})`;
  if (e.text) return `page.get_by_text(${JSON.stringify(e.text)})`;
  return `page.get_by_text(${JSON.stringify(fallback)})`;
}

/**
 * 从 todo_write 调用中提取步骤标签映射
 * 返回 stepIndex → 步骤描述 的映射
 */
function extractStepLabels(flow: Flow): Map<number, string> {
  const stepLabels = new Map<number, string>();
  const seen = new Set<string>();
  let stepIndex = 0;

  for (const s of flow.steps) {
    if (s.tool === 'todo_write' && s.args.todos && Array.isArray(s.args.todos)) {
      for (const todo of s.args.todos) {
        if (todo.status === 'in_progress' && !seen.has(todo.description)) {
          seen.add(todo.description);
          stepLabels.set(stepIndex++, todo.description);
        }
      }
    }
  }

  return stepLabels;
}

/**
 * 从 Flow 生成 Playwright 脚本
 * - todo_write 步骤转为有意义的步骤注释
 * - 优先使用 FlowStep.element 中的稳定属性
 * - 跳过无用的 evaluate 和内部工具调用
 */
export function generatePlaywrightScript(flow: Flow, lang: string): string {
  const stepLabels = extractStepLabels(flow);

  if (lang === 'py') {
    const lines: string[] = [];
    const emitted = new Set<number>();
    let si = 0;

    for (const s of flow.steps) {
      if (s.tool === 'todo_write') {
        if (stepLabels.has(si) && !emitted.has(si)) {
          lines.push(`        # Step ${si + 1}: ${stepLabels.get(si)}`);
          emitted.add(si);
        }
        si++;
        continue;
      }

      const a = s.args;
      if (s.tool.includes('navigate')) lines.push(`        page.goto(${JSON.stringify(a.url || '')})`);
      else if (s.tool.includes('click')) lines.push(`        ${pyLocator(s)}.click()`);
      else if (s.tool.includes('fill')) lines.push(`        ${pyLocator(s)}.fill(${JSON.stringify(a.value || '')})`);
      else if (s.tool.includes('type')) lines.push(`        ${pyLocator(s)}.type(${JSON.stringify(a.text || a.value || '')})`);
      else if (s.tool.includes('snapshot') || s.tool.includes('visible_text')) lines.push(`        page.content()`);
      else if (s.tool.includes('evaluate') && a.expression) lines.push(`        page.evaluate(${JSON.stringify(a.expression)})`);
      else if (s.tool.includes('screenshot')) lines.push(`        page.screenshot(path="screenshot.png")`);

      // silently skip: todo, empty evaluate, visible_html (duplicates snapshot), internal tools
      else if (!s.tool.includes('todo') && !s.tool.includes('evaluate') && !s.tool.includes('visible_html') && !s.tool.includes('visible_text')) lines.push(`        # ${s.tool}(${JSON.stringify(a)})`);
    }

    return `# Auto-generated by PwCode - Flow: ${flow.name}
import asyncio
from playwright.async_api import async_playwright

async def main():
    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=False)
        page = await browser.new_page()
${lines.join('\n')}
        await browser.close()

asyncio.run(main())
`;
  }

  // TypeScript (default)
  const lines: string[] = [];
  const emitted = new Set<number>();
  let si = 0;

  for (const s of flow.steps) {
    if (s.tool === 'todo_write') {
      if (stepLabels.has(si) && !emitted.has(si)) {
        lines.push(`  // Step ${si + 1}: ${stepLabels.get(si)}`);
        emitted.add(si);
      }
      si++;
      continue;
    }

    const a = s.args;
    if (s.tool.includes('navigate')) lines.push(`  await page.goto(${JSON.stringify(a.url || '')});`);
    else if (s.tool.includes('click')) lines.push(`  await ${tsLocator(s)}.click();`);
    else if (s.tool.includes('fill')) lines.push(`  await ${tsLocator(s)}.fill(${JSON.stringify(a.value || '')});`);
    else if (s.tool.includes('type')) lines.push(`  await ${tsLocator(s)}.type(${JSON.stringify(a.text || a.value || '')});`);
    else if (s.tool.includes('snapshot') || s.tool.includes('visible_text')) lines.push(`  await page.content();`);
    else if (s.tool.includes('evaluate') && a.expression) lines.push(`  await page.evaluate(${JSON.stringify(a.expression)});`);
    else if (s.tool.includes('screenshot')) lines.push(`  await page.screenshot({ path: 'screenshot.png' });`);
    else if (!s.tool.includes('todo') && !s.tool.includes('evaluate') && !s.tool.includes('visible_html') && !s.tool.includes('visible_text')) lines.push(`  // ${s.tool}(${JSON.stringify(a)})`);
  }

  return `// Auto-generated by PwCode - Flow: ${flow.name}
import { chromium } from 'playwright';

async function main() {
  const browser = await chromium.launch({ headless: false });
  const page = await browser.newPage();
${lines.join('\n')}
  await browser.close();
}

main();
`;
}
