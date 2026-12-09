import type { ReactNode } from "react";

export function AuthLayout({ children, footer }: { children: ReactNode; footer?: ReactNode }) {
  return (
    <main className="auth">
      <div className="auth-drag" />
      <div className="auth-card">
        <img className="auth-logo" src="./pandora-mark.svg" alt="" width={44} height={44} draggable={false} />
        {children}
      </div>
      {footer && <div className="auth-footer">{footer}</div>}
    </main>
  );
}
