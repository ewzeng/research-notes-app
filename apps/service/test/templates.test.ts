import { describe, expect, it } from "vitest";
import { RESEARCH_NOTES_INCORRECT_STYLE } from "../src/templates";

describe("incorrect-section LaTeX style", () => {
  it("renders a thin red rectangle without a title bar or heavy side stripe", () => {
    expect(RESEARCH_NOTES_INCORRECT_STYLE).toContain("breakable");
    expect(RESEARCH_NOTES_INCORRECT_STYLE).toContain("parbox=false");
    expect(RESEARCH_NOTES_INCORRECT_STYLE).toContain("oversize");
    expect(RESEARCH_NOTES_INCORRECT_STYLE).toContain("boxrule=0.55pt");
    expect(RESEARCH_NOTES_INCORRECT_STYLE).not.toContain("title=Incorrect");
    expect(RESEARCH_NOTES_INCORRECT_STYLE).not.toContain("borderline west");
  });
});
