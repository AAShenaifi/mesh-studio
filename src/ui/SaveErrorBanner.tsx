import { createPortal } from 'react-dom';
import { useSaveError } from '../features/export/saveError';
import { AlertIcon, CloseIcon } from './icons';

/** A save that failed: shown on every tab, above dialogs too, because a missed one looks like a saved file. */
export function SaveErrorBanner() {
  const message = useSaveError((s) => s.message);
  if (!message) return null;
  return createPortal(
    <div
      role="alert"
      data-testid="save-error"
      // Outside a dialog's own box: without this, dismissing the message would close the dialog as well.
      onPointerDown={(e) => e.stopPropagation()}
      className="pointer-events-auto fixed left-1/2 top-3 z-[100] flex w-[min(560px,calc(100vw-24px))] -translate-x-1/2 items-start gap-2.5 rounded-[9px] border border-err bg-surface px-3 py-2 text-[13px] font-semibold text-err-ink shadow-2xl"
    >
      <AlertIcon className="mt-0.5 shrink-0 text-err" width={17} height={17} />
      <p className="m-0 min-w-0 flex-1 break-words">{message}</p>
      <button type="button" onClick={() => useSaveError.setState({ message: null })} aria-label="Dismiss save error" className="shrink-0 rounded p-0.5 text-err-ink hover:bg-white/10">
        <CloseIcon width={16} height={16} />
      </button>
    </div>,
    document.body,
  );
}
