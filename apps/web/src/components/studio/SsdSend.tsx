import { useState, type ReactNode } from "react";
import { fmtBytes } from "../../lib/format";
import { SSD_IDLE, sendToSsd, type SsdKind, type SsdState } from "../../lib/studio";
import { Icon, InlineError } from "../ui/primitives";

/** What the user sees once the copy is in the SSD folder: the share path to open, with a Copy button. */
export function SsdResult({ state }: { state: SsdState }) {
  const [copied, setCopied] = useState(false);
  if (state.phase === "idle") return null;
  if (state.phase === "error") return <InlineError>{state.error}</InlineError>;
  if (state.phase === "running") {
    return <div className="hub-line" data-state="active" aria-live="polite">
      <div className="hub-line-head"><i aria-hidden className="hub-dot" /><b>{state.stage || "Copying"}</b>
        <span className="hub-muted">{state.total ? `${fmtBytes(state.copied ?? 0)} / ${fmtBytes(state.total)}` : `${state.percent}%`}</span></div>
      <div className="hub-bar" role="progressbar" aria-valuenow={state.percent} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${Math.max(2, state.percent)}%` }} /></div>
    </div>;
  }
  const path = state.share ?? "";
  return <div className="hub-line" data-state="done">
    <div className="hub-line-head"><i aria-hidden className="hub-dot" /><b>In the SSD folder</b>{state.total ? <span className="hub-muted">{fmtBytes(state.total)}</span> : null}</div>
    <div className="hub-path"><code className="select-text">{path}</code>
      <button type="button" className="btn-quiet" onClick={() => { void navigator.clipboard?.writeText(path); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>{copied ? "Copied" : "Copy path"}</button></div>
  </div>;
}

/** State plus start for one item. The button goes with the row's actions, the result wherever there is room. */
export function useSsdSend(kind: SsdKind, id: string) {
  const [state, setState] = useState<SsdState>(SSD_IDLE);
  return { state, start: () => void sendToSsd(kind, id, setState) };
}

export function SsdButton({ send, label = "Send to SSD folder" }: { send: ReturnType<typeof useSsdSend>; label?: string }) {
  const running = send.state.phase === "running";
  return <button type="button" className="btn-ghost" disabled={running} onClick={send.start}>
    <Icon name="upload" size={13} />{running ? `${send.state.percent}%` : send.state.phase === "done" ? "Send again" : label}</button>;
}

/** Button with its result stacked underneath (where a row has no spare grid cell). */
export function SsdSend({ kind, id, label }: { kind: SsdKind; id: string; label?: string }) {
  const send = useSsdSend(kind, id);
  return <div className="ssd-send"><SsdButton send={send} label={label} /><SsdResult state={send.state} /></div>;
}

/** A hub-row whose actions include the SSD button; the progress / done line spans the full row underneath. */
export function SsdRow({ kind, id, main, actions }: { kind: SsdKind; id: string; main: ReactNode; actions?: ReactNode }) {
  const send = useSsdSend(kind, id);
  return <li className="hub-row">
    <div className="hub-row-main">{main}</div>
    <div className="hub-actions">{actions}<SsdButton send={send} /></div>
    {send.state.phase !== "idle" && <div className="hub-row-full"><SsdResult state={send.state} /></div>}
  </li>;
}
