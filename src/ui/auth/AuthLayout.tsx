import type { ReactNode } from "react";
import { AndroidMark } from "../AndroidMark";

function VaultDiagram() {
  return <svg className="vault-diagram" viewBox="0 0 500 440" aria-hidden="true" fill="none">
    <defs>
      <pattern id="guide-dots" width="16" height="16" patternUnits="userSpaceOnUse">
        <circle cx="1" cy="1" r=".75" fill="currentColor" opacity=".22" />
      </pattern>
      <linearGradient id="vault-face" x2="1" y2="1">
        <stop stopColor="currentColor" stopOpacity=".15"/><stop offset="1" stopColor="currentColor" stopOpacity=".012"/>
      </linearGradient>
    </defs>
    <rect x="10" y="10" width="480" height="420" fill="url(#guide-dots)"/>
    <g stroke="currentColor" strokeWidth=".65" opacity=".44">
      <path d="M250 0V440M50 148L450 342M50 342L450 148M50 245H450" strokeDasharray="3 5"/>
      <path d="M58 72H181L218 109M442 365H340L300 325"/>
      {[36,464].flatMap((x) => [36,403].map((y) => <path key={x+":"+y} d={"M"+(x-7)+" "+y+"h14M"+x+" "+(y-7)+"v14"}/>))}
    </g>
    {[0,1,2].map((i) => <g className={"diagram-level level-"+i} key={i} transform={"translate(0 "+(-i*76)+")"}>
      <path d="M95 280 250 198 405 280 250 362Z" fill="var(--bg)" />
      <path d="M95 280 250 198 405 280 250 362Z" fill="url(#vault-face)" stroke="currentColor" opacity={.48+i*.19}/>
      <path d="M95 280V302L250 384L405 302V280L250 362Z" fill="var(--bg-raised)" stroke="currentColor" strokeOpacity=".48"/>
      <path d="M250 362V384" stroke="currentColor" opacity=".48"/>
      {Array.from({length:22},(_,j)=><path key={j} d={"M"+(125+j*4.2)+" "+(301+j*2.22)+"v8"} stroke="currentColor" strokeOpacity={j%3===0 ? ".68" : ".25"} />)}
      <path d="M369 310 388 300" stroke={i===2 ? "var(--accent)" : "currentColor"} strokeWidth="3" strokeLinecap="round" opacity={i === 2 ? 1 : .35} />
      {i === 2 && <image href="./pandora-mark.svg" width="120" height="120" transform="matrix(1 .53 -1 .53 250 216)" />}
    </g>)}
    <g fill="currentColor" fontFamily="monospace" fontSize="10" letterSpacing="1.5" opacity=".75">
      <text x="58" y="64">AES / 256</text>
      <text x="348" y="380">ARGON2ID</text>
    </g>
  </svg>;
}

export function AuthLayout({ children, footer, keypad }: { children: ReactNode; footer?: ReactNode; keypad?: boolean }) {
  const android = document.documentElement.dataset.platform === "android";
  return (
    <main className={"auth auth-editorial" + (android ? " android-auth" : "") + (keypad ? " with-keypad" : "")}>
      <div className="auth-drag" />
      {!android && <aside className="auth-art" aria-hidden>
        <div className="brand-lockup"><img src="./pandora-mark.svg" alt="" width={36} height={36} draggable={false} />Pandora</div>
        <VaultDiagram />
        <div className="auth-index"><i/> Шифрование на устройстве <span>01 / 01</span></div>
      </aside>}
      <section className="auth-page">
        <div className="auth-card">
          <div className="auth-mobile-brand">
            {android ? <AndroidMark /> : <img className="auth-logo" src="./pandora-mark.svg" alt="" width={40} height={40} draggable={false} />}
            <span className="auth-wordmark">Pandora</span>
          </div>
          {children}
          {footer && <div className="auth-footer">{footer}</div>}
        </div>
      </section>
    </main>
  );
}
