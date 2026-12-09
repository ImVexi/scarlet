import { useEffect, useRef, useState } from "react";
import { Modal } from "../ui/primitives";
import { SSD_IDLE, sendToSsd, type SsdState } from "../../lib/studio";
import { SsdResult } from "./SsdSend";

/** The editor's ⋯ menu entry: opening it starts the hand-off copy straight away (render, media, timeline files). */
export function SsdDialog({ projectId, projectName, onClose }: { projectId: string; projectName: string; onClose: () => void }) {
  const [state, setState] = useState<SsdState>(SSD_IDLE);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void sendToSsd("project", projectId, setState);
  }, [projectId]);
  return <Modal open onClose={onClose} title="Send to SSD folder" width={460}
    footer={<button type="button" className="btn-ghost" onClick={onClose}>Close</button>}>
    <p className="hub-lede">Copies a Resolve hand-off of <b>{projectName}</b> into the share’s SSD folder: the timeline rendered at delivery quality, the original media and the timeline files. Drag the folder onto your SSD.</p>
    <SsdResult state={state} />
  </Modal>;
}
