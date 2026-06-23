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

/** if_else 工具的条件定义 */
export interface FlowCondition {
  type: 'text' | 'visible';
  selector?: string;
  expected?: string;
  invert?: boolean;
}

export interface FlowStep {
  tool: string;
  args: Record<string, any>;
  element?: FlowElementInfo;
  // 以下仅 tool === 'if_else' 时存在
  condition?: FlowCondition;
  then?: FlowStep[];
  else?: FlowStep[];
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

// 内部工具集合：不出现在脚本中
const INTERNAL_TOOLS = new Set([
  'todo_write', 'todo_read', 'playwright_visible_html', 'playwright_snapshot', 'playwright_visible_text', 'write_file',
]);

/** snake_case → camelCase: upload_file_1 → uploadFile1 */
function toCamel(snake: string): string {
  return snake.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
}

/** 递归判断 flow 中是否包含断言步骤（含 if_else 子步骤），用于条件导入 expect */
function stepsHaveAssertions(steps: FlowStep[]): boolean {
  return steps.some(s => {
    if (s.tool === 'assert_text' || s.tool === 'assert_visible') return true;
    if (s.tool === 'if_else') {
      return stepsHaveAssertions(s.then || []) || stepsHaveAssertions(s.else || []);
    }
    return false;
  });
}

/**
 * 递归收集所有 upload 步骤的文件路径，分配顶部变量名。
 * 相同路径复用同一变量。返回 路径→变量名 映射 与 有序的路径列表。
 */
function collectUploadVars(steps: FlowStep[]): { pathToVar: Map<string, string>; order: string[] } {
  const pathToVar = new Map<string, string>();
  const order: string[] = [];
  const walk = (list: FlowStep[]) => {
    for (const s of list) {
      if (s.tool === 'if_else') {
        walk(s.then || []);
        walk(s.else || []);
      } else if (s.tool.includes('upload')) {
        const p = String(s.args.filePath || s.args.file || '');
        if (p && !pathToVar.has(p)) {
          pathToVar.set(p, `upload_file_${pathToVar.size + 1}`);
          order.push(p);
        }
      }
    }
  };
  walk(steps);
  return { pathToVar, order };
}

/** 生成 if_else 条件表达式 */
function conditionExpr(cond: FlowCondition, isPy: boolean): string {
  const sel = cond.selector || 'body';
  const loc = `page.locator(${JSON.stringify(sel)})`;
  let expr: string;
  if (cond.type === 'visible') {
    expr = isPy ? `await ${loc}.is_visible()` : `await ${loc}.isVisible()`;
  } else {
    const expected = cond.expected || '';
    if (expected === '') {
      // 空字符串：检查是否为空（而非 "包含空字符串" 这种永远为 true 的条件）
      expr = isPy
        ? `(await ${loc}.text_content() or "").strip() == ""`
        : `((await ${loc}.textContent()) ?? '').trim() === ''`;
    } else {
      const quoted = JSON.stringify(expected);
      expr = isPy
        ? `(${quoted} in (await ${loc}.text_content() or ""))`
        : `((await ${loc}.textContent()) ?? '').includes(${quoted})`;
    }
  }
  if (cond.invert) {
    expr = isPy ? `not (${expr})` : `!(${expr})`;
  }
  return expr;
}

/**
 * 生成单步代码（可被 if_else 递归调用）。
 * 返回该步对应的代码行数组（已带缩进，多数 1 行，导航/if_else 多行）。
 */
function emitStep(
  s: FlowStep,
  isPy: boolean,
  uploadVars: Map<string, string>,
  indent: number,
): string[] {
  const cmt = isPy ? '#' : '//';
  const sc = isPy ? '' : ';';
  const pad = (isPy ? '    ' : '  ').repeat(indent);
  const a = s.args;
  const out: string[] = [];
  const push = (code: string) => out.push(pad + code);

  // if_else: 生成真正的分支
  if (s.tool === 'if_else' && s.condition) {
    const expr = conditionExpr(s.condition, isPy);
    const thenLines = (s.then || []).flatMap(sub => emitStep(sub, isPy, uploadVars, indent + 1));
    const elseLines = (s.else || []).flatMap(sub => emitStep(sub, isPy, uploadVars, indent + 1));
    if (isPy) {
      push(`if ${expr}:`);
      out.push(...(thenLines.length ? thenLines : [pad + '    pass']));
      if (elseLines.length) {
        push(`else:`);
        out.push(...elseLines);
      }
    } else {
      push(`if (${expr}) {`);
      out.push(...thenLines);
      if (elseLines.length) {
        push(`} else {`);
        out.push(...elseLines);
      }
      push(`}`);
    }
    return out;
  }

  if (s.tool.includes('navigate')) {
    push(`await page.goto(${JSON.stringify(a.url || '')})${sc}`);
    push(isPy ? `await page.wait_for_load_state("networkidle")` : `await page.waitForLoadState('networkidle')${sc}`);
  } else if (s.tool.includes('upload')) {
    const p = String(a.filePath || a.file || '');
    const varRef = uploadVars.get(p) || JSON.stringify(p);
    push(isPy
      ? `await ${pyLocator(s)}.set_input_files(${varRef})`
      : `await ${tsLocator(s)}.setInputFiles(${varRef})${sc}`);
  } else if (s.tool.includes('dblclick')) {
    // 双击必须在 click 之前判断（click 是 dblclick 的子串）
    push(isPy ? `await ${pyLocator(s)}.first.dblclick()` : `await ${tsLocator(s)}.first().dblclick()${sc}`);
  } else if (s.tool.includes('click')) {
    // 用 .first() 防止选择器匹配多个元素时报 strict mode 错误
    push(isPy ? `await ${pyLocator(s)}.first.click()` : `await ${tsLocator(s)}.first().click()${sc}`);
  } else if (s.tool.includes('fill')) {
    push(`await ${isPy ? pyLocator(s) : tsLocator(s)}.fill(${JSON.stringify(a.value || '')})${sc}`);
  } else if (s.tool.includes('type')) {
    push(`await ${isPy ? pyLocator(s) : tsLocator(s)}.type(${JSON.stringify(a.text || a.value || '')})${sc}`);
  } else if (s.tool === 'assert_text') {
    const locator = isPy ? pyLocator(s) : tsLocator(s);
    const expected = JSON.stringify(a.expected || '');
    if (a.invert) {
      push(isPy ? `await expect(${locator}).not_to_contain_text(${expected})` : `await expect(${locator}).not.toContainText(${expected})${sc}`);
    } else {
      push(isPy ? `await expect(${locator}).to_contain_text(${expected})` : `await expect(${locator}).toContainText(${expected})${sc}`);
    }
  } else if (s.tool === 'assert_visible') {
    const locator = isPy ? pyLocator(s) : tsLocator(s);
    push(isPy ? `await expect(${locator}).to_be_visible()` : `await expect(${locator}).toBeVisible()${sc}`);
  } else if (s.tool.includes('evaluate') && a.expression) {
    push(`await page.evaluate(${JSON.stringify(a.expression)})${sc}`);
  } else if (s.tool.includes('screenshot')) {
    push(isPy ? `await page.screenshot(path="screenshot.png")` : `await page.screenshot({ path: 'screenshot.png' });`);
  } else if (!s.tool.includes('evaluate')) {
    // 未知工具输出为注释（空 evaluate 静默跳过）
    push(`${cmt} ${s.tool}(${JSON.stringify(a)})`);
  }

  return out;
}

/**
 * 从 Flow 生成 Playwright 脚本
 * - todo_write 步骤转为有意义的步骤注释（队列式对齐到下一个操作）
 * - 优先使用 FlowStep.element 中的稳定属性
 * - 跳过 snapshot/visible_text（只读操作）、空 evaluate、内部工具
 * - if_else 生成真正的 if/else 分支
 * - upload 文件路径提为顶部变量（可复用）
 * - Python 脚本所有异步调用添加 await
 */
export function generatePlaywrightScript(flow: Flow, lang: string): string {
  const isPy = lang === 'py';
  const cmt = isPy ? '#' : '//';
  const lines: string[] = [];

  const hasAssertions = stepsHaveAssertions(flow.steps);
  const { pathToVar, order } = collectUploadVars(flow.steps);

  // emitStep 使用的 路径→变量引用 映射（TS 用驼峰变量名）
  const emitVarMap = new Map<string, string>();
  for (const [p, v] of pathToVar) emitVarMap.set(p, isPy ? v : toCamel(v));

  // 顶部上传路径变量声明
  const uploadDecls: string[] = order.map(p => {
    const v = pathToVar.get(p)!;
    return isPy
      ? `${v} = r"${p}"`
      : `const ${toCamel(v)} = String.raw\`${p}\`;`;
  });

  // 队列式步骤注释
  const pendingDescs: string[] = [];
  const seen = new Set<string>();

  for (const s of flow.steps) {
    if (s.tool === 'todo_write' && s.args.todos && Array.isArray(s.args.todos)) {
      for (const todo of s.args.todos) {
        if (todo.status === 'in_progress' && !seen.has(todo.description)) {
          seen.add(todo.description);
          pendingDescs.push(todo.description);
        }
      }
      continue;
    }
    if (INTERNAL_TOOLS.has(s.tool)) continue;

    const stepLines = emitStep(s, isPy, emitVarMap, 0);
    if (stepLines.length === 0) continue;

    if (pendingDescs.length > 0) {
      lines.push(`${cmt} Step ${lines.filter(l => l.startsWith(cmt + ' Step')).length + 1}: ${pendingDescs.shift()}`);
    }
    lines.push(...stepLines);
  }

  if (isPy) {
    const expectImport = hasAssertions ? '\nfrom playwright.async_api import expect' : '';
    const declBlock = uploadDecls.length ? uploadDecls.map(d => '        ' + d).join('\n') + '\n' : '';
    return `# Auto-generated by PwCode - Flow: ${flow.name}
import asyncio
from playwright.async_api import async_playwright${expectImport}

async def main():
    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=False)
        page = await browser.new_page()
${declBlock}${lines.map(l => '        ' + l).join('\n')}
        await browser.close()

asyncio.run(main())
`;
  }

  // TypeScript (default)
  const expectImport = hasAssertions ? "\nimport { expect } from 'playwright';" : '';
  const declBlock = uploadDecls.length ? uploadDecls.map(d => '  ' + d).join('\n') + '\n' : '';
  return `// Auto-generated by PwCode - Flow: ${flow.name}
import { chromium } from 'playwright';${expectImport}

async function main() {
  const browser = await chromium.launch({ headless: false });
  const page = await browser.newPage();
${declBlock}${lines.map(l => '  ' + l).join('\n')}
  await browser.close();
}

main();
`;
}

/**
 * 从 Playwright 错误输出中解析失败的选择器和原因
 * 返回 { selector, error, fix } 或 null
 */
export function parseScriptError(errorOutput: string): { selector: string; error: string; fix: string } | null {
  const lines = errorOutput.split('\n');

  // strict mode violation: locator("...") resolved to N elements
  const strictMatch = errorOutput.match(/locator\("([^"]+)"\)\s*resolved to\s*(\d+)\s*elements/);
  if (strictMatch) {
    const sel = strictMatch[1];
    return {
      selector: sel,
      error: `strict mode violation: 匹配到 ${strictMatch[2]} 个元素`,
      fix: `使用 .first() 或 nth=0 限定单个元素`,
    };
  }

  // Timeout ... exceeded
  const timeoutMatch = errorOutput.match(/locator\("([^"]+)"\).*?Timeout\s*(\d+)ms\s*exceeded/);
  if (timeoutMatch) {
    return {
      selector: timeoutMatch[1],
      error: `超时 ${timeoutMatch[2]}ms`,
      fix: `检查选择器是否正确，或增加等待时间`,
    };
  }

  // generic "waiting for locator" timeout
  const waitMatch = errorOutput.match(/waiting for locator\("([^"]+)"\)/);
  if (waitMatch && errorOutput.includes('Timeout')) {
    return {
      selector: waitMatch[1],
      error: '元素等待超时',
      fix: `检查选择器是否正确，页面是否已加载`,
    };
  }

  return null;
}

