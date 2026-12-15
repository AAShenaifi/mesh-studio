import { ToolButton } from '../ui/primitives';
import { Ico } from '../ui/Ico';
import { useCloudUi } from './ui';
import { useCollab } from './session';
import { IS_WEB } from '../platform';

/** Toolbar button for the Cloud drawer: shows how many people are in the live session. */
export function CloudButton() {
  const open = useCloudUi((s) => s.open);
  const n = useCollab((s) => (s.role ? s.peers.length + 1 : 0));
  const unread = useCollab((s) => s.unread);
  return (
    <ToolButton label={n ? `Cloud: ${n} people in the live session` : IS_WEB ? 'Project history: versions, release, comments and backup, all kept in this browser' : 'Cloud: collaborate, versions, release, comments, backup'} active={open} onClick={() => useCloudUi.setState({ open: !open })} data-testid="cloud-button">
      <Ico name="cloud" size={18} />
      {n > 0 && <span className="px-0.5 text-[11px] font-bold" data-testid="cloud-count">{n}</span>}
      {unread > 0 && <span className="h-1.5 w-1.5 rounded-full bg-warn" />}
    </ToolButton>
  );
}
