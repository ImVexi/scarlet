import { NavLink } from "react-router-dom";
import { Icon } from "../ui/primitives";
import { isActive, useStudio } from "../../lib/studio";

/** The app's top-level places. Projects is the library; Encode and Files are the studio's, same app and same login. */
export function StudioNav() {
  const running = useStudio(s => s.jobs.filter(isActive).length);
  const cls = ({ isActive: on }: { isActive: boolean }) => on ? "hub-nav-link is-on" : "hub-nav-link";
  return <nav className="hub-nav" aria-label="Sections">
    <NavLink to="/" end className={cls}><Icon name="library" size={13} />Projects</NavLink>
    <NavLink to="/encode" className={cls}><Icon name="server" size={13} />Encode
      {running > 0 && <span className="hub-nav-count" aria-label={`${running} running`}>{running}</span>}</NavLink>
    <NavLink to="/files" className={cls}><Icon name="folder" size={13} />Files</NavLink>
  </nav>;
}
