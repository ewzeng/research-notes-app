import { describe, expect, it } from "vitest";
import { scanTex } from "../src/texScanner.js";

describe("scanTex", () => {
  it("finds literal anchors, issues, and links while preserving locations", () => {
    const source = String.raw`\researchanchor{arg:one}
\researchissue[
 id=issue-1,
 target=arg:one,
 kind=gap,
 found=2026-12-16,
 state=open
]{The {uniform} estimate is missing.}
See \notelink{n-other}{lem:bound}{the bound}.
`;
    const result = scanTex(source, "/notes/main.tex");
    expect(result.complete).toBe(true);
    expect(result.anchors).toMatchObject([{ id: "arg:one", location: { line: 1 } }]);
    expect(result.issues[0]).toMatchObject({ id: "issue-1", target: "arg:one", kind: "gap", state: "open", explanation: "The {uniform} estimate is missing." });
    expect(result.links[0]).toMatchObject({ noteId: "n-other", anchor: "lem:bound", label: "the bound" });
  });

  it("ignores comments and supported verbatim environments", () => {
    const source = String.raw`% \researchanchor{commented}
\begin{verbatim}
\researchissue[id=fake,target=note-root,kind=gap,found=2026-01-01,state=open]{fake}
\end{verbatim}
\researchanchor{real}
`;
    expect(scanTex(source, "main.tex").anchors.map((item) => item.id)).toEqual(["real"]);
    expect(scanTex(source, "main.tex").issues).toEqual([]);
  });

  it("marks missing targets, duplicate IDs, and malformed arguments incomplete", () => {
    const source = String.raw`\researchanchor{same}
\researchanchor{same}
\researchissue[id=i,target=missing,kind=gap,found=2026-01-01,state=open]{gap}
`;
    const result = scanTex(source, "main.tex");
    expect(result.complete).toBe(false);
    expect(result.diagnostics.join("\n")).toContain("duplicate anchor same");
    expect(result.diagnostics.join("\n")).toContain("missing issue target missing");
  });
});
