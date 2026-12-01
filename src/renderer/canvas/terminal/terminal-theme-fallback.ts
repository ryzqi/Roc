/**
 * Fallback palette for xterm before the renderer has resolved semantic theme tokens.
 * Normal runtime colours come from tokens.css; keep these defaults out of TSX.
 */
export const terminalThemeFallback = {
  background: '#0c121e',
  foreground: '#dce4ef',
  cursor: '#7aa7ff',
  selectionBackground: 'rgba(122, 167, 255, 0.28)',
  black: '#1f2430',
  red: '#e06c75',
  green: '#98c379',
  yellow: '#e5c07b',
  blue: '#61afef',
  magenta: '#c678dd',
  cyan: '#56b6c2',
  white: '#dce4ef',
  brightBlack: '#5c6773',
  brightRed: '#ef8a96',
  brightGreen: '#b4d39a',
  brightYellow: '#f0d399',
  brightBlue: '#82c0f5',
  brightMagenta: '#d7a3e8',
  brightCyan: '#7fcdd5',
  brightWhite: '#ffffff'
} as const;
