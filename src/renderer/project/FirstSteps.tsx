import {useEffect, useRef} from 'react';
import {formSecondaryButtonClass} from '../shared/form-ui';

export function FirstSteps({writable, requestId, onDismiss, onDiscover, onImport, onRead, onAsk, onWrite}: {
  requestId: number;
  writable: boolean; onDismiss: () => void; onDiscover: () => void; onImport: () => void;
  onRead: () => void; onAsk: () => void; onWrite: () => void;
}): React.JSX.Element {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (requestId === 0) return;
    heading.current?.focus({preventScroll: true});
    heading.current?.scrollIntoView({block: 'nearest'});
  }, [requestId]);
  return <section aria-labelledby="overview-first-steps-heading" data-testid="overview-first-steps"
    className="overview-first-steps">
    <header className="flex min-w-0 flex-wrap items-center justify-between gap-3">
      <h2 ref={heading} tabIndex={-1} id="overview-first-steps-heading" className="rounded-control text-[length:var(--font-h2-size)] font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring">开始使用</h2>
      <button type="button" className={formSecondaryButtonClass} data-testid="overview-first-steps-skip" onClick={onDismiss}>跳过引导</button>
    </header>
    <ol className="overview-steps" aria-label="研究入门">
      <li className="overview-step">
        <span className="overview-step-number" aria-hidden="true">1</span>
        <div className="overview-step-content">
          <h3>收集文献</h3>
          <p>{writable ? '检索相关论文，或导入已有 PDF。' : '检索相关论文，查看研究资料。'}</p>
          <div className="overview-step-actions">
            <button type="button" className={formSecondaryButtonClass} data-testid="overview-first-steps-discover" onClick={onDiscover}>检索论文</button>
            {writable ? <button type="button" className={formSecondaryButtonClass} data-testid="overview-first-steps-import" onClick={onImport}>导入 PDF</button> : null}
          </div>
        </div>
      </li>
      <li className="overview-step">
        <span className="overview-step-number" aria-hidden="true">2</span>
        <div className="overview-step-content">
          <h3>阅读与整理</h3>
          <p>{writable ? '阅读原文、记录笔记，围绕资料提问。' : '阅读已保存的原文、笔记与资料。'}</p>
          <div className="overview-step-actions">
            <button type="button" className={formSecondaryButtonClass} data-testid="overview-first-steps-read" onClick={onRead}>打开文献库</button>
            <button type="button" className={formSecondaryButtonClass} data-testid="overview-first-steps-ask" onClick={onAsk}>问我的资料</button>
          </div>
        </div>
      </li>
      <li className="overview-step">
        <span className="overview-step-number" aria-hidden="true">3</span>
        <div className="overview-step-content">
          <h3>撰写文稿</h3>
          <p>{writable ? '打开项目文稿，整理研究与引用。' : '打开项目文稿，查看研究与引用。'}</p>
          <div className="overview-step-actions">
            <button type="button" className={formSecondaryButtonClass} data-testid="overview-first-steps-write" onClick={onWrite}>打开写作</button>
          </div>
        </div>
      </li>
    </ol>
  </section>;
}
