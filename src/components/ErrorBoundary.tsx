import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw, Trash2 } from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const message =
      error instanceof Error
        ? error.message
        : 'An unexpected interface error interrupted rendering.';
    return { hasError: true, errorMessage: message };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[HelixCAD ErrorBoundary]', error, info.componentStack);
  }

  handleRetry = () => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  handleResetWorkspace = () => {
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (k && k.toLowerCase().includes('helixcad')) {
          keysToRemove.push(k);
        }
      }
      for (const k of keysToRemove) {
        window.localStorage.removeItem(k);
      }
    } catch {
      // ignore storage errors in restricted iframes
    }
    window.location.reload();
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="h-screen w-screen bg-[#0A0D14] text-[#E8EDF5] flex items-center justify-center p-6">
        <div className="w-full max-w-md rounded-lg bg-[#111622] border border-[#243047] p-6 space-y-4 shadow-2xl">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-md bg-amber-500/15 border border-amber-500/40 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-5 h-5 text-amber-400" />
            </div>
            <div className="space-y-1 min-w-0">
              <h1 className="text-sm font-semibold text-[#E8EDF5]">
                Workbench Recovery Required
              </h1>
              <p className="text-xs text-[#94A3B8] leading-relaxed">
                A rendering exception paused the active view. Your parametric geometry engine is unaffected.
              </p>
            </div>
          </div>

          {this.state.errorMessage && (
            <div className="rounded bg-[#090D16] border border-[#1E2636] p-3 text-[11px] font-mono text-amber-300/90 break-words max-h-28 overflow-y-auto">
              {this.state.errorMessage}
            </div>
          )}

          <div className="flex items-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={this.handleRetry}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-md bg-cyan-500 hover:bg-cyan-400 text-[#070B12] text-xs font-semibold transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Retry View</span>
            </button>
            <button
              type="button"
              onClick={this.handleResetWorkspace}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-md bg-[#182133] hover:bg-[#222F48] border border-[#2A3852] text-xs font-medium text-[#CBD5E1] transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5 text-[#94A3B8]" />
              <span>Reset Saved State</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
}
