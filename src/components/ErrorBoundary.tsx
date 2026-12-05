import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
}

/** Keep a rendering error in one cell from taking down the whole desktop window. */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Tau crashed while rendering', error, info);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="crash">
          <div className="crash-card">
            <h1>Something went wrong</h1>
            <p>{this.state.error.message}</p>
            <div className="crash-actions">
              <button type="button" onClick={() => this.setState({ error: null })}>
                Try again
              </button>
              <button type="button" className="run" onClick={() => window.location.reload()}>
                Reload Tau
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
