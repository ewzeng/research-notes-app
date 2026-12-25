export interface PdfViewState { page: number; offset: number; left?: number; zoom: string }

export interface PdfViewPort {
  currentPageNumber: number;
  currentScaleValue: string;
}

export function capturePdfView(viewer: PdfViewPort, container: Pick<HTMLElement, "scrollTop" | "scrollLeft">): PdfViewState {
  return { page: viewer.currentPageNumber, offset: container.scrollTop, left: container.scrollLeft, zoom: viewer.currentScaleValue };
}

export function restorePdfView(viewer: PdfViewPort, container: Pick<HTMLElement, "scrollTop" | "scrollLeft">, view: PdfViewState): void {
  viewer.currentScaleValue = view.zoom;
  viewer.currentPageNumber = view.page;
  container.scrollTop = view.offset;
  container.scrollLeft = view.left ?? 0;
}
