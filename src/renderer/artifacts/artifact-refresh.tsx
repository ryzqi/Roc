import {DetailsMotion} from '../shared/DetailsMotion';
import {createContext, useContext, useEffect, useRef} from 'react';

/** Only the inspector may replace its snapshot. Historical or edited views stay pinned. */
export const ArtifactRefresh = createContext<(() => void) | null>(null);

export function useReportRefresh(staleArtifact: boolean, pinned: boolean, staleReport?: string, reread?: () => void): void {
  const refresh = useContext(ArtifactRefresh);
  const attempted = useRef<string | null>(null);
  useEffect(() => {
    if (pinned) return;
    if (staleArtifact) {refresh?.(); return;}
    if (staleReport && attempted.current === null && reread) {
      attempted.current = staleReport;
      reread();
    }
  }, [staleArtifact, pinned, refresh, staleReport, reread]);
}

export function PreviousReport({report}: {report: unknown}): React.JSX.Element {
  return <DetailsMotion className="min-w-0 text-ink-muted">
    <summary>上次读取的报告（当前来源未复核）</summary>
    <pre className="whitespace-pre-wrap break-all">{JSON.stringify(report, null, 2)}</pre>
  </DetailsMotion>;
}
