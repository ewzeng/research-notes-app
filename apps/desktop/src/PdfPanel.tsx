import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { EventBus, PDFFindController, PDFLinkService, PDFViewer } from "pdfjs-dist/legacy/web/pdf_viewer.mjs";
import "pdfjs-dist/legacy/web/pdf_viewer.css";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.mjs?url";
import { useEffect, useRef, useState } from "react";
import type { ApiClient } from "./api";
import { capturePdfView, restorePdfView, type PdfViewState } from "./pdfView";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export interface PdfJump { page: number; x: number; y: number; nonce: number }

export function PdfPanel({ api, noteId, version, initialView, jump, onNoteLink, onPdfPoint, onViewChange, onReady }: {
  api: ApiClient;
  noteId: string | undefined;
  version: number;
  initialView: PdfViewState | undefined;
  jump: PdfJump | undefined;
  onNoteLink(noteId: string, anchor: string): void;
  onPdfPoint(position: { page: number; x: number; y: number }): void;
  onViewChange(value: PdfViewState): void;
  onReady: ((element: HTMLElement) => void) | undefined;
}) {
  const container = useRef<HTMLDivElement>(null);
  const viewerHost = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<PDFViewer | null>(null);
  const findRef = useRef<PDFFindController | null>(null);
  const eventBusRef = useRef<EventBus | null>(null);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string>();
  const defaultView: PdfViewState = initialView ?? { page: 1, offset: 0, zoom: "page-width" };
  const viewRef = useRef<PdfViewState>(defaultView);
  const viewNoteIdRef = useRef(noteId);
  const [zoom, setZoom] = useState(defaultView.zoom);

  useEffect(() => {
    if (viewNoteIdRef.current !== noteId) {
      viewNoteIdRef.current = noteId;
      viewRef.current = initialView ?? { page: 1, offset: 0, zoom: "page-width" };
      setZoom(viewRef.current.zoom);
    }
    if (!container.current || !viewerHost.current || !noteId || version < 1) return;
    let cancelled = false;
    const eventBus = new EventBus();
    eventBusRef.current = eventBus;
    const linkService = new PDFLinkService({ eventBus });
    const findController = new PDFFindController({ eventBus, linkService });
    const viewer = new PDFViewer({ container: container.current, viewer: viewerHost.current, eventBus, linkService, findController, textLayerMode: 1 });
    viewerRef.current = viewer;
    findRef.current = findController;
    linkService.setViewer(viewer);
    eventBus.on("pagesinit", () => {
      const containerElement = container.current;
      if (!containerElement) return;
      const savedView = { ...viewRef.current };
      restorePdfView(viewer, containerElement, savedView);
      setZoom(savedView.zoom);
      requestAnimationFrame(() => {
        containerElement.scrollTop = savedView.offset;
        containerElement.scrollLeft = savedView.left ?? 0;
        const restored = capturePdfView(viewer, containerElement);
        viewRef.current = restored;
        onViewChange(restored);
      });
    });
    eventBus.on("pagechanging", ({ pageNumber }: { pageNumber: number }) => {
      const next = { page: pageNumber, offset: container.current?.scrollTop ?? 0, left: container.current?.scrollLeft ?? 0, zoom: viewer.currentScaleValue };
      viewRef.current = next;
      onViewChange(next);
    });
    const load = async () => {
      try {
        setError(undefined);
        const bytes = await api.bytes(`/api/preview?noteId=${encodeURIComponent(noteId)}&v=${version}`);
        const document = await pdfjs.getDocument({ data: bytes }).promise;
        if (cancelled) { await document.destroy(); return; }
        viewer.setDocument(document);
        linkService.setDocument(document);
        findController.setDocument(document);
      } catch (reason) { if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason)); }
    };
    void load();
    onReady?.(container.current);
    return () => {
      cancelled = true;
      if (container.current && viewerRef.current) viewRef.current = capturePdfView(viewerRef.current, container.current);
      viewerRef.current = null; findRef.current = null; eventBusRef.current = null;
    };
  }, [api, noteId, version]);


  useEffect(() => {
    const handleZoom = (event: Event) => {
      const direction = (event as CustomEvent<number>).detail;
      const viewer = viewerRef.current;
      if (!viewer || (direction !== 1 && direction !== -1)) return;
      const value = Math.max(0.5, Math.min(4, viewer.currentScale + direction * 0.1));
      const nextZoom = String(Math.round(value * 100) / 100);
      viewer.currentScaleValue = nextZoom;
      setZoom(nextZoom);
    };
    window.addEventListener("research-notes-pdf-zoom", handleZoom);
    return () => window.removeEventListener("research-notes-pdf-zoom", handleZoom);
  }, []);

  useEffect(() => {
    if (!jump || !viewerRef.current) return;
    viewerRef.current.scrollPageIntoView({ pageNumber: jump.page, destArray: [null, { name: "XYZ" }, jump.x, jump.y, null] });
  }, [jump]);

  const search = (next: string, again = false) => {
    setQuery(next);
    eventBusRef.current?.dispatch("find", { source: window, type: again ? "again" : "", query: next, phraseSearch: true, caseSensitive: false, entireWord: false, highlightAll: true, findPrevious: false, matchDiacritics: false });
  };

  const click = (event: React.MouseEvent) => {
    const anchor = (event.target as HTMLElement).closest("a") as HTMLAnchorElement | null;
    if (!anchor) return;
    const match = /^researchnote:\/\/([^/]+)\/(.*)$/.exec(anchor.href);
    if (match) { event.preventDefault(); onNoteLink(decodeURIComponent(match[1]!), decodeURIComponent(match[2]!)); }
  };

  const doubleClick = (event: React.MouseEvent) => {
    const page = (event.target as HTMLElement).closest(".page") as HTMLElement | null;
    if (!page || !container.current || !viewerRef.current) return;
    const pageNumber = Number(page.dataset.pageNumber);
    const view = viewerRef.current.getPageView(pageNumber - 1);
    const rect = page.getBoundingClientRect();
    const [x, y] = view.viewport.convertToPdfPoint(event.clientX - rect.left, event.clientY - rect.top);
    onPdfPoint({ page: pageNumber, x, y });
  };

  const changeZoom = (value: string) => {
    setZoom(value);
    if (viewerRef.current) viewerRef.current.currentScaleValue = value;
  };

  if (!noteId) return <div className="empty-panel">Create or select a note to see its PDF.</div>;
  if (version < 1) return <div className="empty-panel">No successful PDF yet. Save and build the note.</div>;
  return <div className="pdf-shell">
    <div className="pdf-toolbar">
      <input value={query} onChange={(event) => search(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") search(query, true); }} placeholder="Find in PDF" aria-label="Find in PDF" />
      <button onClick={() => changeZoom("page-width")}>Fit width</button>
      <button onClick={() => changeZoom("page-fit")}>Fit page</button>
      <button onClick={() => changeZoom(String(Math.max(0.5, (viewerRef.current?.currentScale ?? 1) - 0.1)))}>−</button>
      <button onClick={() => changeZoom(String(Math.min(4, (viewerRef.current?.currentScale ?? 1) + 0.1)))}>+</button>
    </div>
    {error && <div className="panel-error">{error}</div>}
    <div ref={container} className="pdf-container" tabIndex={0} onClick={click} onDoubleClick={doubleClick} aria-label="PDF preview">
      <div ref={viewerHost} className="pdfViewer" />
    </div>
  </div>;
}
