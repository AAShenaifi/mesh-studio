import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  name: string;
  onResetWorkspace?: () => void;
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/** Isolates runtime/WebGL errors inside any workspace tab so the rest of Mesh Studio stays usable. */
export class WorkspaceErrorBoundary extends Component<Props, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[mesh-studio] ${this.props.name} workspace crashed`, error, info.componentStack);
  }

  override render() {
    if (!this.state.error) return this.props.children;
    const msg = /webgl|context/i.test(this.state.error.message)
      ? 'WebGL is not available or the graphics context was lost. Enable hardware acceleration or reload this tab.'
      : this.state.error.message;
    return (
      <div role="alert" className="grid min-h-0 flex-1 place-items-center bg-page p-6 text-center" data-testid="workspace-error">
        <div className="max-w-md rounded-xl border border-err bg-surface p-5 shadow-lg">
          <b className="block text-base text-err">The {this.props.name} tab stopped</b>
          <p className="my-2 text-[13px] text-muted">{msg}</p>
          <div className="mt-3 flex justify-center gap-2">
            <button
              type="button"
              onClick={() => this.setState({ error: null })}
              className="rounded-ui-sm border border-line-strong bg-surface-2 px-3 py-1.5 text-[13px] font-bold hover:bg-surface-3"
            >
              Reload tab
            </button>
            {this.props.onResetWorkspace && (
              <button
                type="button"
                onClick={() => {
                  this.setState({ error: null });
                  this.props.onResetWorkspace?.();
                }}
                className="rounded-ui-sm bg-accent px-3 py-1.5 text-[13px] font-bold text-white hover:opacity-90"
              >
                Back to Model
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }
}
