import { describe, it, expect } from 'vitest';
import { isTaskInput, buildMemoryContext, buildSystemPrompt } from '../agent/prompt-builder.js';
import type { EpisodicMemory, SkillMemory } from '../memory/manager.js';

describe('isTaskInput', () => {
  it('should return false for short greetings', () => {
    expect(isTaskInput('你好')).toBe(false);
    expect(isTaskInput('hi')).toBe(false);
    expect(isTaskInput('hello')).toBe(false);
    expect(isTaskInput('谢谢')).toBe(false);
  });

  it('should return true for inputs with task keywords', () => {
    expect(isTaskInput('请打开百度网站')).toBe(true);
    expect(isTaskInput('访问 https://google.com')).toBe(true);
    expect(isTaskInput('帮我搜索一下关键词')).toBe(true);
    expect(isTaskInput('登录管理后台系统')).toBe(true);
    expect(isTaskInput('点击提交按钮完成')).toBe(true);
    expect(isTaskInput('填写表单信息')).toBe(true);
  });

  it('should return true for inputs containing URLs', () => {
    expect(isTaskInput('https://example.com')).toBe(true);
    expect(isTaskInput('http://localhost:3000')).toBe(true);
    expect(isTaskInput('www.google.com')).toBe(true);
  });

  it('should return true for long inputs (>20 chars)', () => {
    expect(isTaskInput('这是一个比较长的输入内容，应该被识别为任务描述')).toBe(true);
  });

  it('should handle empty or whitespace input', () => {
    expect(isTaskInput('')).toBe(false);
    expect(isTaskInput('   ')).toBe(false);
  });
});

describe('buildMemoryContext', () => {
  it('should return empty string when no memories provided', () => {
    expect(buildMemoryContext([], [])).toBe('');
  });

  it('should format successful episodic memories with tool details', () => {
    const episodes: EpisodicMemory[] = [
      {
        id: 'test_1',
        summary: '搜索测试成功',
        keywords: ['搜索', '百度'],
        result: 'success',
        duration: 30,
        tool_count: 3,
        tool_details: [
          { name: 'playwright_navigate', args: 'url="https://baidu.com"', result: '导航成功', ok: true },
          { name: 'playwright_fill', args: 'ref="1" value="test"', result: '填写成功', ok: true },
        ],
        timestamp: new Date().toISOString(),
      },
    ];

    const result = buildMemoryContext(episodes, []);

    expect(result).toContain('<experience>');
    expect(result).toContain('[成功经验]');
    expect(result).toContain('搜索测试成功');
    expect(result).toContain('成功路径');
    expect(result).toContain('playwright_navigate');
    expect(result).toContain('</experience>');
  });

  it('should format failed episodic memories with error info', () => {
    const episodes: EpisodicMemory[] = [
      {
        id: 'test_2',
        summary: '登录失败',
        keywords: ['登录'],
        result: 'failure',
        duration: 15,
        tool_count: 2,
        error_info: '验证码错误',
        failed_steps: [
          { name: 'playwright_click', args: 'ref="5"', result: '元素不可点击', ok: false },
        ],
        timestamp: new Date().toISOString(),
      },
    ];

    const result = buildMemoryContext(episodes, []);

    expect(result).toContain('[失败教训]');
    expect(result).toContain('验证码错误');
    expect(result).toContain('避免重复');
  });

  it('should include skill matches with success rate', () => {
    const skills: SkillMemory[] = [
      {
        name: 'baidu-search',
        domain: 'baidu.com',
        success_rate: 95,
        steps: ['navigate to baidu.com', 'fill search box', 'click search button'],
        last_used: new Date().toISOString(),
      },
    ];

    const result = buildMemoryContext([], skills);

    expect(result).toContain('[技能]');
    expect(result).toContain('baidu-search');
    expect(result).toContain('95%');
    expect(result).toContain('navigate to baidu.com');
  });

  it('should combine episodic and skill memories', () => {
    const episodes: EpisodicMemory[] = [
      {
        id: 'test_3',
        summary: '任务成功',
        keywords: [],
        result: 'success',
        duration: 10,
        tool_count: 1,
        timestamp: new Date().toISOString(),
      },
    ];
    const skills: SkillMemory[] = [
      {
        name: 'test-skill',
        domain: 'example.com',
        success_rate: 80,
        steps: [],
        last_used: new Date().toISOString(),
      },
    ];

    const result = buildMemoryContext(episodes, skills);

    expect(result).toContain('[成功经验]');
    expect(result).toContain('[技能]');
  });
});

describe('buildSystemPrompt', () => {
  it('should include role definition and workflow', () => {
    const prompt = buildSystemPrompt();

    expect(prompt).toContain('浏览器自动化专家');
    expect(prompt).toContain('核心工作流程');
    expect(prompt).toContain('snapshot');
  });

  it('should include behavior rules', () => {
    const prompt = buildSystemPrompt();

    expect(prompt).toContain('行为准则');
    expect(prompt).toContain('todo_write');
  });

  it('should include memory context when memoryManager provided', () => {
    const mockMemory = {
      getContext: () => '[用户偏好]\n测试用户偏好',
      searchEpisodic: () => [],
      matchSkills: () => [],
    } as any;

    const prompt = buildSystemPrompt([], mockMemory);

    expect(prompt).toContain('[用户偏好]');
    expect(prompt).toContain('测试用户偏好');
  });
});
