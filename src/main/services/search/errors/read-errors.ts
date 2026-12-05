/** Target/content failures never invalidate a provider credential or trip its circuit. */
export class ReadTargetError extends Error {
  readonly terminal: boolean;
  readonly httpStatus: number | null;
  constructor(readonly code: string, options: {terminal?: boolean; httpStatus?: number} = {}) {
    super('网页目标无法读取。');
    this.name = 'ReadTargetError';
    this.terminal = options.terminal ?? false;
    this.httpStatus = options.httpStatus ?? null;
  }
}
