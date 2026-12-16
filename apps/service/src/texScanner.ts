import type { AnchorRecord, IssueKind, IssueRecord, LinkRecord, ScanResult, SourceLocation } from "@research-notes/shared";

interface CommandMatch {
  name: string;
  optional?: string;
  args: string[];
  start: number;
}

const SUPPORTED = new Set(["researchanchor", "researchissue", "notelink"]);
const VERBATIM_ENVS = new Set(["verbatim", "Verbatim", "lstlisting", "minted"]);

export function scanTex(source: string, file: string): ScanResult {
  const diagnostics: string[] = [];
  const anchors: AnchorRecord[] = [];
  const issues: IssueRecord[] = [];
  const links: LinkRecord[] = [];
  const cleaned = maskIgnored(source);

  try {
    for (const command of commands(cleaned)) {
      const location = locate(source, file, command.start);
      if (command.name === "researchanchor") {
        anchors.push({ id: command.args[0]!.trim(), location });
      } else if (command.name === "notelink") {
        links.push({
          noteId: command.args[0]!.trim(),
          anchor: command.args[1]!.trim(),
          label: command.args[2]!.trim(),
          location
        });
      } else if (command.name === "researchissue") {
        const fields = parseKeyValues(command.optional ?? "");
        const kind = fields.kind as IssueKind;
        if (!fields.id || !fields.target || !fields.found || !fields.state || !isIssueKind(kind)) {
          diagnostics.push(`${file}:${location.line}: malformed \\researchissue fields`);
          continue;
        }
        if (fields.state !== "open" && fields.state !== "resolved") {
          diagnostics.push(`${file}:${location.line}: issue state must be open or resolved`);
          continue;
        }
        issues.push({
          id: fields.id,
          target: fields.target,
          kind,
          found: fields.found,
          state: fields.state,
          explanation: command.args[0]!.trim(),
          location,
          ...(fields.resolution ? { resolution: fields.resolution } : {})
        });
      }
    }
  } catch (error) {
    diagnostics.push(error instanceof Error ? error.message : String(error));
  }

  for (const duplicate of duplicates(anchors.map((a) => a.id))) diagnostics.push(`${file}: duplicate anchor ${duplicate}`);
  for (const duplicate of duplicates(issues.map((i) => i.id))) diagnostics.push(`${file}: duplicate issue ${duplicate}`);
  const anchorIds = new Set(anchors.map((a) => a.id));
  for (const issue of issues) {
    if (issue.target !== "note-root" && !anchorIds.has(issue.target)) {
      diagnostics.push(`${file}:${issue.location.line}: missing issue target ${issue.target}`);
    }
  }

  return { complete: diagnostics.length === 0, diagnostics, anchors, issues, links };
}

function* commands(source: string): Generator<CommandMatch> {
  for (let i = 0; i < source.length; i += 1) {
    if (source[i] !== "\\") continue;
    const match = /^\\([A-Za-z@]+)/.exec(source.slice(i));
    if (!match || !SUPPORTED.has(match[1]!)) continue;
    const name = match[1]!;
    let cursor = skipSpace(source, i + match[0].length);
    let optional: string | undefined;
    if (source[cursor] === "[") {
      const read = readBalanced(source, cursor, "[", "]");
      optional = read.value;
      cursor = skipSpace(source, read.end);
    }
    const argCount = name === "notelink" ? 3 : 1;
    const args: string[] = [];
    for (let n = 0; n < argCount; n += 1) {
      if (source[cursor] !== "{") throw new Error(`Malformed \\${name} near character ${i}: missing argument ${n + 1}`);
      const read = readBalanced(source, cursor, "{", "}");
      args.push(read.value);
      cursor = skipSpace(source, read.end);
    }
    yield { name, ...(optional !== undefined ? { optional } : {}), args, start: i };
    i = cursor - 1;
  }
}

function maskIgnored(source: string): string {
  const chars = [...source];
  let verbatim: string | undefined;
  for (let i = 0; i < chars.length; i += 1) {
    if (verbatim) {
      const end = `\\end{${verbatim}}`;
      if (source.startsWith(end, i)) {
        verbatim = undefined;
        i += end.length - 1;
      } else if (chars[i] !== "\n") chars[i] = " ";
      continue;
    }
    const begin = /^\\begin\{([^}]+)\}/.exec(source.slice(i));
    if (begin && VERBATIM_ENVS.has(begin[1]!)) {
      verbatim = begin[1];
      for (let j = i; j < i + begin[0].length; j += 1) if (chars[j] !== "\n") chars[j] = " ";
      i += begin[0].length - 1;
      continue;
    }
    if (chars[i] === "%" && !isEscaped(source, i)) {
      while (i < chars.length && chars[i] !== "\n") chars[i++] = " ";
    }
  }
  return chars.join("");
}

function readBalanced(source: string, start: number, open: string, close: string): { value: string; end: number } {
  let depth = 0;
  for (let i = start; i < source.length; i += 1) {
    if (source[i] === open && !isEscaped(source, i)) depth += 1;
    else if (source[i] === close && !isEscaped(source, i)) {
      depth -= 1;
      if (depth === 0) return { value: source.slice(start + 1, i), end: i + 1 };
    }
  }
  throw new Error(`Unbalanced ${open}${close} argument near character ${start}`);
}

function parseKeyValues(input: string): Record<string, string> {
  const result: Record<string, string> = {};
  let start = 0;
  let depth = 0;
  for (let i = 0; i <= input.length; i += 1) {
    const c = input[i];
    if (c === "{" && !isEscaped(input, i)) depth += 1;
    if (c === "}" && !isEscaped(input, i)) depth -= 1;
    if ((c === "," && depth === 0) || i === input.length) {
      const part = input.slice(start, i).trim();
      const eq = part.indexOf("=");
      if (eq > 0) result[part.slice(0, eq).trim()] = unbrace(part.slice(eq + 1).trim());
      start = i + 1;
    }
  }
  return result;
}

function locate(source: string, file: string, offset: number): SourceLocation {
  const before = source.slice(0, offset);
  const lines = before.split("\n");
  return { file, line: lines.length, column: (lines.at(-1)?.length ?? 0) + 1 };
}

function skipSpace(source: string, start: number): number {
  let i = start;
  while (/\s/.test(source[i] ?? "")) i += 1;
  return i;
}

function isEscaped(source: string, index: number): boolean {
  let slashes = 0;
  for (let i = index - 1; i >= 0 && source[i] === "\\"; i -= 1) slashes += 1;
  return slashes % 2 === 1;
}

function unbrace(value: string): string {
  return value.startsWith("{") && value.endsWith("}") ? value.slice(1, -1) : value;
}

function duplicates(values: string[]): string[] {
  const seen = new Set<string>();
  const result = new Set<string>();
  for (const value of values) (seen.has(value) ? result : seen).add(value);
  return [...result];
}

function isIssueKind(value: string): value is IssueKind {
  return value === "needs-checking" || value === "gap" || value === "false-statement";
}
