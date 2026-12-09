#!/usr/bin/env python3
import base64, hmac, json, os, re, shutil, subprocess, threading, time, urllib.error, urllib.request
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs, quote

PORT = int(os.environ.get("PORT", "8455"))
ROOTS = ["/srv/spdata/exports", "/srv/spdata/resolve-test"]
COMP = "/srv/spdata/exports/_companion"
PW = open("/root/.config/studio-export/auth").read().strip()
USER = "vex"
SSH = ["ssh", "-i", "/root/.ssh/studio_usb", "-o", "IdentitiesOnly=yes", "-o", "BatchMode=yes",
       "-o", "StrictHostKeyChecking=accept-new", "-o", "ConnectTimeout=5", "root@10.0.0.247"]
SMB = r"\\10.0.0.117\studio"

# --- Scarlet (self-hosted editor) -------------------------------------------------
SCARLET_API = "http://127.0.0.1:8732/api"
SCARLET_UI = "http://10.0.0.117:8733"
SCARLET_TOKEN = open("/srv/spdata/scarlet/data/access-token").read().strip()

# --- encode worker on Will's box ---------------------------------------------------
ENCODE_BIN = "/usr/local/bin/encode-job"
UPLOAD_MAX = 20 * 2 ** 30
UPLOAD_TMP = "/var/tmp/studio-upload"


def pve(*args):
    r = subprocess.run(SSH + [" ".join(args)], capture_output=True, text=True, timeout=60)
    try:
        return json.loads(r.stdout)
    except Exception:
        return {"error": (r.stderr or r.stdout or "ssh failed").strip()}


def du(p):
    n = t = 0
    if os.path.isfile(p):
        return os.path.getsize(p), 1
    for dp, _, fs in os.walk(p):
        for f in fs:
            try:
                t += os.lstat(os.path.join(dp, f)).st_size; n += 1
            except OSError:
                pass
    return t, n


RENDER = "/srv/render"
RROOTS = [(RENDER + "/Projects", "render-projects"), (RENDER + "/Exports", "rendered")]
JOBS = {}
_cache = {}


def entry(r, n, kind):
    p = os.path.join(r, n)
    s, c = du(p)
    return {"name": n, "size": s, "files": c, "mtime": latest(p), "kind": "folder" if os.path.isdir(p) else "file",
            "root": r, "category": kind}


def latest(p):
    m = os.path.getmtime(p)
    if os.path.isdir(p):
        for dp, _, fs in os.walk(p):
            for f in fs:
                try:
                    m = max(m, os.lstat(os.path.join(dp, f)).st_mtime)
                except OSError:
                    pass
    return m


def is_project(r, n):
    return r == "/srv/spdata/resolve-test" and n == "pack-v1"


def exports():
    out, seen = [], set()
    for r in ROOTS:
        if not os.path.isdir(r):
            continue
        for n in sorted(os.listdir(r)):
            if n.startswith(("_", ".")) or n in seen:
                continue
            p = os.path.join(r, n)
            if os.path.islink(p):
                continue
            seen.add(n)
            out.append(entry(r, n, "project" if is_project(r, n) else "other"))
    for r, kind in RROOTS:
        if os.path.isdir(r):
            for n in sorted(os.listdir(r)):
                p = os.path.join(r, n)
                if n.startswith(".") or os.path.islink(p) or not os.path.isdir(p):
                    continue
                e = entry(r, n, kind)
                e["name"] = n
                out.append(e)
    out.sort(key=lambda e: -e["mtime"])
    return out


def cached(key, ttl, fn):
    t, v = _cache.get(key, (0, None))
    if time.time() - t > ttl:
        v = fn(); _cache[key] = (time.time(), v)
    return v


def remote_ok():
    try:
        return subprocess.run(["timeout", "5", "ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=4", "-i",
                               "/root/.ssh/friend/id_ed25519", "vex@10.0.0.228", "true"],
                              capture_output=True, timeout=8).returncode == 0
    except Exception:
        return False


def render_status():
    r = subprocess.run(["systemctl", "show", "-p", "ActiveState", "render-sync.service"], capture_output=True, text=True)
    act = r.stdout.strip().partition("=")[2] or "unknown"
    last = 0
    ex = RENDER + "/Exports"
    try:
        last = max([os.path.getmtime(ex)] + [os.path.getmtime(os.path.join(ex, f)) for f in os.listdir(ex)])
    except OSError:
        pass
    st = os.statvfs(RENDER)
    return {"service": act, "remote": cached("remote", 60, remote_ok), "last_export": last or None,
            "free": st.f_bavail * st.f_frsize, "share": "\\\\10.0.0.228\\render", "share_alt": "\\\\10.0.0.117\\render"}


def send_job(jid, src, dst, total):
    j = JOBS[jid]
    try:
        cmd = ["cp", "-r", "--reflink=auto", src, dst]
        if j.get("overwrite"):
            os.makedirs(dst, exist_ok=True)
            cmd = ["cp", "-r", "--reflink=auto", src + "/.", dst + "/"]
        pr = subprocess.Popen(cmd, stderr=subprocess.PIPE, text=True)
        while pr.poll() is None:
            j["percent"] = min(99, int(du(dst)[0] * 100 / total)) if total else 50
            time.sleep(0.5)
        if pr.returncode:
            j.update(state="error", error=pr.stderr.read().strip()[:300])
        else:
            j.update(state="done", percent=100)
    except Exception as e:
        j.update(state="error", error=str(e))


def start_send(name, overwrite):
    src = None
    for r in ROOTS:
        p = os.path.join(r, name)
        if os.path.isdir(p) and not os.path.islink(p) and name != "_companion":
            src = p; break
    if not src or not re.fullmatch(r"[^/\\\.][^/\\]*", name):
        return {"error": "unknown project"}
    dst = os.path.join(RENDER, "Projects", name)
    if os.path.exists(dst) and not overwrite:
        return {"error": "exists", "detail": "Already in render Projects. Retry with overwrite."}
    jid = os.urandom(6).hex()
    total = du(src)[0]
    JOBS[jid] = {"state": "running", "percent": 0, "name": name, "overwrite": overwrite}
    threading.Thread(target=send_job, args=(jid, src, dst, total), daemon=True).start()
    return {"job": jid}


# --- Scarlet helpers ---------------------------------------------------------------

class EngineDown(Exception):
    pass


def engine(path, method="GET", body=None, timeout=20, stream_to=None):
    """Call the Scarlet engine. Never logs or returns the bearer token."""
    data = json.dumps(body).encode() if body is not None else None
    hdrs = {"Authorization": "Bearer " + SCARLET_TOKEN}
    if data:
        hdrs["Content-Type"] = "application/json"
    req = urllib.request.Request(SCARLET_API + path, data=data, method=method, headers=hdrs)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            if stream_to:
                with open(stream_to, "wb") as f:
                    shutil.copyfileobj(r, f, 1 << 20)
                return r.status, {"bytes": os.path.getsize(stream_to)}
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        payload = {}
        try:
            payload = json.loads(e.read() or b"{}")
        except Exception:
            pass
        return e.code, payload
    except Exception as e:
        raise EngineDown(type(e).__name__)


def engine_ok():
    def probe():
        try:
            with urllib.request.urlopen("http://127.0.0.1:8732/health", timeout=2) as r:
                return r.status == 200
        except Exception:
            return False
    return cached("engine", 30, probe)


def iso_epoch(s):
    if not s:
        return None
    try:
        return datetime.fromisoformat(str(s).replace("Z", "+00:00")).timestamp()
    except Exception:
        return None


def scarlet_projects():
    code, obj = engine("/projects", timeout=10)
    if code != 200:
        return {"error": "engine returned %s" % code, "projects": []}
    out = []
    for p in obj.get("projects", []) or []:
        st = p.get("settings") or {}
        out.append({
            "id": p.get("id"), "name": p.get("name") or p.get("id"),
            "duration": p.get("duration"), "size": p.get("sizeBytes"),
            "media": p.get("mediaCount"), "cache": p.get("cacheBytes"),
            "updated": iso_epoch(p.get("updatedAt")), "created": iso_epoch(p.get("createdAt")),
            "archived": bool(p.get("archived")),
            "width": st.get("width"), "height": st.get("height"), "fps": st.get("fps"),
            "open": "%s/p/%s" % (SCARLET_UI, p.get("id")),
        })
    out.sort(key=lambda p: -(p["updated"] or 0))
    return {"projects": out, "engine": True}


def latest_render(pid):
    code, obj = engine("/projects/%s/renders" % quote(pid), timeout=15)
    if code != 200:
        return None, "engine returned %s" % code
    done = [r for r in (obj.get("renders") or []) if r.get("state") == "done"]
    if not done:
        return None, "no finished render yet"
    done.sort(key=lambda r: iso_epoch(r.get("finishedAt") or r.get("createdAt")) or 0)
    return done[-1], None


def safe_file(name, fallback):
    name = os.path.basename(name or "").replace("/", "_").strip()
    name = re.sub(r"[\x00-\x1f]", "", name)
    if not name or name.startswith("."):
        name = fallback
    return name[:180]


def scarlet_render_job(jid, pid, project_name):
    """Render a delivery mp4 in Scarlet, then hand the file to the export bridge."""
    j = JOBS[jid]
    try:
        j.update(stage="starting render", percent=2)
        code, obj = engine("/projects/%s/renders" % quote(pid), "POST",
                           {"kind": "full", "quality": "delivery"}, timeout=60)
        rid = ((obj.get("render") or {}).get("id")) if isinstance(obj, dict) else None
        if code not in (200, 201, 202) or not rid:
            j.update(state="error", error="render request failed (%s)" % code)
            return
        j.update(renderId=rid, stage="rendering", percent=5)
        deadline = time.time() + 3600
        state, progress, err = "queued", 0, None
        while time.time() < deadline:
            time.sleep(2)
            c, o = engine("/renders/%s" % rid, timeout=15)
            r = (o.get("render") or {}) if isinstance(o, dict) else {}
            state = r.get("state") or state
            p = r.get("progress")
            progress = float(p) if isinstance(p, (int, float)) else progress
            if state in ("done", "failed", "cancelled", "error"):
                err = r.get("error")
                break
            j.update(state="running", stage="rendering %d%%" % int(progress * 100),
                     percent=max(5, min(95, 5 + int(progress * 88))))
        if state != "done":
            j.update(state="error", error=(err or ("render " + state))[:300])
            return
        j.update(stage="saving to Exports", percent=96)
        fname = "%s - delivery.mp4" % project_name
        code, obj = engine("/hermes/exports/video", "POST",
                           {"url": "%s/renders/%s/file" % (SCARLET_API, rid), "name": fname}, timeout=900)
        if code != 200:
            j.update(state="error", error="export failed (%s)" % code)
            return
        j.update(state="done", percent=100, stage="saved", output=obj.get("path"), bytes=obj.get("bytes"),
                 renderId=rid)
    except EngineDown as e:
        j.update(state="error", error="engine unreachable (%s)" % e)
    except Exception as e:
        j.update(state="error", error=str(e)[:300])


def submit_encode(path, encoder, crf, preset, w, h, source, note):
    cmd = [ENCODE_BIN, "submit", path, "--encoder", encoder]
    if encoder != "prores" and crf:
        cmd += ["--crf", str(crf)]
    if preset:
        cmd += ["--preset", preset]
    if w and h:
        cmd += ["--width", str(w), "--height", str(h)]
    if source:
        cmd += ["--source", source]
    if note:
        cmd += ["--note", note]
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
    if r.returncode != 0:
        raise RuntimeError((r.stderr or r.stdout or "encode-job failed").strip()[:300])
    txt = (r.stdout or "").strip()
    try:
        out = json.loads(txt)
    except Exception:
        i = txt.find("{")
        out = json.loads(txt[i:]) if i >= 0 else {}
    jid = out.get("jobId") or out.get("id")
    if not jid:
        raise RuntimeError("encode-job returned no jobId")
    return jid


def scarlet_encode_job(jid, pid, project_name, encoder="h264", fresh=False):
    """Render the timeline (or reuse the newest render), pull it down, queue it on Will's box."""
    j = JOBS[jid]
    tmp = None
    try:
        if fresh:
            j.update(state="running", stage="rendering timeline", percent=2)
            code, obj = engine("/projects/%s/renders" % quote(pid), "POST",
                               {"kind": "full", "quality": "delivery"}, timeout=60)
            rid = ((obj.get("render") or {}).get("id")) if isinstance(obj, dict) else None
            if code not in (200, 201, 202) or not rid:
                j.update(state="error", error="render request failed (%s)" % code)
                return
            deadline = time.time() + 3600
            state, progress, err = "queued", 0.0, None
            while time.time() < deadline:
                time.sleep(2)
                c, o = engine("/renders/%s" % rid, timeout=15)
                r = (o.get("render") or {}) if isinstance(o, dict) else {}
                state = r.get("state") or state
                pr = r.get("progress")
                progress = float(pr) if isinstance(pr, (int, float)) else progress
                if state in ("done", "failed", "cancelled", "error"):
                    err = r.get("error")
                    break
                j.update(stage="rendering %d%%" % int(progress * 100),
                         percent=max(3, min(60, 3 + int(progress * 57))))
            if state != "done":
                j.update(state="error", error=(err or ("render " + state))[:300])
                return
            r = {"id": rid}
        else:
            j.update(state="running", stage="finding render", percent=3)
            r, err = latest_render(pid)
            if not r:
                j.update(state="error", error=err or "no render")
                return
        os.makedirs(UPLOAD_TMP, exist_ok=True)
        tmp = os.path.join(UPLOAD_TMP, "scarlet-%s.mp4" % jid)
        j.update(stage="copying render", percent=65)
        engine("/renders/%s/file" % r["id"], timeout=1800, stream_to=tmp)
        j.update(stage="queueing on render box", percent=85)
        named = os.path.join(UPLOAD_TMP, safe_file("%s delivery.mp4" % project_name, "scarlet delivery.mp4"))
        try:
            os.replace(tmp, named)
            tmp = named
        except OSError:
            pass
        crf = {"h264": 20, "hevc": 22}.get(encoder)
        ej = submit_encode(tmp, encoder, crf, "medium" if encoder != "prores" else None, None, None, "scarlet",
                           ("%s delivery \u00b7 %s" % (project_name, pid))[:200])
        jobmap_put(ej, pid, project_name, encoder)
        j.update(state="done", percent=100, stage="queued", jobId=ej, renderId=r["id"], encoder=encoder)
    except EngineDown as e:
        j.update(state="error", error="engine unreachable (%s)" % e)
    except Exception as e:
        j.update(state="error", error=str(e)[:300])
    finally:
        if tmp:
            try:
                os.remove(tmp)
            except OSError:
                pass


# --- encode jobs on Will's box ------------------------------------------------------

JOBMAP = "/var/lib/studio-export/jobmap.json"
_jm_lock = threading.Lock()


def jobmap_get():
    try:
        with open(JOBMAP) as f:
            v = json.load(f)
        return v if isinstance(v, dict) else {}
    except Exception:
        return {}


def jobmap_put(job_id, project_id, project_name, encoder):
    with _jm_lock:
        m = jobmap_get()
        m[job_id] = {"projectId": project_id, "project": project_name, "encoder": encoder}
        os.makedirs(os.path.dirname(JOBMAP), exist_ok=True)
        tmp = JOBMAP + ".tmp"
        with open(tmp, "w") as f:
            json.dump(m, f)
        os.replace(tmp, JOBMAP)


def have_encode():
    return cached("encodebin", 15, lambda: os.access(ENCODE_BIN, os.X_OK))


def encode_jobs():
    out = []
    ex_base = os.path.join(RENDER, "Exports")
    pr_base = os.path.join(RENDER, "Projects")
    names = set()
    for base in (ex_base, pr_base):
        try:
            names.update(n for n in os.listdir(base) if not n.startswith("."))
        except OSError:
            pass
    for n in names:
        d = os.path.join(ex_base, n)
        pd = os.path.join(pr_base, n)
        if not os.path.isdir(d) and not os.path.isdir(pd):
            continue
        status, job = {}, {}
        here = os.path.join(d, "status.json")
        there = os.path.join(pd, "job.json")
        try:
            with open(here) as f:
                v = json.load(f)
            status = v if isinstance(v, dict) else {}
        except Exception:
            pass
        for cand in (there, os.path.join(d, "job.json")):
            try:
                with open(cand) as f:
                    v = json.load(f)
                if isinstance(v, dict) and v:
                    job = v
                    break
            except Exception:
                continue
        if not status and not job:
            continue
        outs = []
        if os.path.isdir(d):
            for f in os.listdir(d):
                if f in ("status.json", "job.json") or f.startswith("."):
                    continue
                p = os.path.join(d, f)
                if os.path.isfile(p):
                    outs.append((f, os.path.getsize(p)))
        outs.sort(key=lambda x: -x[1])
        st = str(status.get("state") or status.get("status") or "queued").lower()
        prog = status.get("progress")
        if prog is None:
            prog = status.get("percent")
        try:
            prog = float(prog or 0)
        except (TypeError, ValueError):
            prog = 0.0
        if prog <= 1.0 and st not in ("done", "complete", "completed", "error", "failed"):
            prog *= 100
        if st in ("done", "complete", "completed"):
            prog = 100.0
        enc = job.get("encoder") or status.get("encoder") or ""
        outsize = status.get("outputBytes")
        if not outsize and outs:
            outsize = sum(o[1] for o in outs) or None
        stamp = None
        for p in (os.path.join(d, "status.json"), there, os.path.join(d, "job.json"), pd):
            try:
                stamp = max(stamp or 0, os.path.getmtime(p))
            except OSError:
                pass
        log = str(status.get("log") or "").strip()
        if not status:
            log = ""
        out.append({
            "jobId": job.get("jobId") or status.get("jobId") or n, "dir": n,
            "state": st, "progress": round(max(0.0, min(100.0, prog)), 1),
            "queue": status.get("queuePosition"),
            "encoder": enc, "crf": job.get("crf"), "preset": job.get("preset"),
            "width": job.get("width"), "height": job.get("height"), "fps": job.get("fps"),
            "input": job.get("input"), "source": job.get("source") or job.get("createdBy"),
            "note": job.get("note"),
            "created": job.get("createdAt") or job.get("created") or
            (os.path.getmtime(there) if os.path.exists(there) else None),
            "updated": stamp or 0,
            "output": status.get("output") or (outs[0][0] if outs else None),
            "outputSize": outsize,
            "error": status.get("error") or status.get("message"),
            "log": (log[-120:] or None),
            "speed": status.get("speed") or status.get("fps"),
        })
    jm = jobmap_get()
    names = {}
    if any(e.get("source") == "scarlet" for e in out):
        try:
            if engine_ok():
                for sp in scarlet_projects().get("projects", []):
                    names[safe_file("%s delivery" % sp["name"], "") ] = (sp["id"], sp["name"])
        except Exception:
            pass
    for e in out:
        m = jm.get(e["jobId"]) or jm.get(e["dir"]) or {}
        pid = m.get("projectId")
        if not pid:
            mm = re.search(r"prj_[A-Za-z0-9_\-]+", str(e.get("note") or ""))
            pid = mm.group(0) if mm else None
        if not pid and e.get("source") == "scarlet":
            hit = names.get(safe_file(str(e.get("note") or ""), ""))
            if hit:
                pid, m = hit[0], {"project": hit[1]}
        if pid:
            e["projectId"] = pid
            e["project"] = m.get("project")
    out.sort(key=lambda j: -(j.get("updated") or 0))
    return {"jobs": out, "available": have_encode(), "bin": ENCODE_BIN}


PAGE = open(os.path.join(os.path.dirname(__file__), "index.html")).read()


class H(BaseHTTPRequestHandler):
    server_version = "studio"

    def log_message(self, *a):
        pass

    def auth(self):
        h = self.headers.get("Authorization", "")
        if h.startswith("Basic "):
            try:
                u, _, p = base64.b64decode(h[6:]).decode().partition(":")
                if hmac.compare_digest(u, USER) & hmac.compare_digest(p, PW):
                    return True
            except Exception:
                pass
        self.send_response(401)
        self.send_header("WWW-Authenticate", 'Basic realm="Studio Export"')
        self.send_header("Content-Length", "0")
        self.end_headers()
        return False

    def send(self, code, body, ctype="application/json"):
        if not isinstance(body, bytes):
            body = json.dumps(body).encode()
        try:
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True

    def do_GET(self):
        if not self.auth():
            return
        u = urlparse(self.path)
        try:
            if u.path == "/":
                self.send(200, PAGE.encode(), "text/html; charset=utf-8")
            elif u.path == "/api/info":
                self.send(200, {"smb": SMB, "render": "\\\\10.0.0.228\\render", "smb_resolve": r"\\10.0.0.117\resolve-test",
                                "companion": sorted(f for f in os.listdir(COMP))})
            elif u.path == "/api/render":
                self.send(200, render_status())
            elif u.path == "/api/sendstatus":
                self.send(200, JOBS.get(parse_qs(u.query).get("job", [""])[0], {"error": "bad job"}))
            elif u.path == "/api/exports":
                self.send(200, exports())
            elif u.path == "/api/drives":
                self.send(200, pve("list"))
            elif u.path == "/api/status":
                job = parse_qs(u.query).get("job", [""])[0]
                self.send(200, pve("status", job) if re.fullmatch(r"[a-f0-9]{12}", job) else {"error": "bad job"})
            elif u.path == "/api/scarlet":
                self.send(200, {"engine": engine_ok(), "ui": SCARLET_UI, "api": SCARLET_API})
            elif u.path == "/api/scarlet/projects":
                if not engine_ok():
                    self.send(200, {"projects": [], "engine": False, "error": "engine unreachable"})
                else:
                    try:
                        self.send(200, scarlet_projects())
                    except EngineDown:
                        self.send(200, {"projects": [], "engine": False, "error": "engine unreachable"})
            elif u.path == "/api/job":
                j = JOBS.get(parse_qs(u.query).get("job", [""])[0])
                self.send(200, j if j else {"error": "bad job"})
            elif u.path == "/api/encode/jobs":
                self.send(200, encode_jobs())
            elif u.path == "/api/encode/file":
                jd = os.path.basename(parse_qs(u.query).get("job", [""])[0])
                d = os.path.join(RENDER, "Exports", jd)
                fs = [f for f in (os.listdir(d) if os.path.isdir(d) and jd else [])
                      if f not in ("status.json", "job.json") and not f.startswith(".") and os.path.isfile(os.path.join(d, f))]
                if not fs:
                    return self.send(404, {"error": "no output yet"})
                fs.sort(key=lambda f: -os.path.getsize(os.path.join(d, f)))
                p = os.path.join(d, fs[0])
                self.send_response(200)
                self.send_header("Content-Type", "application/octet-stream")
                self.send_header("Content-Disposition", 'attachment; filename="%s"' % fs[0].replace('"', ""))
                self.send_header("Content-Length", str(os.path.getsize(p)))
                self.end_headers()
                with open(p, "rb") as f:
                    shutil.copyfileobj(f, self.wfile, 1 << 20)
            elif u.path.startswith("/companion/"):
                f = os.path.basename(u.path)
                p = os.path.join(COMP, f)
                if f in os.listdir(COMP) and os.path.isfile(p):
                    b = open(p, "rb").read()
                    self.send_response(200)
                    self.send_header("Content-Type", "application/octet-stream")
                    self.send_header("Content-Disposition", 'attachment; filename="%s"' % f)
                    self.send_header("Content-Length", str(len(b)))
                    self.end_headers(); self.wfile.write(b)
                else:
                    self.send(404, {"error": "not found"})
            else:
                self.send(404, {"error": "not found"})
        except Exception as e:
            self.send(500, {"error": str(e)[:200]})

    # ---- uploads: raw body, query params carry the settings -------------------------
    def upload(self, q):
        if not have_encode():
            self.close_connection = True
            return self.send(503, {"error": "encode worker not installed on this host"})
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length <= 0:
            self.close_connection = True
            return self.send(400, {"error": "empty upload"})
        if length > UPLOAD_MAX:
            self.close_connection = True
            return self.send(413, {"error": "file too large (20 GB max)"})
        name = safe_file(q.get("name", [""])[0], "upload.mp4")
        enc = (q.get("encoder", ["h264"])[0] or "h264").lower()
        if enc not in ("h264", "hevc", "prores"):
            return self.send(400, {"error": "bad encoder"})
        defaults = {"h264": 20, "hevc": 22, "prores": None}
        try:
            crf = int(q.get("crf", [""])[0]) if q.get("crf", [""])[0] else defaults[enc]
            w = int(q["width"][0]) if q.get("width", [""])[0] else None
            h = int(q["height"][0]) if q.get("height", [""])[0] else None
        except ValueError:
            return self.send(400, {"error": "bad crf/size"})
        preset = (q.get("preset", ["medium"])[0] or "medium") if enc != "prores" else None
        note = (q.get("note", [""])[0] or "")[:200]
        os.makedirs(UPLOAD_TMP, exist_ok=True)
        tok = os.urandom(4).hex()
        os.makedirs(os.path.join(UPLOAD_TMP, tok), exist_ok=True)
        tmp = os.path.join(UPLOAD_TMP, tok, name)
        got = 0
        try:
            with open(tmp, "wb") as f:
                while got < length:
                    chunk = self.rfile.read(min(1 << 20, length - got))
                    if not chunk:
                        break
                    got += len(chunk)
                    if got > UPLOAD_MAX:
                        raise ValueError("too large")
                    f.write(chunk)
            if got != length:
                raise ValueError("short upload")
            jid = submit_encode(tmp, enc, crf, preset, w, h, "studio", note or name)
            self.send(200, {"jobId": jid, "file": name, "encoder": enc, "crf": crf})
        except ValueError as e:
            self.send(413, {"error": str(e)})
        except Exception as e:
            self.send(500, {"error": str(e)[:250]})
        finally:
            shutil.rmtree(os.path.join(UPLOAD_TMP, tok), ignore_errors=True)

    def do_POST(self):
        if not self.auth():
            return
        u = urlparse(self.path)
        q = parse_qs(u.query)
        if u.path == "/api/encode/upload":
            return self.upload(q)
        try:
            d = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
        except Exception:
            return self.send(400, {"error": "bad json"})
        try:
            if u.path == "/api/send":
                return self.send(200, start_send(str(d.get("name", "")), bool(d.get("overwrite")) or "overwrite" in q))
            if u.path == "/api/scarlet/render":
                pid = str(d.get("projectId", ""))
                if not re.fullmatch(r"[A-Za-z0-9_\-]{3,64}", pid):
                    return self.send(400, {"error": "bad project"})
                if not engine_ok():
                    return self.send(503, {"error": "Scarlet engine unreachable"})
                name = safe_file(d.get("project") or pid, pid)
                jid = os.urandom(6).hex()
                JOBS[jid] = {"state": "running", "kind": "scarlet-render", "percent": 1,
                             "stage": "starting", "project": name, "projectId": pid}
                threading.Thread(target=scarlet_render_job, args=(jid, pid, name), daemon=True).start()
                return self.send(200, {"job": jid})
            if u.path == "/api/scarlet/encode":
                pid = str(d.get("projectId", ""))
                if not re.fullmatch(r"[A-Za-z0-9_\-]{3,64}", pid):
                    return self.send(400, {"error": "bad project"})
                if not have_encode():
                    return self.send(503, {"error": "encode worker not installed on this host"})
                if not engine_ok():
                    return self.send(503, {"error": "Scarlet engine unreachable"})
                name = safe_file(d.get("project") or pid, pid)
                encoder = str(d.get("encoder") or "h264").lower()
                if encoder not in ("h264", "hevc", "prores"):
                    return self.send(400, {"error": "bad encoder"})
                jid = os.urandom(6).hex()
                JOBS[jid] = {"state": "running", "kind": "scarlet-encode", "percent": 1,
                             "stage": "starting", "project": name, "projectId": pid, "encoder": encoder}
                threading.Thread(target=scarlet_encode_job, args=(jid, pid, name, encoder, bool(d.get("fresh"))),
                                 daemon=True).start()
                return self.send(200, {"job": jid})
            dev = str(d.get("dev", ""))
            if not re.fullmatch(r"/dev/[A-Za-z0-9]+", dev):
                return self.send(400, {"error": "bad dev"})
            if u.path == "/api/copy":
                name = str(d.get("name", ""))
                if name not in {e["name"] for e in exports()}:
                    return self.send(400, {"error": "unknown export"})
                self.send(200, pve("copy", "'%s'" % name.replace("'", ""), dev))
            elif u.path == "/api/eject":
                self.send(200, pve("eject", dev))
            else:
                self.send(404, {"error": "not found"})
        except Exception as e:
            self.send(500, {"error": str(e)[:200]})


ThreadingHTTPServer(("0.0.0.0", PORT), H).serve_forever()
