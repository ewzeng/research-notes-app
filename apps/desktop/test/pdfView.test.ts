import { describe, expect, it } from "vitest";
import { capturePdfView, restorePdfView } from "../src/pdfView";

describe("PDF view state", () => {
  it("captures the visible page, horizontal and vertical position, and zoom", () => {
    const viewer = { currentPageNumber: 4, currentScaleValue: "1.25" };
    const container = { scrollTop: 738, scrollLeft: 246 } as HTMLElement;
    expect(capturePdfView(viewer, container)).toEqual({ page: 4, offset: 738, left: 246, zoom: "1.25" });
  });

  it("restores page, both scroll positions, and zoom after a document reload", () => {
    const viewer = { currentPageNumber: 1, currentScaleValue: "page-width" };
    const container = { scrollTop: 0, scrollLeft: 0 } as HTMLElement;
    restorePdfView(viewer, container, { page: 4, offset: 738, left: 246, zoom: "1.25" });
    expect(viewer).toEqual({ currentPageNumber: 4, currentScaleValue: "1.25" });
    expect(container.scrollTop).toBe(738);
    expect(container.scrollLeft).toBe(246);
  });

  it("defaults horizontal position to zero for older saved views", () => {
    const viewer = { currentPageNumber: 1, currentScaleValue: "1" };
    const container = { scrollTop: 0, scrollLeft: 300 } as HTMLElement;
    restorePdfView(viewer, container, { page: 2, offset: 80, zoom: "1" });
    expect(container.scrollLeft).toBe(0);
  });
});
