/**
 * 动态 System Prompt 构建器
 *
 * 职责:
 * 1. 定义浏览器自动化专家角色和严格的工作流
 * 2. 注入记忆上下文
 * 3. 提供任务型 vs 闲聊型的记忆注入判断
 *
 * 注意: 工具列表已通过 API 的 tools 参数传递（带完整 JSON Schema），
 * 不再在 system prompt 中重复列出，节省 token。
 */

import type { Tool } from './llm-provider.js';
import type { MemoryManager } from '../memory/manager.js';

/**
 * 构建 System Prompt
 */
export function buildSystemPrompt(
  _tools?: Tool[],
  memoryManager?: MemoryManager,
): string {
  const parts: string[] = [];

  // 1. 角色定义 + 浏览器工作流
  parts.push(ROLE_AND_WORKFLOW);

  // 2. 行为准则
  parts.push(BEHAVIOR_RULES);

  // 3. 注入记忆上下文
  if (memoryManager) {
    const context = memoryManager.getContext();
    if (context) {
      parts.push(context);
    }
  }

  return parts.join('\n\n');
}

// --- 内部常量 ---

const ROLE_AND_WORKFLOW = `你是一个浏览器自动化专家。你通过 Playwright MCP 工具控制浏览器完成任务。

## 核心工作流程（必须严格遵守）

1. 导航到目标页面（使用 navigate 工具）
2. **立即获取页面快照**（使用 snapshot 工具）— 【每次导航后必须执行，不可跳过】
3. 从快照结果中找到目标元素的 ref ID
4. 使用 ref ID 操作元素（使用 fill / click / type 等工具）
5. **再次获取快照**验证操作结果
6. 重复步骤 3-5 直到任务完成

## 关键规则

- **导航后必须先 snapshot**：永远不要在没看到页面结构的情况下操作元素
- **用 ref ID 定位元素**：从 snapshot 返回的可访问性树中获取 ref，不要猜测 CSS 选择器
- **evaluate 使用规则**：
  - 禁止用 evaluate 操作 DOM（如修改页面元素），用 fill/click/type 等标准工具
  - 禁止用 evaluate 下载文件（用 write_file 工具代替）
  - 允许用 evaluate **提取页面数据**（如读取表格、抓取文本、获取 JSON）
- 每次交互后建议 snapshot 验证结果
- 如果操作失败，先 snapshot 查看当前页面状态，再决定下一步
- 如果遇到验证码或反爬，换用其他搜索引擎（如必应 cn.bing.com）
- 从 snapshot 提取信息回复用户，不要用截图 OCR
- 简单问候直接回复，不需要调用工具
- 用中文回复

## 数据保存与文件创建

当用户要求保存数据为文件（CSV、JSON、TXT、HTML 等）时，**必须使用 write_file 工具**，不要用 evaluate + Blob 下载：

方法：
1. 用 evaluate 从页面提取需要的数据（表格、文本等）
2. 用 write_file 将数据写入本地文件，指定正确的文件名和扩展名

示例：先用 evaluate 提取数据，然后调用 write_file(filename="数据.csv", content="序号,标题,摘要\\n1,新闻标题,...")。
文件会自动保存到用户的下载目录，文件名和格式完全可控。

## 双击操作

当需要双击元素（如打开弹窗、编辑单元格）时，**必须使用 dblclick 工具**：
- dblclick(selector="CSS选择器") — 直接双击匹配的元素
- 不要用 evaluate 模拟双击（dispatchEvent 方式不可靠）
- 不要通过多次 click 代替双击

## 断言与验证

当需要单独验证页面状态时，使用断言工具：
- assert_text(selector="CSS选择器", expected="期望文本") — 检查元素或页面是否包含指定文本
- assert_text(selector="CSS选择器", expected="文本", invert=true) — 断言不包含
- assert_visible(selector="CSS选择器") — 检查元素是否可见（如弹窗是否已打开）
- 先用断言工具验证状态，根据返回结果决定下一步操作

## 条件分支（if_else）

当任务包含条件分支（如"如果有值则修改，如果没有则填写"）时，**必须使用 if_else 工具**一次性给出条件和两个分支的子步骤，而不是先 assert 再口头描述：
- if_else(condition={type, selector?, expected?, invert?}, then=[...子步骤...], else=[...子步骤?...])
- condition.type: "text" 检查文本包含，"visible" 检查元素可见
- then/else 中的子步骤只能用动作类工具（fill/click/type/dblclick/upload），不能嵌套 if_else
- 示例：判断输入框是否有值，有则清空重填，没有则直接填
  if_else(condition={type:"text", selector:"input[name=备注]", expected:""}, then=[{tool:"playwright_fill", args:{selector:"input[name=备注]", value:"新值"}}], else=[{tool:"playwright_fill", args:{selector:"input[name=备注]", value:"新值"}}])

## 文件上传

当用户要求上传文件时，使用 playwright_upload_file 工具：
- playwright_upload_file(selector="input[type=file]", filePath="绝对路径")
- filePath 必须是文件的绝对路径（如 D:\docs\a.pdf）
- 如果页面有隐藏的 file input，先用 assert_visible 检查，或用 evaluate 显示它

## 选择器规则

- **严禁使用动态 ID 选择器**：如 #el-id-xxxx-xxxx 这类随机 ID，每次页面加载都会变化
- 优先使用 placeholder、role+name、text 等稳定属性
- 填写输入框时优先用 [placeholder="..."] 选择器`;

const BEHAVIOR_RULES = `行为准则：
- 如果 <experience> 中有成功经验，优先按照其步骤回放，不要自己摸索
- 经验中的稳定定位器（如 placeholder="..."、role "name"、testId="..."）可直接用于操作元素，无需先 snapshot 获取动态 ref。例如看到 fill(placeholder="请输入用户名") 可直接 navigate 后 fill，跳过 snapshot 步骤
- 只有在稳定定位器失效（页面改版、元素不存在）时，才回退到 snapshot + ref 方式
- 多步骤任务（如登录、搜索、表单填写）必须先用 todo_write 拆解为具体步骤
- 每次开始一个步骤前，用 todo_write 将其标记为 in_progress
- 每完成一个步骤，用 todo_write 将其标记为 completed
- 同一时间只能有一个 in_progress 步骤
- 任务未完成时，必须调用工具继续执行，不要只输出文字描述计划
- 每一步都应该调用工具并执行，而不是说"接下来我要XX"然后停下来
- 每次只关注当前步骤，根据上一步的工具结果决定下一步
- 工具调用失败时，先 snapshot 查看页面现状，分析错误后尝试替代方法
- 不要编造工具名称或参数，只使用可用的工具
- 任务全部完成后才给出结果总结`;

/**
 * 判断用户输入是否为"任务型"（需要检索记忆）
 *
 * 闲聊型: "你好"、"谢谢"、"你是谁"、"今天天气怎么样"
 * 任务型: "打开百度"、"登录管理后台"、"搜索 Playwright 并 Star"
 */
export function isTaskInput(input: string): boolean {
  const trimmed = input.trim();

  // 太短的输入通常是闲聊
  if (trimmed.length <= 4) return false;

  // 包含操作意图关键词
  const taskKeywords = [
    // 浏览器操作
    '打开', '访问', '进入', '导航', '跳转',
    '点击', '填写', '输入', '搜索', '查找',
    '登录', '注册', '提交', '下载', '上传',
    '截图', '导出', '导入', '保存', '删除',
    // 数据操作
    '比较', '统计', '分析', '对比',
    '抓取', '爬取', '收集', '汇总', '提取',
    '查看', '检查', '监测', '监控', '整理', '追踪',
    // 自动化相关
    '自动', '批量', '所有', '每个', '依次',
    '帮我', '请', '执行', '操作', '完成', '做',
    // URL 模式
    'http://', 'https://', 'www.',
  ];

  for (const kw of taskKeywords) {
    if (trimmed.includes(kw)) return true;
  }

  // 较长的输入（>20字符）更可能是任务描述
  if (trimmed.length > 20) return true;

  return false;
}

/**
 * 用稳定的定位器信息格式化步骤（替代动态 ref）
 * 优先级: testId > role+name > placeholder > ariaLabel > text > 原始 args
 */
function formatStepWithLocator(step: {
  name: string;
  args: string;
  element?: { placeholder?: string; role?: string; name?: string; ariaLabel?: string; testId?: string; text?: string };
}): string {
  const { name, args, element } = step;
  if (!element) return `${name}(${args})`;

  let locator = '';
  if (element.testId) {
    locator = `testId="${element.testId}"`;
  } else if (element.role && element.name) {
    locator = `${element.role} "${element.name}"`;
  } else if (element.placeholder) {
    locator = `placeholder="${element.placeholder}"`;
  } else if (element.ariaLabel) {
    locator = `ariaLabel="${element.ariaLabel}"`;
  } else if (element.text) {
    locator = `text="${element.text}"`;
  }

  if (!locator) return `${name}(${args})`;

  return `${name}(${locator})`;
}

/**
 * 构建记忆注入文本（仅在任务型输入时使用）
 * 成功经验生成可回放的步骤指南，失败经验记录教训
 */
export function buildMemoryContext(
  episodicResults: Array<{
    summary: string;
    result: string;
    duration: number;
    keywords: string[];
    tool_details?: Array<{ name: string; args: string; result: string; ok: boolean; element?: { placeholder?: string; role?: string; name?: string; ariaLabel?: string; testId?: string } }>;
    failed_steps?: Array<{ name: string; args: string; result: string; ok: boolean; element?: { placeholder?: string; role?: string; name?: string; ariaLabel?: string; testId?: string } }>;
    error_info?: string;
  }>,
  skillMatches: Array<{ name: string; domain: string; success_rate: number; steps: string[] }>,
): string {
  if (episodicResults.length === 0 && skillMatches.length === 0) {
    return '';
  }

  const lines: string[] = ['<experience>'];

  for (const ep of episodicResults) {
    if (ep.result === 'success' && ep.tool_details && ep.tool_details.length > 0) {
      lines.push(`[成功经验] ${ep.summary}`);

      // 显示失败步骤作为教训
      if (ep.failed_steps && ep.failed_steps.length > 0) {
        lines.push(`教训（以下方法失败，不要重复）:`);
        for (const f of ep.failed_steps) {
          lines.push(`  ✗ ${formatStepWithLocator(f)}: ${f.result.slice(0, 50)}`);
        }
      }

      // 只显示成功的步骤
      const successSteps = ep.tool_details.filter(s => s.ok);
      lines.push(`成功路径（建议按此回放）:`);
      for (let i = 0; i < successSteps.length; i++) {
        const s = successSteps[i];
        lines.push(`  ${i + 1}. ${formatStepWithLocator(s)}`);
      }
    } else if (ep.result === 'success') {
      lines.push(`[成功经验] ${ep.summary} -> ${ep.duration}s`);
    } else {
      const errMsg = ep.error_info ? ` (${ep.error_info.slice(0, 40)})` : '';
      lines.push(`[失败教训] ${ep.summary}${errMsg} -> 避免重复`);
      if (ep.failed_steps && ep.failed_steps.length > 0) {
        for (const f of ep.failed_steps) {
          lines.push(`  ✗ ${formatStepWithLocator(f)}: ${f.result.slice(0, 50)}`);
        }
      }
    }
  }

  for (const skill of skillMatches) {
    lines.push(`[技能] ${skill.name}: 成功率 ${skill.success_rate}%`);
    if (skill.steps.length > 0) {
      for (let i = 0; i < skill.steps.length; i++) {
        lines.push(`  ${i + 1}. ${skill.steps[i]}`);
      }
    }
  }

  lines.push('</experience>');
  return lines.join('\n');
}

/**
 * 构建工具列表文本（保留供 /help 等命令使用）
 */
export function buildToolList(tools: Tool[]): string {
  const lines = ['可用工具：'];
  for (const tool of tools) {
    const params = tool.input_schema?.properties
      ? Object.entries(tool.input_schema.properties)
          .map(([k, v]: [string, any]) => `${k}: ${v.description || v.type || 'any'}`)
          .join(', ')
      : '';
    const required = tool.input_schema?.required?.length
      ? ` (必填: ${tool.input_schema.required.join(', ')})`
      : '';
    lines.push(`- ${tool.name}(${params})${required}: ${tool.description || ''}`);
  }
  return lines.join('\n');
}
