import { describe, expect, it } from "vitest";
import { capturePdfView, restorePdfView } from "../src/pdfView";

describe("PDF view state", () => {
  it("captures the visible page, scroll offset, and zoom", () => {
    const viewer = { currentPageNumber: 4, currentScaleValue: "1.25" };
    const container = { scrollTop: 738 } as HTMLElement;
    expect(capturePdfView(viewer, container)).toEqual({ page: 4, offset: 738, zoom: "1.25" });
  });

  it("restores page, scroll offset, and zoom after a document reload", () => {
    const viewer = { currentPageNumber: 1, currentScaleValue: "page-width" };
    const container = { scrollTop: 0 } as HTMLElement;
    restorePdfView(viewer, container, { page: 4, offset: 738, zoom: "1.25" });
    expect(viewer).toEqual({ currentPageNumber: 4, currentScaleValue: "1.25" });
    expect(container.scrollTop).toBe(738);
  });
});
