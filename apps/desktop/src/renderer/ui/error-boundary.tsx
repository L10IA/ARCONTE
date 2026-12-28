import { Component, type ReactNode } from 'react';

type ErrorBoundaryProps = {
  children: ReactNode;
  /** Mensaje llano que sustituye al contenido que no se pudo mostrar. */
  message?: string;
  /** Trabajo previo al reintento, como volver a cargar un módulo. Si falla, el aviso permanece. */
  onRetry?: () => unknown;
  /** El aviso ocupa el lugar de toda la ventana. */
  fullWindow?: boolean;
};

type ErrorBoundaryState = { failed: boolean; retrying: boolean };

/**
 * Evita la ventana en blanco: si una vista falla al pintarse, muestra un aviso con «Reintentar».
 * React ya registra el error en la consola; aquí solo se decide qué ve la persona.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { failed: false, retrying: false };

  static getDerivedStateFromError(): Partial<ErrorBoundaryState> {
    return { failed: true };
  }

  retry = async () => {
    if (this.state.retrying) return;
    this.setState({ retrying: true });
    try {
      await this.props.onRetry?.();
      this.setState({ failed: false, retrying: false });
    } catch {
      this.setState({ retrying: false });
    }
  };

  render() {
    if (!this.state.failed) return this.props.children;
    const notice = (
      <div role="alert" className="notice">
        <div>
          <p>{this.props.message ?? 'No se pudo mostrar esta parte de ARCONTE. Tu trabajo guardado no se modificó.'}</p>
          <button className="button" type="button" disabled={this.state.retrying} onClick={() => void this.retry()}>
            {this.state.retrying ? 'Reintentando…' : 'Reintentar'}
          </button>
        </div>
      </div>
    );
    return this.props.fullWindow ? <main>{notice}</main> : notice;
  }
}
