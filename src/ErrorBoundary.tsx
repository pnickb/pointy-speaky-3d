import React, { Component, ReactNode, ErrorInfo } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

export default class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('React Error Boundary caught error:', error);
    console.error('Error info:', errorInfo);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            height: '100vh',
            backgroundColor: '#060912',
            color: '#e2e8f0',
            fontFamily: 'monospace',
            padding: '20px',
            textAlign: 'center',
          }}
        >
          <h1 style={{ color: '#ef4444', marginBottom: '10px' }}>App Error</h1>
          <p style={{ marginBottom: '20px' }}>The application encountered an error:</p>
          <pre
            style={{
              backgroundColor: '#1e293b',
              padding: '15px',
              borderRadius: '4px',
              maxWidth: '600px',
              overflow: 'auto',
              textAlign: 'left',
              color: '#fca5a5',
            }}
          >
            {this.state.error?.message}
          </pre>
          <p style={{ marginTop: '20px', fontSize: '12px', color: '#94a3b8' }}>
            Check the browser console for full error details.
          </p>
        </div>
      );
    }

    return this.props.children;
  }
}
