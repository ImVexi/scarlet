# Headless Scarlet on the homelab (Hermes fork)

Fork of [Forward-Future/scarlet](https://github.com/Forward-Future/scarlet) deployed as a headless engine + browser UI,
plus an integration so an external agent (Hermes) can generate new assets and hand them to Scarlet as proposed edits.

## Run

```sh
docker compose up -d          # engine on 127.0.0.1:8732, gateway (UI) on the LAN port
```

- Engine data: `/srv/spdata/scarlet/data` (volume `/data`), inbox `/srv/spdata/scarlet/inbox`, requests `/srv/spdata/scarlet/requests`
- Media library: `/srv/render` (read-only at `/media/render`), exports at `/srv/render/Exports/scarlet`
- UI: `http://10.0.0.117:8733` - HTTP Basic (`vex`); the engine's bearer token is injected into the page by the gateway.
- The engine path `/engine/*` is NOT behind Basic auth: the workspace sends the engine token instead.

Disabled on purpose: `SCARLET_TELEMETRY_ENABLED=false` (PostHog stays off) and `SCARLET_OFFLINE=1`
(no LiteLLM price-list fetch). No AI provider is configured; set one in Settings -> Models.

## Hermes integration

| Piece | What it does |
| --- | --- |
| `scripts` / `mcp.sh` in `/root/projects/scarlet-hermes` | stdio MCP server (83 tools) pointed at the engine; any MCP client can drive Scarlet |
| `apps/server/src/services/hermesInbox.ts` | watches `<inbox>/<projectId>/`, imports each asset and proposes a change (a title, overlay, b-roll...) into Needs review |
| `apps/server/src/routes/hermes.ts` | `GET /hermes/inbox`, `POST /hermes/inbox/scan` |
| `apps/server/src/routes/hermesExports.ts` | `POST /hermes/exports/video` (stream a render into the exports folder), `POST /hermes/exports/handoff` |
| `apps/web/src/lib/browserBridge.ts` | lets the Tauri workspace run against the headless engine in a plain browser |
| `skills/hermes-assets/` | tells Scarlet's own agent how to use inbox assets and how to request new ones |

Asset sidecar, dropped next to the media file:

```json
{"kind": "title|overlay|broll|music|sfx", "intent": "Opening title card: Sunbeam", "start_hint": 0, "duration": 2.5}
```

`kind` decides the track and how the asset is placed; `start_hint`/`duration` set the proposed range, and the change
lands in Needs review where the editor can keep or reject it.

## Known limits

- No headless Chrome in this image (the host root filesystem is small): Scarlet's `graphic_render` HTML graphics need it.
- Transcription is off (`transcription: none`) until a model is bundled or pointed at.
- Browser mode cannot sign in to Claude/Codex/Gemini (that is native-only); the editor, review and export flows work.

## One app: Scarlet + the studio dashboard

`http://10.0.0.117:8733` is the single entry (one Basic login). The gateway proxies `/studio/*` (prefix stripped) to the
studio-export service on `127.0.0.1:8455` (gateway is on the host network). `:8455` still works on its own.

- Web: `Encode` and `Files` next to Projects (`/encode`, `/files`, `apps/web/src/pages/StudioPage.tsx`, `lib/studio.ts`,
  `hub.css`); project cards show the latest encode; the editor's ⋯ menu has **Encode on Will's box** (H.264/HEVC/ProRes):
  `POST /studio/api/scarlet/encode {projectId, project, encoder, fresh:true}` renders the timeline, copies it, queues it.
- Service side (`/opt/studio-export/app.py`, not in this repo): `/api/encode/jobs` adds `projectId`; `/api/encode/file?job=`
  downloads the output; job->project map in `/var/lib/studio-export/jobmap.json`.
- Web rebuild without a new image: run `apps/web` build inside the existing `scarlet-hermes` image with the source mounted,
  copy `dist` to `/srv/spdata/scarlet/web`, re-add the `scarlet-session.js` tag, `docker restart scarlet-gateway`.

## Send to SSD folder

One click copies (never moves) an item into `/srv/render/SSD/<name>/` (share `\\10.0.0.228\render\SSD`) so it can be dragged
onto an external SSD for Resolve on the iPad. Backend in `deploy/studio-export.app.py`: `POST /api/ssd/send {kind: pack|render|sent|encode|project, id}`
(job polled at `/api/job`), `GET /api/ssd`, `DELETE /api/ssd?name=` (path-checked to stay inside SSD/). A project gets a Resolve hand-off:
delivery-quality render + original media in `Media/` + `.fcpxml`/`.otio` (file list from the engine's `versions/head/handoff`). Existing names get ` (2)`.
UI: Files rows + SSD section, Encode jobs, project ⋯ menu (`components/studio/Ssd*.tsx`).
