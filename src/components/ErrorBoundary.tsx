import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const raw = error instanceof Error ? error.message : String(error ?? 'Unexpected error');
    let friendly = raw;
    try {
      const parsed = JSON.parse(raw) as { error?: string; operationType?: string; path?: string };
      if (parsed && parsed.error) {
        friendly = `Firestore ${parsed.operationType || 'operation'} failed (${parsed.path || 'unknown path'}): ${parsed.error}`;
      }
    } catch {
      // Plain error message
    }
    return { hasError: true, message: friendly };
  }

  componentDidCatch(error: unknown) {
    console.error('Blackboard UI ErrorBoundary caught:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#050A0E] text-cyan-50 flex items-center justify-center p-6">
          <div className="hud-panel max-w-lg w-full p-6 space-y-4">
            <div className="flex items-center gap-2 text-amber-300 font-mono text-xs uppercase tracking-wider">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>Workspace Runtime Recovery</span>
            </div>
            <h1 className="hud-heading text-xl font-bold text-cyan-50">
              Something interrupted the session
            </h1>
            <p className="text-xs font-mono text-cyan-200/80 break-words bg-[#04090D] border border-cyan-500/20 p-3">
              {this.state.message}
            </p>
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, message: '' })}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-cyan-400 text-[#050A0E] hover:bg-cyan-300 transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Resume Workspace
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
