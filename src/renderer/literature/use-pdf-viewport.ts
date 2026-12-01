import {useEffect, useRef, useState} from 'react';

export function usePdfViewport({viewActive, documentKey: key, selectionKey, initialPage}: {
  viewActive: boolean; documentKey: string; selectionKey: string; initialPage: number;
}) {
  const [pageSelection, setPageSelection] = useState<{key: string; page: number} | null>(null);
  const [zoomSelection, setZoomSelection] = useState<{key: string; value: number} | null>(null);
  const [pageDraft, setPageDraft] = useState('');
  const [pageError, setPageError] = useState<string | null>(null);
  const [width, setWidth] = useState(0);
  const [height,setHeight]=useState(0),[fitPage,setFitPage]=useState(false);
  const scrollRef=useRef<HTMLDivElement>(null);
  const areaRef = useRef<HTMLDivElement>(null);
  const [pixelRatio, setPixelRatio] = useState(() => window.devicePixelRatio);
  const pageKey = JSON.stringify([key, selectionKey]);
  const pageNumber = pageSelection?.key === pageKey ? pageSelection.page : initialPage;
  const zoom = zoomSelection?.key === key ? zoomSelection.value : 1;
  // Height changes caused by scrollbars do not change an adapt-to-width bitmap.
  const fitHeight = fitPage ? height : 0;
  const rasterKey = JSON.stringify([key, pageNumber, width, fitHeight, fitPage, zoom, pixelRatio]);
  useEffect(() => {
    if (!viewActive) return;
    const area = areaRef.current!;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(area);
    return () => observer.disconnect();
  }, [viewActive]);
  useEffect(()=>{if(!viewActive)return;const element=scrollRef.current!;const observer=new ResizeObserver(([entry])=>setHeight(Math.floor(entry.contentRect.height)));observer.observe(element);return()=>observer.disconnect();},[viewActive]);
  useEffect(() => {
    if (!viewActive) return;
    const update = (): void => setPixelRatio(window.devicePixelRatio);
    update();
    const query = matchMedia(`(resolution: ${pixelRatio}dppx)`);
    query.addEventListener('change', update); window.addEventListener('resize', update);
    return () => {query.removeEventListener('change', update); window.removeEventListener('resize', update);};
  }, [viewActive, pixelRatio]);
  useEffect(() => {setPageDraft(String(pageNumber)); setPageError(null);}, [pageKey, pageNumber]);

  return {pageKey, pageNumber, zoom, rasterKey, scrollRef, areaRef, width, fitHeight, fitPage, pixelRatio,
    pageDraft, pageError, setPageDraft, setPageError, setPageSelection, setZoomSelection, setFitPage};
}
