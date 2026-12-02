import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { useEffect, useRef } from 'react';

interface Props {
  officeId: string;
  /** Changes when a new manager session starts; the terminal is cleared. */
  sessionKey: number;
}

// The terminal's night colours, warm to match the art palette (art/palette.hex).
const THEME = {
  background: '#2b1d23',
  foreground: '#f6e3bd',
  cursor: '#f2c14e',
  cursorAccent: '#2b1d23',
  selectionBackground: 'rgba(242, 193, 78, 0.35)',
  black: '#4a3038',
  red: '#e0716b',
  green: '#9cc76b',
  yellow: '#f2c14e',
  blue: '#8fc1de',
  magenta: '#a58bc9',
  cyan: '#8fc1de',
  white: '#e3bf8a',
  brightBlack: '#9a6a52',
  brightRed: '#f4a8a0',
  brightGreen: '#9cc76b',
  brightYellow: '#fbe38a',
  brightBlue: '#8fc1de',
  brightMagenta: '#a58bc9',
  brightCyan: '#8fc1de',
  brightWhite: '#fff7e6',
};

export function ManagerTerminal({ officeId, sessionKey }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const api = window.floorlead;
    const t = new Terminal({
      fontFamily: '"JetBrains Mono", "Cascadia Code", "Cascadia Mono", Consolas, Menlo, monospace',
      lineHeight: 1.15,
      fontSize: 13,
      cursorBlink: true,
      scrollback: 5000,
      theme: THEME,
      macOptionIsMeta: true,
    });
    const fit = new FitAddon();
    t.loadAddon(fit);
    t.open(el);
    term.current = t;

    // Copy with a selection, paste always: Ctrl on Windows, Cmd on macOS.
    t.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown' || !(e.ctrlKey || e.metaKey)) return true;
      const key = e.key.toLowerCase();
      if (key === 'c' && t.hasSelection()) {
        api.clipboardWrite(t.getSelection());
        t.clearSelection();
        return false;
      }
      if (key === 'v') {
        void api.clipboardRead().then((text) => t.paste(text));
        return false;
      }
      return true;
    });

    const resize = () => {
      try {
        fit.fit();
        api.managerResize(officeId, t.cols, t.rows);
      } catch {
        // Not laid out yet.
      }
    };
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    resize();

    const input = t.onData((data) => api.managerInput(officeId, data));
    const unsubscribe = api.onManagerData((id, data) => {
      if (id === officeId) t.write(data);
    });
    void api.managerBuffer(officeId).then((buffered) => {
      if (buffered) t.write(buffered);
    });
    t.focus();

    return () => {
      observer.disconnect();
      input.dispose();
      unsubscribe();
      t.dispose();
      term.current = null;
    };
  }, [officeId]);

  useEffect(() => {
    if (sessionKey > 0) term.current?.reset();
    term.current?.focus();
  }, [sessionKey]);

  return <div className="terminal" ref={host} />;
}
