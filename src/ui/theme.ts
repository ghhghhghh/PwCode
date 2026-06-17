/**
 * PwCode 主题配置
 * 不使用 emoji，使用纯文本和 ASCII 字符
 */

export const theme = {
  colors: {
    primary: '#00D4FF',
    secondary: '#FF6B6B',
    success: '#51CF66',
    warning: '#FFD43B',
    error: '#FF6B6B',
    info: '#74C0FC',
    muted: '#868E96',
    background: '#1A1B1E',
    foreground: '#E9ECEF',
    border: '#373A40',
    highlight: '#373A40',
  },
  symbols: {
    // 使用 ASCII 字符代替 emoji
    prompt: '>',
    bullet: '-',
    check: '[x]',
    uncheck: '[ ]',
    arrow_right: '->',
    arrow_left: '<-',
    arrow_up: '^',
    arrow_down: 'v',
    separator: '---',
    dot: '*',
    loading: '...',
    success: '[OK]',
    error: '[ERR]',
    warning: '[WARN]',
    info: '[INFO]',
    tool: '[TOOL]',
    user: '[USER]',
    assistant: '[AI]',
    system: '[SYS]',
  },
  layout: {
    statusBarHeight: 1,
    inputBoxMinHeight: 3,
    chatViewMinHeight: 10,
    commandPaletteMaxHeight: 10,
  },
};

export type Theme = typeof theme;
