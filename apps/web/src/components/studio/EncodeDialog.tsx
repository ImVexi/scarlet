import { useEffect, useState } from "react";
import { errorMessage } from "../../lib/client";
import { Modal, InlineError, Spinner } from "../ui/primitives";
import { ENCODERS, isActive, studioGet, studioPost, useLatestEncode, useStudio, watchEncodes, type Encoder } from "../../lib/studio";
import { EncodeLine } from "./EncodeStatus";
import { Link } from "react-router-dom";

interface Pending { job: string; stage?: string; percent?: number; state?: string; error?: string; jobId?: string }

/** Render the open project's timeline in the engine, then encode it on Will's box. Shows the job live to the end. */
export function EncodeDialog({ projectId, projectName, onClose }: { projectId: string; projectName: string; onClose: () => void }) {
  const [encoder, setEncoder] = useState<Encoder>("h264");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const available = useStudio(s => s.available);
  const loaded = useStudio(s => s.loaded);
  const latest = useLatestEncode(projectId);
  const jobs = useStudio(s => s.jobs);
  useEffect(() => watchEncodes(), []);

  // Until the box has the job there is only the studio's own step (rendering, copying); then the job itself takes over.
  useEffect(() => {
    if (!pending || pending.jobId || pending.error) return;
    let live = true;
    const tick = async () => {
      try {
        const s = await studioGet<Pending>(`/job?job=${pending.job}`);
        if (!live) return;
        if (s.state === "error") setPending({ ...pending, error: s.error || "The render failed" });
        else if (s.jobId) { setPending({ ...pending, jobId: s.jobId }); void useStudio.getState().load(); }
        else setPending({ ...pending, stage: s.stage, percent: s.percent });
      } catch { /* keep trying */ }
    };
    const t = setInterval(tick, 1500);
    return () => { live = false; clearInterval(t); };
  }, [pending?.job, pending?.jobId, pending?.error]); // eslint-disable-line react-hooks/exhaustive-deps

  async function start() {
    setBusy(true); setError("");
    try {
      const r = await studioPost<{ job: string }>("/scarlet/encode", { projectId, project: projectName, encoder, fresh: true });
      setPending({ job: r.job, stage: "starting", percent: 1 });
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }

  const working = !!pending && !pending.jobId && !pending.error;
  const shown = pending?.jobId ? jobs.find(j => j.jobId === pending.jobId) : undefined;
  const job = shown ?? (pending ? undefined : latest);

  return <Modal open onClose={onClose} title="Encode on Will’s box" width={460}
    footer={<>
      <Link to="/encode" className="btn-quiet" onClick={onClose}>All encodes</Link>
      <button type="button" className="btn-ghost" onClick={onClose}>Close</button>
      <button type="button" className="btn-primary" disabled={busy || working || !available || (!!job && isActive(job))} onClick={() => void start()}>
        {busy || working ? <><Spinner /> Working…</> : "Render and encode"}
      </button>
    </>}>
    <p className="hub-lede">Renders the current timeline of <b>{projectName}</b> here, then the 16-core box encodes it. The file lands in Exports.</p>
    <div className="hub-choices" role="radiogroup" aria-label="Encoder">
      {ENCODERS.map(e => <button key={e.value} type="button" role="radio" aria-checked={encoder === e.value}
        className="hub-choice" onClick={() => setEncoder(e.value)} disabled={busy || working}>
        <b>{e.label}</b><span>{e.hint}</span>
      </button>)}
    </div>
    {loaded && !available && <InlineError>The encode worker isn’t installed on this host.</InlineError>}
    <InlineError>{error || pending?.error || ""}</InlineError>
    {working && <div className="hub-line" data-state="active">
      <div className="hub-line-head"><i aria-hidden className="hub-dot" /><b>{pending?.stage || "Starting"}</b></div>
      <div className="hub-bar"><span style={{ width: `${Math.max(2, pending?.percent ?? 2)}%` }} /></div>
    </div>}
    {job && <>
      <div className="hub-sub">{pending ? "This encode" : "Latest encode of this project"} <span className="hub-muted">· {job.jobId}</span></div>
      <EncodeLine job={job} withLinks />
    </>}
  </Modal>;
}
