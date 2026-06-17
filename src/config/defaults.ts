/**
 * PwCode 默认配置
 * 严格按照 PwCode.md 第7节配置文件参考
 */

export interface ModelProviderConfig {
  api_key?: string;
  base_url: string;
  max_tokens?: number;
  temperature?: number;
  models: string[];
}

export interface ModelConfig {
  default: string;
  provider: string;
  providers: Record<string, ModelProviderConfig>;
}

export interface BrowserConfig {
  headless: boolean;
  default_browser: string;
  viewport: {
    width: number;
    height: number;
  };
  slow_mo: number;
  keep_open_on_exit: boolean;
}

export interface RecordingConfig {
  enabled: boolean;
  save_on_exit: boolean;
  storage_path: string;
  export: {
    default_lang: string;
  };
}

export interface UIConfig {
  theme: string;
  show_thoughts: boolean;
  confirm_before_execute: boolean;
  step_display: string;
}

export interface MemoryConfig {
  episodic_db_path: string;
  vector_provider: string;
  vector_db_path: string;
  freeze_files: {
    user: string;
    env: string;
  };
  skill_path: string;
  consolidation_trigger: {
    on_success: boolean;
    on_user_command: boolean;
    nudge_interval_seconds: number;
  };
}

export interface ShortcutConfig {
  name: string;
  description: string;
  steps: Array<Record<string, string>>;
}

export interface PwCodeConfig {
  model: ModelConfig;
  browser: BrowserConfig;
  recording: RecordingConfig;
  ui: UIConfig;
  memory: MemoryConfig;
  shortcuts: ShortcutConfig[];
  mcp_servers: string[];
}

export function getDefaultConfig(): PwCodeConfig {
  return {
    model: {
      default: 'claude-sonnet-4-20250514',
      provider: 'anthropic',
      providers: {
        anthropic: {
          api_key: '${ANTHROPIC_API_KEY}',
          base_url: 'https://api.anthropic.com',
          max_tokens: 4096,
          temperature: 0,
          models: [
            'claude-sonnet-4-20250514',
            'claude-opus-4-20250514',
          ],
        },
        openai: {
          api_key: '${OPENAI_API_KEY}',
          base_url: 'https://api.openai.com/v1',
          models: [
            'gpt-4o',
            'gpt-4-turbo',
          ],
        },
        ollama: {
          base_url: 'http://localhost:11434',
          models: [
            'qwen2:7b',
            'llama3:8b',
          ],
        },
      },
    },
    browser: {
      headless: false,
      default_browser: 'chromium',
      viewport: {
        width: 1280,
        height: 720,
      },
      slow_mo: 0,
      keep_open_on_exit: false,
    },
    recording: {
      enabled: true,
      save_on_exit: true,
      storage_path: '~/.pwcode/flows',
      export: {
        default_lang: 'ts',
      },
    },
    ui: {
      theme: 'dark',
      show_thoughts: true,
      confirm_before_execute: false,
      step_display: 'compact',
    },
    memory: {
      episodic_db_path: '~/.pwcode/memory/episodic.db',
      vector_provider: 'chroma',
      vector_db_path: '~/.pwcode/memory/vector',
      freeze_files: {
        user: '~/.pwcode/memory/USER.md',
        env: '~/.pwcode/memory/ENV.md',
      },
      skill_path: '~/.pwcode/skills',
      consolidation_trigger: {
        on_success: true,
        on_user_command: true,
        nudge_interval_seconds: 120,
      },
    },
    shortcuts: [],
    mcp_servers: [],
  };
}
