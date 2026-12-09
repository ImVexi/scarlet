import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { errorMessage } from "../lib/client";
import { fmtBytes, relTime } from "../lib/format";
import { SsdRow } from "../components/studio/SsdSend";
import { ENCODERS, studioDelete, studioGet, type SsdList, studioPost, useStudio, watchEncodes, isActive, type Encoder } from "../lib/studio";
import { StudioNav } from "../components/studio/StudioNav";
import { EncodeLine, ProjectLink, encLabel } from "../components/studio/EncodeStatus";
import { WindowActions } from "../components/shell/WorkspaceNavigation";
import { EmptyState, Icon, InlineError, Loading } from "../components/ui/primitives";

function Heading({ title }: { title: string }) {
  return <header className="library-heading">
    <h1>{title}</h1>
    <StudioNav />
    <div className="flex-1" />
    <WindowActions />
  </header>;
}

const ago = (t?: number | string | null) => t ? relTime(typeof t === "number" ? new Date(t * 1000).toISOString() : t) : "";

/* ------------------------------------------------------------------------------------------------ Encode */

function UploadCard() {
  const [file, setFile] = useState<File | null>(null);
  const [encoder, setEncoder] = useState<Encoder>("h264");
  const [pct, setPct] = useState<number | null>(null);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const input = useRef<HTMLInputElement>(null);

  function send() {
    if (!file) return;
    setErr(""); setMsg(""); setPct(0);
    const qs = new URLSearchParams({ name: file.name, encoder, note: file.name, preset: "medium" });
    if (encoder === "prores") qs.delete("preset");
    const x = new XMLHttpRequest();
    x.open("POST", "/studio/api/encode/upload?" + qs.toString());
    x.upload.onprogress = e => { if (e.lengthComputable) setPct(Math.round(e.loaded / e.total * 100)); };
    x.onload = () => {
      setPct(null);
      let r: { jobId?: string; error?: string } = {};
      try { r = JSON.parse(x.responseText); } catch { /* not JSON */ }
      if (x.status === 200 && r.jobId) { setMsg(`Queued as ${r.jobId}`); setFile(null); if (input.current) input.current.value = ""; void useStudio.getState().load(); }
      else setErr(r.error || `Upload failed (${x.status})`);
    };
    x.onerror = () => { setPct(null); setErr("Upload failed: network error"); };
    x.send(file);
  }

  return <section className="hub-card" aria-labelledby="hub-send">
    <h2 id="hub-send">Send a file to the box</h2>
    <div className="hub-form">
      <input ref={input} type="file" className="field hub-file" aria-label="Media file" onChange={e => setFile(e.target.files?.[0] ?? null)} />
      <div className="view-switch" role="group" aria-label="Encoder">
        {ENCODERS.map(e => <button key={e.value} type="button" aria-pressed={encoder === e.value} onClick={() => setEncoder(e.value)}
          style={{ width: "auto", paddingInline: 10, fontSize: 12 }}>{e.label}</button>)}
      </div>
      <button type="button" className="btn-primary" disabled={!file || pct !== null} onClick={send}>
        <Icon name="upload" size={14} />{pct !== null ? `Uploading ${pct}%` : "Send"}
      </button>
    </div>
    {msg && <p className="hub-muted hub-note">{msg}</p>}
    <InlineError>{err}</InlineError>
  </section>;
}

export function EncodeView() {
  const { jobs, available, loaded, error } = useStudio();
  useEffect(() => watchEncodes(), []);
  const active = jobs.filter(isActive).length;
  return <>
    <Heading title="Encode" />
    <p className="hub-lede">Jobs on Will’s 16-core box. {loaded ? `${jobs.length} total${active ? ` · ${active} running` : ""}.` : ""}</p>
    <InlineError>{error}</InlineError>
    {loaded && !available && <InlineError>The encode worker isn’t installed on this host, so new jobs can’t be sent.</InlineError>}
    {available && <UploadCard />}
    <section className="hub-card" aria-labelledby="hub-jobs">
      <h2 id="hub-jobs">Jobs</h2>
      {!loaded ? <Loading /> : !jobs.length ? <EmptyState title="No encode jobs yet" icon="server"
        body="Send a file above, or use “Encode on Will’s box” inside a project." /> :
        <ul className="hub-list">{jobs.map(j => {
          const settings = [encLabel(j.encoder), j.crf != null && !/prores/i.test(j.encoder ?? "") ? `crf ${j.crf}` : "", j.width && j.height ? `${j.width}×${j.height}` : ""].filter(Boolean).join(" · ");
          return <li key={j.jobId} className="hub-row">
            <div className="hub-row-main">
              <div className="hub-row-title"><b title={j.jobId}>{j.jobId}</b>{j.projectId ? <ProjectLink job={j} /> : <span className="hub-muted">{j.source || "manual"}</span>}</div>
              <div className="hub-muted hub-row-sub">{[settings, j.input, ago(j.updated || j.created)].filter(Boolean).join(" · ")}</div>
              {j.note && !j.projectId && <div className="hub-muted hub-row-sub">{j.note}</div>}
            </div>
            <EncodeLine job={j} withLinks />
          </li>;
        })}</ul>}
    </section>
  </>;
}

/* ------------------------------------------------------------------------------------------------ Files */

interface Drive { dev: string; label?: string; model?: string; fstype?: string; size?: number; free?: number; mounted?: boolean }
interface Export { name: string; size: number; files: number; mtime: number; category: string }
interface RenderStatus { service?: string; remote?: boolean; free?: number; share?: string; share_alt?: string; last_export?: number }
interface Info { smb?: string; render?: string; companion?: string[] }

function Dot({ on }: { on: boolean }) { return <i aria-hidden className="hub-dot" data-on={on ? "1" : "0"} />; }

export function FilesView() {
  const [drives, setDrives] = useState<Drive[]>([]);
  const [exps, setExps] = useState<Export[]>([]);
  const [rs, setRs] = useState<RenderStatus>({});
  const [info, setInfo] = useState<Info>({});
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<Record<string, string>>({});
  const [q, setQ] = useState("");
  const [ssd, setSsd] = useState<SsdList>({ entries: [], share: "" });

  const load = useCallback(async () => {
    try {
      const [d, e, r, i, sd] = await Promise.all([studioGet<Drive[]>("/drives"), studioGet<Export[]>("/exports"), studioGet<RenderStatus>("/render"), studioGet<Info>("/info"), studioGet<SsdList>("/ssd")]);
      setSsd(sd); setDrives(Array.isArray(d) ? d : []); setExps(Array.isArray(e) ? e : []); setRs(r); setInfo(i); setError("");
    } catch (e) { setError(errorMessage(e)); }
    setLoaded(true);
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => { if (!document.hidden) void load(); }, 15000);
    const on = () => void load();
    window.addEventListener("ssd-changed", on);
    return () => { clearInterval(t); window.removeEventListener("ssd-changed", on); };
  }, [load]);
  async function removeSsd(name: string) {
    if (!window.confirm(`Remove “${name}” from the SSD folder? The originals stay where they are.`)) return;
    try { await studioDelete(`/ssd?name=${encodeURIComponent(name)}`); } catch (e) { setError(errorMessage(e)); }
    void load();
  }

  async function track(key: string, path: string, body: unknown, statusPath: string) {
    try {
      const r = await studioPost<{ job?: string }>(path, body);
      if (!r.job) { setBusy(b => ({ ...b, [key]: "" })); return; }
      for (;;) {
        await new Promise(res => setTimeout(res, 800));
        const s = await studioGet<{ state?: string; percent?: number; error?: string }>(`${statusPath}?job=${r.job}`);
        if (s.error || s.state === "error") throw new Error(s.error || "Failed");
        if (s.state === "done") break;
        setBusy(b => ({ ...b, [key]: `${s.percent ?? 0}%` }));
      }
      setBusy(b => ({ ...b, [key]: "" })); void load();
    } catch (e) { setBusy(b => ({ ...b, [key]: "" })); setError(errorMessage(e)); }
  }
  const copyTo = (e: Export, dev: string) => { setBusy(b => ({ ...b, [e.name]: "0%" })); void track(e.name, "/copy", { name: e.name, dev }, "/status"); };
  async function send(e: Export) {
    setBusy(b => ({ ...b, [e.name]: "0%" }));
    try {
      let r = await studioPost<{ job?: string; error?: string }>("/send", { name: e.name }).catch(async (er: Error) => {
        if (er.message !== "exists") throw er;
        if (!window.confirm(`${e.name} already exists in render Projects. Overwrite?`)) return {} as { job?: string };
        return studioPost<{ job?: string }>("/send?overwrite=1", { name: e.name });
      });
      if (!r.job) { setBusy(b => ({ ...b, [e.name]: "" })); return; }
      for (;;) {
        await new Promise(res => setTimeout(res, 800));
        const s = await studioGet<{ state?: string; percent?: number; error?: string }>(`/sendstatus?job=${r.job}`);
        if (s.error || s.state === "error") throw new Error(s.error || "Failed");
        if (s.state === "done") break;
        setBusy(b => ({ ...b, [e.name]: `${s.percent ?? 0}%` }));
      }
      r = {}; setBusy(b => ({ ...b, [e.name]: "" })); void load();
    } catch (er) { setBusy(b => ({ ...b, [e.name]: "" })); setError(errorMessage(er)); }
  }
  async function eject(dev: string) {
    if (!window.confirm(`Eject ${dev}?`)) return;
    try { await studioPost("/eject", { dev }); } catch (e) { setError(errorMessage(e)); }
    void load();
  }

  const drive = drives[0];
  const projects = exps.filter(e => e.category !== "other");
  const others = exps.filter(e => e.category === "other" && e.name.toLowerCase().includes(q.toLowerCase()));
  const paths = [info.render, info.smb].filter(Boolean) as string[];

  return <>
    <Heading title="Files" />
    <InlineError>{error}</InlineError>
    <section className="hub-status" aria-label="Status">
      <span><Dot on={!!drive} />USB: <b>{drive ? drive.label || drive.dev : "none"}</b>{drive?.size ? <span className="hub-muted"> {fmtBytes(drive.size)}</span> : null}</span>
      <span><Dot on={rs.service === "active"} />Render sync: <b>{rs.service ?? "…"}</b></span>
      <span><Dot on={!!rs.remote} />Render box: <b>{rs.remote ? "reachable" : "unreachable"}</b></span>
      {rs.free != null && <span><Dot on />Free here: <b>{fmtBytes(rs.free)}</b></span>}
    </section>
    <section className="hub-card" aria-labelledby="hub-ssd">
      <h2 id="hub-ssd">SSD folder</h2>
      <p className="hub-muted hub-note">Open <code className="select-text">{ssd.share || "\\\\10.0.0.228\\render\\SSD"}</code> on your PC or iPad and drag a folder onto your SSD.</p>
      {!ssd.entries.length ? <EmptyState title="Nothing in the SSD folder" icon="folder" body="Use “Send to SSD folder” on any item below." /> :
        <ul className="hub-list">{ssd.entries.map(e => <li key={e.name} className="hub-row">
          <div className="hub-row-main">
            <div className="hub-row-title"><b title={e.name}>{e.name}</b></div>
            <div className="hub-muted hub-row-sub">{fmtBytes(e.size)} · {e.files} file{e.files === 1 ? "" : "s"} · {ago(e.mtime)}</div>
            <div className="hub-path"><code className="select-text">{e.share}</code>
              <button type="button" className="btn-quiet" onClick={() => void navigator.clipboard?.writeText(e.share)}>Copy path</button></div>
          </div>
          <div className="hub-actions"><button type="button" className="btn-danger" onClick={() => void removeSsd(e.name)}>Remove</button></div>
        </li>)}</ul>}
    </section>
    <div className="hub-cols">
      <section className="hub-card" aria-labelledby="hub-projects">
        <h2 id="hub-projects">Projects &amp; renders</h2>
        {!loaded ? <Loading /> : !projects.length ? <EmptyState title="Nothing here yet" icon="folder" /> :
          <ul className="hub-list">{projects.map(e => {
            const rendered = e.category === "rendered", sent = e.category === "render-projects", b = busy[e.name];
            return <SsdRow key={e.category + e.name} kind={rendered ? "render" : sent ? "sent" : "pack"} id={e.name}
              main={<>
                <div className="hub-row-title"><b title={e.name}>{e.name}</b>{rendered && <span className="hub-tag">Rendered</span>}{sent && <span className="hub-tag">On box</span>}</div>
                <div className="hub-muted hub-row-sub">{fmtBytes(e.size)} · {e.files} file{e.files === 1 ? "" : "s"} · {ago(e.mtime)}</div>
              </>}
              actions={<>
                <button type="button" className="btn-ghost" disabled={!drive || !!b} title={drive ? `Copy to ${drive.label || drive.dev}` : "Attach a USB drive to enable"}
                  onClick={() => drive && copyTo(e, drive.dev)}>{b ? b : "Copy to drive"}</button>
                {!rendered && !sent && <button type="button" className="btn-ghost" disabled={!!b} onClick={() => void send(e)}>Send to render box</button>}
              </>} />;
          })}</ul>}
        <details className="hub-details"><summary>Other files <span className="hub-muted">({exps.filter(e => e.category === "other").length})</span></summary>
          <input type="search" className="field" placeholder="Search other files…" value={q} onChange={e => setQ(e.target.value)} aria-label="Search other files" />
          <ul className="hub-list">{others.map(e => <SsdRow key={e.name} kind="pack" id={e.name}
            main={<><b title={e.name}>{e.name}</b><div className="hub-muted hub-row-sub">{fmtBytes(e.size)} · {e.files} file{e.files === 1 ? "" : "s"} · {ago(e.mtime)}</div></>}
            actions={<button type="button" className="btn-ghost" disabled={!!busy[e.name]} onClick={() => void send(e)}>{busy[e.name] || "Send to render box"}</button>} />)}</ul>
        </details>
      </section>
      <div className="hub-side">
        <section className="hub-card" aria-labelledby="hub-usb">
          <h2 id="hub-usb">USB drive</h2>
          {!drives.length ? <p className="hub-muted">No USB drive attached. Plug one into the Proxmox host.</p> : drives.map(d => <div key={d.dev} className="hub-row hub-row-tight">
            <div className="hub-row-main"><b>{d.label || d.dev}</b> <span className="hub-muted">{d.dev}</span>
              <div className="hub-muted hub-row-sub">{[d.model, d.fstype, d.size ? fmtBytes(d.size) : "", d.free != null ? `free ${fmtBytes(d.free)}` : "", d.mounted ? "mounted" : "not mounted"].filter(Boolean).join(" · ")}</div></div>
            <button type="button" className="btn-danger" onClick={() => void eject(d.dev)}>Eject</button>
          </div>)}
        </section>
        <section className="hub-card" aria-labelledby="hub-pc">
          <h2 id="hub-pc">On your PC</h2>
          {(info.companion ?? []).filter(f => !/readme/i.test(f)).map(f => <a key={f} className="btn-ghost hub-wide" href={`/studio/companion/${encodeURIComponent(f)}`}>Download {f}</a>)}
          <p className="hub-muted hub-note">The companion pulls new exports automatically, or open a share path in Explorer (user <b>vex</b>).</p>
          {paths.map(p => <div key={p} className="hub-path"><code className="select-text">{p}</code>
            <button type="button" className="btn-quiet" onClick={() => void navigator.clipboard?.writeText(p)}>Copy</button></div>)}
        </section>
      </div>
    </div>
  </>;
}

export function StudioPage() {
  const files = useLocation().pathname.startsWith("/files");
  return <div className="flex-1 min-h-0 overflow-y-auto">
    <main className="library-page hub-page">
      {files ? <FilesView /> : <EncodeView />}
      <p className="hub-foot hub-muted">Looking for something else? <Link className="hub-link" to="/">Back to projects</Link></p>
    </main>
  </div>;
}

