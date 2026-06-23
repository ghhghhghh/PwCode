/**
 * MemoryManager - 分层记忆管理器
 *
 * 四层记忆:
 * 1. 工作记忆 - 当前 URL / 步骤数 / 最后操作（每次工具调用实时更新）
 * 2. 技能记忆 - 验证过的操作序列（.md 文件，可直接回放）
 * 3. 情景记忆 - 历史任务摘要（JSONL + 内存缓存，关键词 + 域名 + 时间衰减搜索）
 * 4. 语义记忆 - 冻结文件 USER.md / ENV.md（会话启动时加载）
 *
 * 核心行为（类人记忆）:
 * - 闲聊不触发记忆检索，干活时自动联想
 * - 成功任务记录流程，失败任务记录教训
 * - 同一模式成功 2+ 次自动提炼为技能
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, appendFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import type { PwCodeConfig } from '../config/defaults.js';

let episodicWriteLock: Promise<void> = Promise.resolve();

// ─── 类型定义 ────

export interface WorkingMemory {
  current_url: string;
  task_progress: string;
  last_action: string;
  step_count: number;
}

export interface SkillMemory {
  name: string;
  domain: string;
  success_rate: number;
  steps: string[];
  last_used: string;
}

/** 步骤详细信息（含稳定元素定位器） */
export interface StepDetail {
  name: string;
  args: string;
  result: string;
  ok: boolean;
  element?: {
    tag?: string;
    role?: string;
    name?: string;
    testId?: string;
    placeholder?: string;
    text?: string;
    ariaLabel?: string;
  };
}

export interface EpisodicMemory {
  id: string;
  summary: string;
  keywords: string[];
  result: 'success' | 'failure';
  duration: number;       // 秒
  tool_count: number;
  domain?: string;         // 涉及的域名
  error_info?: string;     // 失败时的错误摘要
  tool_sequence?: string[]; // 工具调用序列摘要
  tool_details?: StepDetail[];
  failed_steps?: StepDetail[];
  timestamp: string;
}

/** 任务执行记录（由 AgentLoop 传入） */
export interface TaskExecutionRecord {
  userInput: string;
  success: boolean;
  aborted: boolean;
  duration: number;        // 毫秒
  toolCallCount: number;
  toolSequence: string[];  // 按顺序调用的工具名列表
  toolDetails?: StepDetail[];
  failedSteps?: StepDetail[];
  errorSummary?: string;   // 如果有错误
  domain?: string;         // 如果涉及特定域名
}

// ─── 搜索参数 ────

/** 时间衰减半衰期（天）：30 天前的记忆权重降为一半 */
const TIME_DECAY_HALFLIFE_DAYS = 30;

/** 情景记忆搜索最低分数阈值 */
const MIN_SEARCH_SCORE = 0.5;

export class MemoryManager {
  private config: PwCodeConfig;
  private workingMemory: WorkingMemory;
  private freezeFiles: { user: string; env: string };
  private skillPath: string;
  private episodicFilePath: string;

  /** 情景记忆内存缓存（启动时加载，写入时同步更新） */
  private episodicCache: EpisodicMemory[] | null = null;

  constructor(config: PwCodeConfig) {
    this.config = config;

    this.workingMemory = {
      current_url: '',
      task_progress: '',
      last_action: '',
      step_count: 0,
    };

    const home = homedir();
    this.freezeFiles = {
      user: config.memory.freeze_files.user.replace('~', home),
      env: config.memory.freeze_files.env.replace('~', home),
    };
    this.skillPath = config.memory.skill_path.replace('~', home);
    this.episodicFilePath = config.memory.episodic_db_path.replace('~', home);

    this.ensureDirectories();
  }

  // ─── 初始化 ───

  private ensureDirectories(): void {
    const dirs = [
      dirname(this.freezeFiles.user),
      dirname(this.freezeFiles.env),
      this.skillPath,
      dirname(this.episodicFilePath),
    ];
    for (const dir of dirs) {
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true });
      }
    }
  }

  // ─── 语义记忆（冻结文件） ──────

  getContext(): string {
    const parts: string[] = [];

    const userContext = this.loadFreezeFile(this.freezeFiles.user, 'USER');
    const envContext = this.loadFreezeFile(this.freezeFiles.env, 'ENV');

    if (userContext) parts.push(`[用户偏好]\n${userContext}`);
    if (envContext) parts.push(`[环境信息]\n${envContext}`);

    const workingSummary = this.getWorkingMemorySummary();
    if (workingSummary) {
      parts.push(`<working_memory>\n${workingSummary}\n</working_memory>`);
    }

    return parts.join('\n\n');
  }

  private loadFreezeFile(path: string, name: string): string {
    try {
      if (existsSync(path)) return readFileSync(path, 'utf-8').trim();
    } catch (error) {
      console.error(`[Memory] 加载 ${name} 失败:`, error);
    }
    return '';
  }

  saveUserPreference(content: string): void {
    try { writeFileSync(this.freezeFiles.user, content, 'utf-8'); }
    catch (e) { console.error('[Memory] 保存用户偏好失败:', e); }
  }

  saveEnvInfo(content: string): void {
    try { writeFileSync(this.freezeFiles.env, content, 'utf-8'); }
    catch (e) { console.error('[Memory] 保存环境信息失败:', e); }
  }

  // ─── 工作记忆 ──────

  private getWorkingMemorySummary(): string {
    const parts: string[] = [];
    if (this.workingMemory.current_url) parts.push(`current_url: ${this.workingMemory.current_url}`);
    if (this.workingMemory.task_progress) parts.push(`task_progress: ${this.workingMemory.task_progress}`);
    if (this.workingMemory.last_action) parts.push(`last_action: ${this.workingMemory.last_action}`);
    if (this.workingMemory.step_count > 0) parts.push(`step_count: ${this.workingMemory.step_count}`);
    return parts.join('\n');
  }

  updateWorkingMemory(updates: Partial<WorkingMemory>): void {
    Object.assign(this.workingMemory, updates);
  }

  incrementStepCount(): void {
    this.workingMemory.step_count++;
  }

  resetWorkingMemory(): void {
    this.workingMemory = { current_url: '', task_progress: '', last_action: '', step_count: 0 };
  }

  // ─── 情景记忆（核心增强） ────

  /**
   * 加载情景记忆到内存缓存（懒加载，首次调用时读取文件）
   */
  private loadEpisodicCache(): EpisodicMemory[] {
    if (this.episodicCache !== null) return this.episodicCache;

    try {
      if (!existsSync(this.episodicFilePath)) {
        this.episodicCache = [];
        return this.episodicCache;
      }
      const content = readFileSync(this.episodicFilePath, 'utf-8');
      const lines = content.trim().split('\n').filter(Boolean);
      this.episodicCache = lines.map(l => JSON.parse(l));
    } catch {
      this.episodicCache = [];
    }
    return this.episodicCache;
  }

  /**
   * 保存情景记忆（同时写文件和更新缓存）
   */
  saveEpisodic(memory: EpisodicMemory): void {
    // 去重检测：相同摘要的最近记录不再重复保存
    const cache = this.loadEpisodicCache();
    const recent = cache.filter(m => m.summary === memory.summary).slice(-3);
    if (recent.length >= 3) {
      return;
    }

    episodicWriteLock = episodicWriteLock.then(() => {
      try {
        if (!existsSync(dirname(this.episodicFilePath))) {
          mkdirSync(dirname(this.episodicFilePath), { recursive: true });
        }

        const line = JSON.stringify(memory) + '\n';
        appendFileSync(this.episodicFilePath, line, 'utf-8');

        cache.push(memory);
      } catch (error) {
        console.error('[Memory] 保存情景记忆失败:', error);
      }
    }).catch(() => {});
  }

  /**
   * 搜索情景记忆（关键词 + 域名 + 时间衰减 加权评分）
   */
  searchEpisodic(query: string, limit: number = 3): EpisodicMemory[] {
    const cache = this.loadEpisodicCache();
    if (cache.length === 0) return [];

    const queryWords = query.toLowerCase().split(/\s+/).filter(w => w.length > 1);
    if (queryWords.length === 0) return [];

    // 从查询中提取可能的域名
    const queryDomain = this.extractDomain(query);

    const now = Date.now();
    const halflifeMs = TIME_DECAY_HALFLIFE_DAYS * 24 * 60 * 60 * 1000;

    const scored = cache.map(m => {
      let score = 0;

      // 1. 关键词匹配（summary + keywords）
      const summaryLower = m.summary.toLowerCase();
      const keywordStr = m.keywords.join(' ').toLowerCase();
      for (const w of queryWords) {
        if (summaryLower.includes(w)) score += 1.0;
        if (keywordStr.includes(w)) score += 0.5;
      }

      // 2. 域名匹配（高权重）
      if (queryDomain && m.domain) {
        if (m.domain.toLowerCase().includes(queryDomain.toLowerCase()) ||
            queryDomain.toLowerCase().includes(m.domain.toLowerCase())) {
          score += 2.0;
        }
      }

      // 3. 时间衰减（越新权重越高）
      const age = now - new Date(m.timestamp).getTime();
      const timeWeight = Math.pow(0.5, age / halflifeMs);
      score *= (0.3 + 0.7 * timeWeight);  // 最低保留 30% 权重

      return { memory: m, score };
    });

    return scored
      .filter(s => s.score >= MIN_SEARCH_SCORE)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(s => s.memory);
  }

  /**
   * 记录一次完整的任务执行（自动写入情景记忆 + 触发技能提炼）
   * 这是 AgentLoop 在任务完成后调用的主入口
   */
  recordTaskExecution(record: TaskExecutionRecord): void {
    // 被中断的任务不记录
    if (record.aborted) return;

    // 太短的任务（0 工具调用 = 闲聊）不记录
    if (record.toolCallCount === 0) return;

    // 1. 提取关键词
    const keywords = this.extractKeywords(record.userInput);

    // 2. 生成摘要
    const summary = this.generateSummary(record);

    // 3. 写入情景记忆
    const episodic: EpisodicMemory = {
      id: `task_${Date.now()}`,
      summary,
      keywords,
      result: record.success ? 'success' : 'failure',
      duration: Math.round(record.duration / 1000),
      tool_count: record.toolCallCount,
      domain: record.domain,
      error_info: record.errorSummary,
      tool_sequence: record.toolSequence.slice(0, 20), // 最多保存 20 步
      tool_details: record.toolDetails?.slice(0, 20),  // 详细步骤
      failed_steps: record.failedSteps?.slice(0, 10),  // 失败步骤（教训）
      timestamp: new Date().toISOString(),
    };
    this.saveEpisodic(episodic);

    // 4. 尝试技能提炼（仅成功任务）
    if (record.success && record.toolSequence.length >= 2) {
      this.tryExtractSkill(record, keywords);
    }
  }

  /**
   * 技能提炼：同一模式成功 2+ 次时自动提炼为技能
   */
  private tryExtractSkill(record: TaskExecutionRecord, keywords: string[]): void {
    // 查找相似的成功历史（不包括当前刚保存的记录）
    const allSimilar = this.searchEpisodic(record.userInput, 10)
      .filter(m => m.result === 'success' && m.tool_sequence && m.tool_sequence.length >= 2);

    // 排除当前记录（id 匹配）
    const currentId = `task_${Math.floor(Date.now() / 1000) * 1000}`;
    const similar = allSimilar.filter(m => !m.id.startsWith(currentId.slice(0, -3)));

    // 需要至少 1 次相似的成功历史记录（不算当前这次）
    if (similar.length < 1) return;

    // 检查是否已有对应技能
    const existingSkills = this.matchSkills(record.userInput);
    if (existingSkills.length > 0) {
      // 已有技能，更新成功率
      const skill = existingSkills[0];
      skill.success_rate = Math.min(99, skill.success_rate + 2);
      skill.last_used = new Date().toISOString();
      this.saveSkill(skill);
      return;
    }

    // 生成技能名称
    const skillName = this.generateSkillName(keywords);

    // 从工具序列生成步骤描述（含参数）
    const steps = record.toolDetails && record.toolDetails.length > 0
      ? record.toolDetails.map((d) => `${d.name}(${d.args})`)
      : record.toolSequence.map((tool) => `${tool}`);

    // 提取域名
    const domain = record.domain || this.extractDomain(record.userInput) || '';

    // 创建新技能
    const skill: SkillMemory = {
      name: skillName,
      domain,
      success_rate: 80,  // 初始 80%（已经成功了 2 次）
      steps,
      last_used: new Date().toISOString(),
    };

    this.saveSkill(skill);
  }

  // ─── 技能记忆 ─────

  saveSkill(skill: SkillMemory): void {
    try {
      const filePath = join(this.skillPath, `${skill.name}.md`);
      const content = this.formatSkill(skill);
      writeFileSync(filePath, content, 'utf-8');
    } catch (error) {
      console.error('[Memory] 保存技能失败:', error);
    }
  }

  private formatSkill(skill: SkillMemory): string {
    return `# ${skill.name}
- domain: ${skill.domain}
- success_rate: ${skill.success_rate}%
- steps:
${skill.steps.map((s, i) => `  ${i + 1}. ${s}`).join('\n')}
`;
  }

  loadSkill(name: string): SkillMemory | null {
    try {
      const filePath = join(this.skillPath, `${name}.md`);
      if (!existsSync(filePath)) return null;
      const content = readFileSync(filePath, 'utf-8');
      return this.parseSkill(content, name);
    } catch { return null; }
  }

  private parseSkill(content: string, name: string): SkillMemory {
    const lines = content.trim().split('\n');
    let domain = '';
    let successRate = 0;
    const steps: string[] = [];

    for (const line of lines) {
      if (line.startsWith('- domain:')) {
        domain = line.split(':').slice(1).join(':').trim() || '';
      } else if (line.startsWith('- success_rate:')) {
        const trimmed = line.split(':').slice(1).join(':').trim();
        const match = trimmed.match(/(\d+)/);
        if (match) successRate = parseInt(match[1]);
      } else if (line.match(/^\s+\d+[.)]\s/)) {
        steps.push(line.replace(/^\s+\d+[.)]\s/, ''));
      }
    }

    return { name, domain, success_rate: successRate, steps, last_used: new Date().toISOString() };
  }

  matchSkills(query: string): SkillMemory[] {
    try {
      const skillNames = this.listSkills();
      if (skillNames.length === 0) return [];

      const queryLower = query.toLowerCase();
      const queryWords = queryLower.split(/\s+/).filter(w => w.length > 1);
      const queryDomain = this.extractDomain(query);

      const matched: Array<{ skill: SkillMemory; score: number }> = [];

      for (const name of skillNames) {
        const skill = this.loadSkill(name);
        if (!skill) continue;

        let score = 0;
        const nameLower = name.toLowerCase();

        if (queryLower.includes(nameLower) || nameLower.includes(queryLower)) score += 3;
        if (skill.domain && queryLower.includes(skill.domain.toLowerCase())) score += 2;
        if (queryDomain && skill.domain &&
            (skill.domain.toLowerCase().includes(queryDomain) || queryDomain.includes(skill.domain.toLowerCase()))) {
          score += 3;
        }

        const nameWords = nameLower.split(/[-_\s]+/);
        for (const qw of queryWords) {
          if (nameWords.some(nw => nw.includes(qw) || qw.includes(nw))) score += 1;
          if (skill.domain && skill.domain.toLowerCase().includes(qw)) score += 1;
        }

        if (score > 0) matched.push({ skill, score });
      }

      return matched.sort((a, b) => b.score - a.score).slice(0, 3).map(m => m.skill);
    } catch { return []; }
  }

  listSkills(): string[] {
    try {
      if (!existsSync(this.skillPath)) return [];
      return readdirSync(this.skillPath)
        .filter(f => f.endsWith('.md'))
        .map(f => f.replace('.md', ''));
    } catch { return []; }
  }

  // ─── 辅助方法 ──────────────────────────────────────────

  /** 从文本中提取域名 */
  private extractDomain(text: string): string {
    // 匹配 URL 中的域名
    const urlMatch = text.match(/https?:\/\/([^/\s]+)/);
    if (urlMatch) return urlMatch[1];

    // 匹配常见域名模式
    const domainMatch = text.match(/([\w-]+\.\w{2,})/);
    if (domainMatch && domainMatch[1].includes('.')) return domainMatch[1];

    return '';
  }

  /** 从用户输入提取关键词（简单分词 + 停用词过滤） */
  private extractKeywords(input: string): string[] {
    const stopWords = new Set([
      '的', '了', '在', '是', '我', '有', '和', '就', '不', '人', '都', '一',
      '一个', '上', '也', '很', '到', '说', '要', '去', '你', '会', '着',
      '没', '好', '自己', '这', '他', '她', '帮我', '请', '可以', '能',
      'the', 'a', 'an', 'is', 'are', 'was', 'were', 'to', 'for', 'and', 'or',
      'in', 'on', 'at', 'of', 'with', 'by', 'from',
    ]);

    // 中文按字符/常见词拆分，英文按空格拆分
    const raw = input.toLowerCase().split(/[\s,，。！？、]+/).filter(Boolean);
    return raw.filter(w => w.length > 1 && !stopWords.has(w)).slice(0, 10);
  }

  /** 生成任务摘要 */
  private generateSummary(record: TaskExecutionRecord): string {
    const status = record.success ? '成功' : '失败';
    const toolInfo = record.toolCallCount > 0 ? `${record.toolCallCount}步` : '';
    const errorInfo = record.errorSummary ? ` (错误: ${record.errorSummary.slice(0, 50)})` : '';

    // 截断用户输入到合理长度
    const input = record.userInput.length > 60
      ? record.userInput.slice(0, 60) + '...'
      : record.userInput;

    return `"${input}" -> ${status} ${toolInfo}${errorInfo}`;
  }

  /**
   * 记录选择器失败教训（供导出脚本运行失败后调用）
   * 存入情景记忆，下次 AI 在 <experience> 中看到会避开坏选择器
   */
  recordSelectorFailure(
    badSelector: string,
    error: string,
    fix: string,
    domain?: string,
  ): void {
    const episodic: EpisodicMemory = {
      id: `selector_${Date.now()}`,
      summary: `选择器失败: ${badSelector} -> ${error.slice(0, 60)}`,
      keywords: ['选择器', 'selector', badSelector.replace(/[^a-zA-Z0-9_\-.]/g, '')],
      result: 'failure',
      duration: 0,
      tool_count: 0,
      domain: domain || '',
      error_info: `选择器 "${badSelector}" 失败: ${error}. 修复: ${fix}`,
      failed_steps: [{
        name: 'selector_fix',
        args: badSelector,
        result: `${error}. 建议: ${fix}`,
        ok: false,
      }],
      timestamp: new Date().toISOString(),
    };
    this.saveEpisodic(episodic);
  }

  /** 生成技能名称（英文短横线风格） */
  private generateSkillName(keywords: string[]): string {
    // 优先使用有意义的关键词
    const meaningful = keywords.filter(k => k.length > 1).slice(0, 3);
    if (meaningful.length === 0) return `auto-skill-${Date.now()}`;

    // 尝试转为英文短横线风格（中文关键词用 pinyin 或保留）
    return meaningful
      .map(k => k.replace(/[^a-zA-Z0-9\u4e00-\u9fff]/g, ''))
      .filter(Boolean)
      .join('-') || `auto-skill-${Date.now()}`;
  }
}
