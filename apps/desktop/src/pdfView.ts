export interface PdfViewState { page: number; offset: number; zoom: string }

export interface PdfViewPort {
  currentPageNumber: number;
  currentScaleValue: string;
}

export function capturePdfView(viewer: PdfViewPort, container: Pick<HTMLElement, "scrollTop">): PdfViewState {
  return { page: viewer.currentPageNumber, offset: container.scrollTop, zoom: viewer.currentScaleValue };
}

export function restorePdfView(viewer: PdfViewPort, container: Pick<HTMLElement, "scrollTop">, view: PdfViewState): void {
  viewer.currentScaleValue = view.zoom;
  viewer.currentPageNumber = view.page;
  container.scrollTop = view.offset;
}
