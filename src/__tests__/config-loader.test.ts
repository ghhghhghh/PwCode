import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// We test ConfigLoader by importing it fresh for each test
// to avoid singleton state issues

describe('ConfigLoader', () => {
  let testDir: string;

  beforeEach(() => {
    testDir = join(tmpdir(), `pwcode-test-${Date.now()}`);
    mkdirSync(testDir, { recursive: true });
  });

  afterEach(() => {
    try { rmSync(testDir, { recursive: true, force: true }); } catch {}
  });

  it('should create default config when file does not exist', async () => {
    const configPath = join(testDir, 'config.yaml');
    const { ConfigLoader } = await import('../config/loader.js');

    const loader = new ConfigLoader(configPath);
    const config = loader.load();

    expect(config).toBeDefined();
    expect(config.model).toBeDefined();
    expect(config.model.default).toBe('claude-sonnet-4-20250514');
    expect(config.model.provider).toBe('anthropic');
    expect(config.browser).toBeDefined();
    expect(config.browser.headless).toBe(false);
    expect(config.memory).toBeDefined();

    // Config file should be created
    expect(existsSync(configPath)).toBe(true);
  });

  it('should load existing config and merge with defaults', async () => {
    const configPath = join(testDir, 'config.yaml');
    writeFileSync(configPath, `
model:
  default: gpt-4o
  provider: openai
`, 'utf-8');

    const { ConfigLoader } = await import('../config/loader.js');
    const loader = new ConfigLoader(configPath);
    const config = loader.load();

    expect(config.model.default).toBe('gpt-4o');
    expect(config.model.provider).toBe('openai');
    // Defaults should still be present
    expect(config.browser).toBeDefined();
    expect(config.memory).toBeDefined();
  });

  it('should save config to disk', async () => {
    const configPath = join(testDir, 'config.yaml');
    const { ConfigLoader } = await import('../config/loader.js');

    const loader = new ConfigLoader(configPath);
    const config = loader.load();

    config.model.default = 'new-model';
    loader.save(config);

    // Reload and verify
    const loader2 = new ConfigLoader(configPath);
    const reloaded = loader2.load();
    expect(reloaded.model.default).toBe('new-model');
  });

  it('should update config with partial changes', async () => {
    const configPath = join(testDir, 'config.yaml');
    const { ConfigLoader } = await import('../config/loader.js');

    const loader = new ConfigLoader(configPath);
    loader.load();

    loader.update({ model: { default: 'test-model', provider: 'test', providers: {} } });

    const config = loader.getConfig();
    expect(config.model.default).toBe('test-model');
    expect(config.model.provider).toBe('test');
    // Other sections should remain intact
    expect(config.browser).toBeDefined();
  });

  it('should resolve environment variables in config', async () => {
    const configPath = join(testDir, 'config.yaml');
    process.env.TEST_API_KEY = 'test-key-12345';
    writeFileSync(configPath, `
model:
  default: test
  provider: test
  providers:
    test:
      api_key: "\${TEST_API_KEY}"
      base_url: "https://api.test.com"
      models:
        - test-model
`, 'utf-8');

    const { ConfigLoader } = await import('../config/loader.js');
    const loader = new ConfigLoader(configPath);
    const config = loader.load();

    expect(config.model.providers.test.api_key).toBe('test-key-12345');

    delete process.env.TEST_API_KEY;
  });
});
