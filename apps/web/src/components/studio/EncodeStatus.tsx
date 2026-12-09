import { Link } from "react-router-dom";
import { fmtBytes } from "../../lib/format";
import { SsdSend } from "./SsdSend";
import { downloadUrl, isActive, isDone, isFailed, outputPath, type EncodeJob } from "../../lib/studio";

const ENC_LABEL: Record<string, string> = { h264: "H.264", hevc: "HEVC", prores: "ProRes" };
export const encLabel = (e?: string | null) => (e && ENC_LABEL[e]) || e || "";

export function stateWord(j: EncodeJob): string {
  if (isDone(j)) return "Done";
  if (isFailed(j)) return "Failed";
  if (j.state === "finalizing") return "Fetching result";
  if (j.state === "queued") return j.queue ? `Queued · ${j.queue} ahead` : "Queued";
  return `Encoding ${Math.round(j.progress)}%`;
}

/** One line of state with a bar while it moves; used on project cards and in the editor's dialog. */
export function EncodeLine({ job, withLinks }: { job: EncodeJob; withLinks?: boolean }) {
  const path = outputPath(job);
  return <div className="hub-line" data-state={isDone(job) ? "done" : isFailed(job) ? "failed" : "active"}>
    <div className="hub-line-head">
      <i aria-hidden className="hub-dot" />
      <b>{stateWord(job)}</b>
      <span className="hub-muted">{encLabel(job.encoder)}</span>
    </div>
    {isActive(job) && <div className="hub-bar" role="progressbar" aria-valuenow={Math.round(job.progress)} aria-valuemin={0} aria-valuemax={100}>
      <span style={{ width: `${Math.max(job.state === "queued" ? 4 : 2, job.progress)}%` }} /></div>}
    {isFailed(job) && job.error && <p className="hub-err">{job.error}</p>}
    {isDone(job) && withLinks && <p className="hub-out">
      {path && <code className="select-text">{path}</code>}
      {job.outputSize ? <span className="hub-muted"> · {fmtBytes(job.outputSize)}</span> : null}
      {" "}<a className="hub-link" href={downloadUrl(job)} download>Download</a>
    </p>}
    {isDone(job) && withLinks && job.output && <SsdSend kind="encode" id={job.dir} />}
  </div>;
}

export function ProjectLink({ job }: { job: EncodeJob }) {
  if (!job.projectId) return null;
  return <Link className="hub-link" to={`/p/${encodeURIComponent(job.projectId)}`}>{job.project || "Open project"}</Link>;
}
