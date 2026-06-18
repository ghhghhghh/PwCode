import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { saveFlow, loadFlow, listFlows, deleteFlow, renameFlow, generatePlaywrightScript, parseSnapshotRefs } from '../flows/manager.js';
import type { Flow, FlowElementInfo } from '../flows/manager.js';

describe('Flow Manager', () => {
  let testDir: string;
  let storagePath: string;

  const sampleFlow: Flow = {
    name: 'test-login',
    description: '测试登录流程',
    steps: [
      { tool: 'playwright_navigate', args: { url: 'https://example.com/login' } },
      { tool: 'playwright_snapshot', args: {} },
      { tool: 'playwright_fill', args: { ref: 'Username field', value: 'admin' } },
      { tool: 'playwright_fill', args: { ref: 'Password field', value: 'pass123' } },
      { tool: 'playwright_click', args: { ref: 'Submit button' } },
    ],
    created: '2026-01-01T00:00:00.000Z',
  };

  beforeEach(() => {
    testDir = join(tmpdir(), `pwcode-flow-test-${Date.now()}`);
    storagePath = testDir;
    mkdirSync(testDir, { recursive: true });
  });

  afterEach(() => {
    try { rmSync(testDir, { recursive: true, force: true }); } catch {}
  });

  describe('saveFlow / loadFlow', () => {
    it('should save and load a flow', () => {
      saveFlow(storagePath, sampleFlow);
      const loaded = loadFlow(storagePath, 'test-login');

      expect(loaded).not.toBeNull();
      expect(loaded!.name).toBe('test-login');
      expect(loaded!.steps).toHaveLength(5);
      expect(loaded!.steps[0].tool).toBe('playwright_navigate');
    });

    it('should return null for non-existent flow', () => {
      expect(loadFlow(storagePath, 'nonexistent')).toBeNull();
    });
  });

  describe('listFlows', () => {
    it('should list all saved flows', () => {
      saveFlow(storagePath, sampleFlow);
      saveFlow(storagePath, { ...sampleFlow, name: 'test-search' });

      const flows = listFlows(storagePath);
      expect(flows).toHaveLength(2);
      expect(flows.map(f => f.name).sort()).toEqual(['test-login', 'test-search']);
    });

    it('should return empty array when no flows exist', () => {
      expect(listFlows(storagePath)).toEqual([]);
    });
  });

  describe('deleteFlow', () => {
    it('should delete an existing flow', () => {
      saveFlow(storagePath, sampleFlow);
      expect(deleteFlow(storagePath, 'test-login')).toBe(true);
      expect(loadFlow(storagePath, 'test-login')).toBeNull();
    });

    it('should return false for non-existent flow', () => {
      expect(deleteFlow(storagePath, 'nonexistent')).toBe(false);
    });
  });

  describe('renameFlow', () => {
    it('should rename an existing flow', () => {
      saveFlow(storagePath, sampleFlow);
      expect(renameFlow(storagePath, 'test-login', 'new-login')).toBe(true);
      expect(loadFlow(storagePath, 'test-login')).toBeNull();

      const renamed = loadFlow(storagePath, 'new-login');
      expect(renamed).not.toBeNull();
      expect(renamed!.name).toBe('new-login');
      expect(renamed!.steps).toHaveLength(5);
    });

    it('should fail if old name does not exist', () => {
      expect(renameFlow(storagePath, 'nonexistent', 'new-name')).toBe(false);
    });

    it('should fail if new name already exists', () => {
      saveFlow(storagePath, sampleFlow);
      saveFlow(storagePath, { ...sampleFlow, name: 'existing' });
      expect(renameFlow(storagePath, 'test-login', 'existing')).toBe(false);
    });
  });

  describe('generatePlaywrightScript', () => {
    it('should generate TypeScript script with getByText locators', () => {
      const code = generatePlaywrightScript(sampleFlow, 'ts');

      expect(code).toContain("import { chromium } from 'playwright'");
      expect(code).toContain('await page.goto');
      expect(code).toContain('https://example.com/login');
      expect(code).toContain('Username field');
      expect(code).toContain('admin');
      expect(code).toContain('getByText("Submit button").click()');
      // snapshot steps should be skipped, no page.content()
      expect(code).not.toContain('page.content()');
    });

    it('should generate Python script with await and get_by_text locators', () => {
      const code = generatePlaywrightScript(sampleFlow, 'py');

      expect(code).toContain('from playwright.async_api import async_playwright');
      expect(code).toContain('async def main()');
      expect(code).toContain('await page.goto');
      expect(code).toContain('https://example.com/login');
      expect(code).toContain('get_by_text("Submit button").click()');
      // Python should have await on all async calls
      expect(code).toContain('await page.get_by_text');
      // snapshot steps should be skipped
      expect(code).not.toContain('page.content()');
    });

    it('should handle type tool', () => {
      const flow: Flow = {
        ...sampleFlow,
        steps: [{ tool: 'playwright_type', args: { ref: 'Search box', text: 'hello' } }],
      };

      const tsCode = generatePlaywrightScript(flow, 'ts');
      expect(tsCode).toContain('getByText("Search box").type("hello")');

      const pyCode = generatePlaywrightScript(flow, 'py');
      expect(pyCode).toContain('get_by_text("Search box").type("hello")');
    });

    it('should fall back to selector for backward compatibility', () => {
      const flow: Flow = {
        ...sampleFlow,
        steps: [{ tool: 'playwright_click', args: { selector: '#old-btn' } }],
      };

      const code = generatePlaywrightScript(flow, 'ts');
      expect(code).toContain('locator("#old-btn")');
    });

    it('should parse MCP :text() selectors into getByText', () => {
      const flow: Flow = {
        ...sampleFlow,
        steps: [{ tool: 'playwright_click', args: { selector: ':text("海外仓业务")' } }],
      };

      const tsCode = generatePlaywrightScript(flow, 'ts');
      expect(tsCode).toContain('getByText("海外仓业务")');
      expect(tsCode).not.toContain(':text');

      const pyCode = generatePlaywrightScript(flow, 'py');
      expect(pyCode).toContain('get_by_text("海外仓业务")');
      expect(pyCode).not.toContain(':text');
    });

    it('should parse MCP tag:has-text() selectors into getByRole', () => {
      const flow: Flow = {
        ...sampleFlow,
        steps: [{ tool: 'playwright_click', args: { selector: 'button:has-text("搜索")' } }],
      };

      const tsCode = generatePlaywrightScript(flow, 'ts');
      expect(tsCode).toContain('getByRole("button", { name: "搜索" })');

      const pyCode = generatePlaywrightScript(flow, 'py');
      expect(pyCode).toContain('get_by_role("button", name="搜索")');
    });

    it('should use locator() for CSS attribute selectors', () => {
      const flow: Flow = {
        ...sampleFlow,
        steps: [{ tool: 'playwright_fill', args: { selector: 'input[placeholder="请输入用户名"]', value: 'zhh' } }],
      };

      const tsCode = generatePlaywrightScript(flow, 'ts');
      expect(tsCode).toContain('locator("input[placeholder=\\"请输入用户名\\"]").fill("zhh")');

      const pyCode = generatePlaywrightScript(flow, 'py');
      expect(pyCode).toContain('locator("input[placeholder=\\"请输入用户名\\"]").fill("zhh")');
    });

    it('should handle unknown tools as comments', () => {
      const flow: Flow = {
        ...sampleFlow,
        steps: [{ tool: 'custom_tool', args: { foo: 'bar' } }],
      };

      const tsCode = generatePlaywrightScript(flow, 'ts');
      expect(tsCode).toContain('// custom_tool');

      const pyCode = generatePlaywrightScript(flow, 'py');
      expect(pyCode).toContain('# custom_tool');
    });

    it('should use getByRole when element has role and name', () => {
      const flow: Flow = {
        ...sampleFlow,
        steps: [
          { tool: 'playwright_click', args: { ref: 'e42' }, element: { role: 'button', name: 'Submit' } },
        ],
      };

      const tsCode = generatePlaywrightScript(flow, 'ts');
      expect(tsCode).toContain('getByRole("button", { name: "Submit" }).click()');

      const pyCode = generatePlaywrightScript(flow, 'py');
      expect(pyCode).toContain('get_by_role("button", name="Submit").click()');
    });

    it('should use getByTestId when element has testId', () => {
      const flow: Flow = {
        ...sampleFlow,
        steps: [
          { tool: 'playwright_click', args: { ref: 'e10' }, element: { testId: 'submit-btn', role: 'button', name: 'Submit' } },
        ],
      };

      const tsCode = generatePlaywrightScript(flow, 'ts');
      expect(tsCode).toContain('getByTestId("submit-btn")');

      const pyCode = generatePlaywrightScript(flow, 'py');
      expect(pyCode).toContain('get_by_test_id("submit-btn")');
    });

    it('should use getByPlaceholder when element has placeholder', () => {
      const flow: Flow = {
        ...sampleFlow,
        steps: [
          { tool: 'playwright_fill', args: { ref: 'e5', value: 'test' }, element: { placeholder: 'Enter email', role: 'textbox' } },
        ],
      };

      const tsCode = generatePlaywrightScript(flow, 'ts');
      expect(tsCode).toContain('getByPlaceholder("Enter email").fill("test")');

      const pyCode = generatePlaywrightScript(flow, 'py');
      expect(pyCode).toContain('get_by_placeholder("Enter email").fill("test")');
    });

    it('should use getByLabel when element has ariaLabel', () => {
      const flow: Flow = {
        ...sampleFlow,
        steps: [
          { tool: 'playwright_fill', args: { ref: 'e7', value: 'hello' }, element: { ariaLabel: 'Email address' } },
        ],
      };

      const tsCode = generatePlaywrightScript(flow, 'ts');
      expect(tsCode).toContain('getByLabel("Email address").fill("hello")');

      const pyCode = generatePlaywrightScript(flow, 'py');
      expect(pyCode).toContain('get_by_label("Email address").fill("hello")');
    });
  });

  describe('parseSnapshotRefs', () => {
    it('should parse [ref=N] role "name" format', () => {
      const snapshot = '[ref=e42] button "Submit"\n[ref=e43] link "Home"';
      const map = parseSnapshotRefs(snapshot);

      expect(map.size).toBe(2);
      expect(map.get('e42')).toEqual({ tag: 'button', role: 'button', name: 'Submit' });
      expect(map.get('e43')).toEqual({ tag: 'link', role: 'link', name: 'Home' });
    });

    it('should parse - role "name" [ref=N] format', () => {
      const snapshot = '- button "Submit" [ref=e42]\n- textbox "Email" [ref=e43]';
      const map = parseSnapshotRefs(snapshot);

      expect(map.size).toBe(2);
      expect(map.get('e42')).toEqual({ tag: 'button', role: 'button', name: 'Submit' });
      expect(map.get('e43')).toEqual({ tag: 'textbox', role: 'textbox', name: 'Email' });
    });

    it('should parse ref=N role "name" format without brackets', () => {
      const snapshot = 'ref=e42 button "Submit"';
      const map = parseSnapshotRefs(snapshot);

      expect(map.size).toBe(1);
      expect(map.get('e42')).toEqual({ tag: 'button', role: 'button', name: 'Submit' });
    });

    it('should parse placeholder attributes', () => {
      const snapshot = '[ref=e5] textbox placeholder="Search..."';
      const map = parseSnapshotRefs(snapshot);

      expect(map.size).toBe(1);
      expect(map.get('e5')?.placeholder).toBe('Search...');
    });

    it('should parse aria-label attributes', () => {
      const snapshot = '[ref=e5] textbox aria-label="Email address"';
      const map = parseSnapshotRefs(snapshot);

      expect(map.size).toBe(1);
      expect(map.get('e5')?.ariaLabel).toBe('Email address');
    });

    it('should handle empty or malformed input', () => {
      expect(parseSnapshotRefs('').size).toBe(0);
      expect(parseSnapshotRefs('no refs here').size).toBe(0);
      expect(parseSnapshotRefs('[ref=] empty').size).toBe(0);
    });

    it('should handle mixed content with and without refs', () => {
      const snapshot = `Page snapshot
[ref=e1] heading "Welcome"
some text without refs
[ref=e2] button "Login"
  - nested item
[ref=e3] link "Sign up"`;
      const map = parseSnapshotRefs(snapshot);

      expect(map.size).toBe(3);
      expect(map.get('e1')?.name).toBe('Welcome');
      expect(map.get('e2')?.name).toBe('Login');
      expect(map.get('e3')?.name).toBe('Sign up');
    });
  });
});
