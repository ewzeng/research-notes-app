import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef } from "react";
import type { CSSProperties } from "react";

export function TerminalPanel({ onReady, backgroundColor }: { onReady?: (element: HTMLElement, focus: () => void) => void; backgroundColor: string }) {
  const host = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | undefined>(undefined);

  useEffect(() => {
    if (!host.current) return;
    const terminal = new Terminal({
      cursorBlink: true,
      fontFamily: '"Iosevka Nerd Font Mono", "Iosevka Nerd Font", "Cascadia Mono", "JetBrains Mono", Consolas, monospace',
      fontSize: 14,
      lineHeight: 1.15,
      allowProposedApi: false,
      theme: { background: backgroundColor, foreground: "#c0caf5", cursor: "#c0caf5", selectionBackground: "#283457" }
    });
    const fit = new FitAddon();
    terminalRef.current = terminal;
    terminal.loadAddon(fit);
    terminal.open(host.current);
    fit.fit();
    onReady?.(host.current, () => terminal.focus());
    void window.researchNotes.terminal.start();
    const input = terminal.onData((data) => window.researchNotes.terminal.write(data));
    const removeData = window.researchNotes.terminal.onData((data) => terminal.write(data));
    const removeExit = window.researchNotes.terminal.onExit((code) => terminal.writeln(`\r\n[Neovim exited with code ${code}]`));
    const observer = new ResizeObserver(() => {
      try { fit.fit(); window.researchNotes.terminal.resize(terminal.cols, terminal.rows); } catch { /* transient zero-size panel */ }
    });
    observer.observe(host.current);
    return () => { observer.disconnect(); input.dispose(); removeData(); removeExit(); terminal.dispose(); terminalRef.current = undefined; };
  }, [onReady]);

  useEffect(() => {
    const terminal = terminalRef.current;
    if (terminal) terminal.options.theme = { ...terminal.options.theme, background: backgroundColor };
  }, [backgroundColor]);

  return <div ref={host} className="terminal-host" style={{ "--terminal-background": backgroundColor } as CSSProperties} tabIndex={0} aria-label="Neovim editor" />;
}
