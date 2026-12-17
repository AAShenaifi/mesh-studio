// The website's privacy statement: a header chip that opens the full text, and the same text in Settings.
import * as Popover from '@radix-ui/react-popover';
import { Ico } from './Ico';
import { DESKTOP_RELEASES_URL, IS_IOS_APP } from '../platform';

/** The statement itself. It must stay true: the website build has no uploads, analytics or live sessions. */
export function PrivacyText() {
  if (IS_IOS_APP) return (
    <div className="flex flex-col gap-1.5 text-[12.5px] leading-relaxed text-ink">
      <p className="m-0 font-bold">Your files and designs stay on this iPhone.</p>
      <p className="m-0 text-muted">
        Everything runs inside the Mesh Studio app on this phone. Files you open are never uploaded, and your work is saved only in
        the app's own storage and in the files you export. There are no accounts, no analytics and no tracking, and the app blocks
        connections to any other server.
      </p>
      <p className="m-0 text-muted">
        Deleting the app deletes your saved work, so export anything you want to keep. Printer control and the AI designer need the
        Mesh Studio desktop app on your PC; the Monitor tab connects to it when you sign in.
      </p>
    </div>
  );
  return (
    <div className="flex flex-col gap-1.5 text-[12.5px] leading-relaxed text-ink">
      <p className="m-0 font-bold">Your files and designs stay on this device.</p>
      <p className="m-0 text-muted">
        Everything runs in your browser. Files you open are never uploaded, and your work is saved only in this browser's own storage
        and in the files you choose to download. Your designs, files and settings are never sent to the author or anyone else: there
        are no accounts, no analytics and no tracking, and the site blocks connections to any other server.
      </p>
      <p className="m-0 text-muted">
        Like any website, the host (Cloudflare) sees your IP address and browser when the app's own files download. Download Desktop
        downloads a file from GitHub, and other links you click open their sites. Clearing this site's data in your browser deletes
        your saved work, so download anything you want to keep.
      </p>
      <p className="m-0 text-muted">
        Printer control over your network, the AI designer and the phone link need the{' '}
        <a className="text-accent-hi underline" href={DESKTOP_RELEASES_URL} target="_blank" rel="noopener noreferrer">desktop app</a>, which runs on
        your own PC.
      </p>
    </div>
  );
}

/** Header chip: icon always, the words from 1536 px up. */
export function PrivacyChip() {
  return (
    // mesh.aashenaifi.com/privacy redirects to /#privacy (public/_redirects): open the statement straight away.
    <Popover.Root defaultOpen={typeof location !== 'undefined' && location.hash === '#privacy'}>
      <Popover.Trigger asChild>
        <button
          type="button"
          data-testid="privacy-chip"
          aria-label={IS_IOS_APP ? 'Privacy: your files stay on this iPhone' : 'Privacy: your files stay on this device'}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-ui-sm border border-ok/40 bg-ok/10 px-2 text-[12.5px] font-bold text-ok transition-colors hover:bg-ok/20"
        >
          <Ico name="shield" size={16} />
          <span className="max-2xl:hidden">Files stay on this device</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content aria-label="Privacy" data-testid="privacy-popover" side="bottom" align="end" sideOffset={8} className="z-50 w-[min(380px,calc(100vw-24px))] rounded-ui border border-line-strong bg-surface p-3.5 shadow-2xl">
          <PrivacyText />
          <Popover.Arrow className="fill-surface" />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
