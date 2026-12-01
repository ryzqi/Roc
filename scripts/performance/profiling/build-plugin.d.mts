import type { Plugin } from 'vite';

export const profilingBoundaries: [file: string, symbol: string, boundary: string][];
export function rendererProfilingPlugin(root: string): Plugin;
export function preloadProfilingPlugin(root: string): Plugin;
