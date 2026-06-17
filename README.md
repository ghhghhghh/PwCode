# PwCode

像 Claude Code 一样操控浏览器 -- 极速、精准、可录制回放、带持久化进化记忆的 AI 浏览器自动化 CLI 工具。

内置 Playwright MCP（`@executeautomation/playwright-mcp-server`），零配置启动。

## 安装（还未上传）

```bash
npm install -g pwcode
```

`@executeautomation/playwright-mcp-server` 作为 PwCode 的依赖自动安装，无需额外操作。

首次运行自动引导初始化（或手动）：

```bash
pwcode init
```

## 基础使用

```bash
# 交互对话模式（默认）
pwcode chat

# 直接执行任务
pwcode "登录管理后台，导出昨天订单的 CSV"

# 回放已保存的流程
pwcode replay login-flow

# 导出脚本
pwcode export login-flow --lang ts --output ./tests/login.spec.ts
```

配置文件默认位置 `~/.pwcode/config.yaml`。内置 Playwright MCP 自动启动，无需任何声明。

## 系统架构

```
用户 (终端) --自然语言--> TUI (Ink) --> Agent 引擎 (ReAct + TODO堆栈)
                                          |
                          +---------------+---------------+
                          v                               v
                  MCP 管理器 (内置 Playwright)          MemoryManager
                          |                        (分层记忆: 工作/技能/情景/语义)
                          v
          @executeautomation/playwright-mcp-server
                   (独立子进程)
```

- **Agent 引擎**：负责 ReAct 循环、工具调用流、TODO 计划管理。
- **MemoryManager**：控制记忆的注入、更新与筛选，确保 LLM 上下文干净且有效。
- **MCP 管理器**：启动内置 Playwright 及用户可选的其他 MCP 服务器。
- **TUI**：Ink 渲染的终端界面，包含对话视图、操作面板、状态栏、命令面板。

## 命令体系

### 全局选项

| 选项                | 说明                                             |
| :------------------ | :----------------------------------------------- |
| `--config <path>`   | 指定配置文件路径（默认 `~/.pwcode/config.yaml`） |
| `--model <id>`      | 临时覆盖默认模型                                 |
| `--provider <name>` | 临时切换 LLM 提供商                              |
| `--headless`        | 浏览器无头模式                                   |
| `--verbose`         | 详细日志                                         |
| `--version`         | 显示版本                                         |

### 子命令

#### `pwcode chat`（默认）

启动交互式 TUI 会话。

```bash
pwcode chat
pwcode "搜索 Playwright MCP 并 Star 仓库"
```

**行内特殊命令**（以 `/` 开头）：

所有斜杠命令在主界面按 `/` 会弹出**命令面板**，支持模糊搜索，上下键选择，回车填入输入框，再回车执行。

| 命令                                              | 功能                               |
| :------------------------------------------------ | :--------------------------------- |
| `/save <name>`                                    | 保存当前录制为命名流程             |
| `/replay <name>`                                  | 回放已有流程（无需 LLM）           |
| `/export <name> [--lang ts|py] [--output <path>]` | 导出为 Playwright 脚本             |
| `/flows [list|show|delete|rename]`                | 管理流程文件                       |
| `/model`                                          | 打开模型管理面板（选择/添加模型）  |
| `/init`                                           | 初始化配置向导（API Key、模型等）  |
| `/config`                                         | 重新加载配置文件                   |
| `/show snapshot`                                  | 打印当前页面可访问性快照           |
| `/show screenshot`                                | 显示截图（需终端支持）             |
| `/pause`                                          | 暂停自动执行                       |
| `/resume`                                         | 继续执行                           |
| `/undo`                                           | 撤销上一步操作（实验性）           |
| `/status`                                         | 显示浏览器 URL、步骤数、当前模型等 |
| `/user`                                           | 编辑用户画像（USER.md）            |
| `/env`                                            | 编辑环境记忆（ENV.md）             |
| `/remember`                                       | 手动将当前工作记忆存入长期记忆     |
| `/help`                                           | 帮助                               |

#### `pwcode replay <flow-name> [--var key=value]`

回放已保存的流程（极速，无 LLM 参与）。

#### `pwcode export <flow-name>`

导出流程为 Playwright 脚本。

```bash
pwcode export login --lang ts --output ./tests/login.spec.ts
```

#### `pwcode flows <action>`

管理本地流程文件。

#### `pwcode init`

初始化用户目录 `~/.pwcode/`，包含默认配置和空的记忆/技能目录。同时启动向导式配置。

#### `pwcode mcp <action>`

管理额外的 MCP 服务器（内置 playwright 不可移除）。

## TUI 界面功能

- **ChatView**：流式渲染 Markdown 消息，支持鼠标滚轮滚动查看历史对话
- **TodoPanel**（侧边栏或顶部）：显示当前计划勾选框
- **StatusBar**（底部）：显示浏览器状态、工具调用数、当前模型、记忆状态
- **CommandPalette**（覆盖层）：按 `/` 触发，显示命令列表，模糊过滤，键盘选择
- **InputBox**：支持多行，`Enter` 发送，`Shift+Enter` 换行
- **复制粘贴**：终端原生支持，使用鼠标选择文本即可复制

### 快捷键

- `Esc`：取消命令面板 / 暂停
- `Ctrl+C`：退出
- `↑`/`↓`：在命令面板中导航 / 在对话视图中滚动
- `j`/`k`：在对话视图中滚动（vim 风格）
- `g`/`G`：滚动到顶部/底部

## 配置文件

配置文件默认位置：`~/.pwcode/config.yaml`

```yaml
# 模型配置
model:
  default: claude-sonnet-4-20250514
  provider: anthropic
  providers:
    anthropic:
      api_key: "${ANTHROPIC_API_KEY}"
      base_url: "https://api.anthropic.com"
      max_tokens: 4096
      temperature: 0
      models:
        - claude-sonnet-4-20250514
        - claude-opus-4-20250514
    openai:
      api_key: "${OPENAI_API_KEY}"
      base_url: "https://api.openai.com/v1"
      models:
        - gpt-4o
        - gpt-4-turbo
    ollama:
      base_url: "http://localhost:11434"
      models:
        - qwen2:7b
        - llama3:8b

# 浏览器设置
browser:
  headless: false
  default_browser: chromium
  viewport:
    width: 1280
    height: 720
  slow_mo: 0
  keep_open_on_exit: false

# 录制与回放
recording:
  enabled: true
  save_on_exit: true
  storage_path: "~/.pwcode/flows"
  export:
    default_lang: ts

# 界面
ui:
  theme: dark
  show_thoughts: true
  confirm_before_execute: false
  step_display: compact

# 记忆设置
memory:
  episodic_db_path: "~/.pwcode/memory/episodic.db"
  vector_provider: "chroma"
  vector_db_path: "~/.pwcode/memory/vector"
  freeze_files:
    user: "~/.pwcode/memory/USER.md"
    env: "~/.pwcode/memory/ENV.md"
  skill_path: "~/.pwcode/skills"
  consolidation_trigger:
    on_success: true
    on_user_command: true
    nudge_interval_seconds: 120
```

## 记忆系统

### 分层定义

| 层级     | 存储                                   | 内容                               | 注入时机                           | 防污染措施                         |
| :------- | :------------------------------------- | :--------------------------------- | :--------------------------------- | :--------------------------------- |
| 工作记忆 | 内存 + 临时文件                        | 当前 URL、步骤数、TODO 进度        | 每轮 LLM 调用                      | 白名单字段，XML 折叠，<=500 字符   |
| 技能记忆 | `~/.pwcode/skills/*.md`                | 经过验证的操作序列，可直接回放     | 任务匹配时（相似度+域名）          | 2次以上成功+用户确认；30天不用归档 |
| 情景记忆 | SQLite + FTS5                          | 历史任务摘要（关键词、结果、耗时） | 新会话启动，语义搜索 top-3，<=150字 | 只存结构化摘要，不存页面内容       |
| 语义记忆 | 向量 DB + 冻结文件 `USER.md`, `ENV.md` | 用户习惯、项目规范                 | 会话启动时一次性冻结为系统提示前缀 | 会话内不变，手动编辑后下一会话生效 |

### 技能文件格式

```markdown
# login-flow
- domain: example.com
- success_rate: 95%
- steps:
  1. navigate: https://admin.example.com/login
  2. type: { role: textbox, name: '用户名' } -> $USERNAME
  3. type: { role: textbox, name: '密码' } -> $PASSWORD
  4. click: { role: button, name: '登录' }
```

## 开发

```bash
# 安装依赖
npm install

# 开发模式
npm run dev

# 构建
npm run build

# 运行
npm start
```

## 项目结构

```
pwcode/
├── src/
│   ├── index.ts                 # CLI 入口，命令解析
│   ├── app.tsx                  # Ink TUI 主组件
│   ├── commands/
│   │   ├── chat.tsx             # chat 子命令（核心交互）
│   │   └── ...
│   ├── mcp/
│   │   ├── manager.ts           # MCP 服务器管理
│   │   ├── client-wrapper.ts    # MCP 客户端封装
│   │   └── utils.ts             # MCP 工具函数
│   ├── agent/
│   │   ├── loop.ts              # ReAct 主循环 + TODO 计划
│   │   ├── llm-provider.ts      # LLM Provider 抽象接口
│   │   ├── anthropic.ts         # Anthropic 实现
│   │   └── openai.ts            # OpenAI 实现
│   ├── memory/
│   │   └── manager.ts           # MemoryManager（分层调度）
│   ├── config/
│   │   ├── loader.ts            # 配置文件加载
│   │   └── defaults.ts          # 默认配置值
│   ├── ui/
│   │   ├── components/
│   │   │   ├── ChatView.tsx     # 对话视图
│   │   │   ├── InputBox.tsx     # 输入框
│   │   │   ├── StatusBar.tsx    # 状态栏
│   │   │   └── CommandPalette.tsx # 命令面板
│   │   └── theme.ts             # 主题色
│   └── utils/
│       └── logger.ts            # 日志工具
├── vite.config.ts
├── package.json
├── tsconfig.json
└── README.md
```

## 常见问题

**Q：为什么打招呼不会触发浏览器操作？**
A：因为长期记忆不会把页面快照或历史指令注入到当前上下文；工作记忆在无任务时几乎为空；情景/技能记忆只匹配相似度高的明确任务。LLM 看到"你好"只会以文本回复。

**Q：技能回放失败怎么办？**
A：回放引擎会捕获错误，截取当前页面简要快照，调用 LLM 仅一次来修正定位器，成功则更新技能文件，失败则通知用户并降级为正常 AI 操控。

**Q：我可以同时使用多个浏览器窗口吗？**
A：当前设计为单页面操控，后续版本可扩展多标签。

**Q：内置 Playwright MCP 如何升级？**
A：更新 `pwcode` 依赖的 `@executeautomation/playwright-mcp-server` 版本，重新发布 `pwcode`，用户 `npm update -g pwcode`。

## 许可证

MIT
