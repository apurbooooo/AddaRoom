"use client";

import React, { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import { BrandLogo } from "@/components/brand-logo";
import { ThemeToggle } from "@/components/theme-toggle";

// Dialogs (and the QR decoder they pull in) load on demand instead of
// inflating the landing bundle for every visitor.
const CreateRoomModal = dynamic(
  () => import("@/components/create-room-modal").then((m) => m.CreateRoomModal),
  { ssr: false },
);
const QrScanner = dynamic(
  () => import("@/components/qr-scanner").then((m) => m.QrScanner),
  { ssr: false },
);
import { AnimatedBackground } from "@/components/ui/animated-background";
import { soundManager } from "@/lib/sound-effects";
import { normalizeRoomCode } from "@/lib/room-code";
import { useModalDialog } from "@/components/ui/use-modal-dialog";
import {
  ArrowUpRight,
  Check,
  ChevronRight,
  LockKeyhole,
  MessageCircle,
  Mic2,
  MonitorUp,
  Play,
  QrCode,
  ShieldCheck,
  Sparkles,
  Users,
  Video,
  Wifi,
  X,
} from "lucide-react";

const participants = [
  { name: "Apurbo", role: "Host", avatar: "/avatars/creator-midnight.svg", tone: "cyan" },
  { name: "Nadia", role: "Camera on", avatar: "/avatars/persona-female-pfp.svg", tone: "violet" },
  { name: "Tanvir", role: "Listening", avatar: "/avatars/cyberpunk-dev-midnight.svg", tone: "cyan" },
  { name: "Maya", role: "Speaking", avatar: "/avatars/music-producer-midnight.svg", tone: "violet" },
];

const features = [
  { icon: MonitorUp, title: "Share the moment", copy: "A calm, high-quality stage for watch parties, demos, and the tabs that matter." },
  { icon: MessageCircle, title: "Talk without leaving", copy: "In-room chat and floating reactions keep the room alive while the main stage stays clear." },
  { icon: ShieldCheck, title: "Small by design", copy: "Rooms for 2–6 people, joined by code or link — anyone with the code can join, and the host can lock the room or add a password. No feeds, no public directories, no account friction." },
];

function Reveal({ children, className = "", delay = 0 }: { children: React.ReactNode; className?: string; delay?: number }) {
  // Content is visible immediately; the CSS reveal animation is a short
  // enhancement and never gates visibility on IntersectionObserver, so the
  // hero cannot stall near-invisible on load or when returning home.
  return <div className={`reveal reveal--visible ${className}`} style={{ "--reveal-delay": `${delay}ms` } as React.CSSProperties}>{children}</div>;
}

export default function LandingPage() {
  const router = useRouter();
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [joinCode, setJoinCode] = useState("");
  const [isJoinCodeOpen, setIsJoinCodeOpen] = useState(false);
  const [joinCodeError, setJoinCodeError] = useState<string | null>(null);
  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const codeModal = useModalDialog(isJoinCodeOpen, () => setIsJoinCodeOpen(false));

  // PWA shortcut ("Create a room" -> /?create=1) opens the create
  // dialog immediately; strip the param so refresh/back does not
  // reopen it after the user closes it.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("create") === "1") {
      setIsCreateOpen(true);
      params.delete("create");
      const query = params.toString();
      window.history.replaceState(null, "", query ? `/?${query}` : "/");
    }
  }, []);
  const demoRef = useRef<HTMLDivElement>(null);

  const handleDemoPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== "mouse" || !demoRef.current) return;
    const rect = demoRef.current.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width - 0.5) * 8;
    const y = ((event.clientY - rect.top) / rect.height - 0.5) * 6;
    demoRef.current.style.setProperty("--demo-px", `${x.toFixed(2)}px`);
    demoRef.current.style.setProperty("--demo-py", `${y.toFixed(2)}px`);
  };

  const handleJoinByCode = (event: React.FormEvent) => {
    event.preventDefault();
    const clean = normalizeRoomCode(joinCode);
    if (!clean) {
      setJoinCodeError("Room codes look like kap-729 — three letters, a hyphen, then three numbers.");
      return;
    }
    setJoinCodeError(null);
    router.push(`/join/${encodeURIComponent(clean)}?fast=1`);
  };

  return (
    <AnimatedBackground variant="rich" className="text-white">
      <header className="site-nav">
        <div className="site-nav__inner">
          <BrandLogo size="md" />
          <div className="flex items-center gap-2 sm:gap-3">
            <ThemeToggle />
            <button className="nav-link" onClick={() => setIsJoinCodeOpen(true)}>
              <span className="hidden sm:inline">Join with code</span>
              <span className="sm:hidden">Join</span>
            </button>
            <button className="button button--primary button--compact" onClick={() => setIsCreateOpen(true)}>
              Create room <ArrowUpRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </header>

      <main>
        <section className="hero-section">
          <Reveal className="hero-copy">
            <div className="eyebrow"><span className="eyebrow__dot" /> Small rooms for your people</div>
            <h1>Make space for the <span>good kind</span> of noise.</h1>
            <p className="hero-lede">A beautifully simple room to watch, talk, share, and stay close with the people you already know. Share the code or link with your circle — no account needed.</p>
            <div className="hero-actions">
              <button className="button button--primary button--large" onClick={() => setIsCreateOpen(true)}>
                Create a room <ArrowUpRight className="h-4 w-4" />
              </button>
              <button className="button button--ghost button--large" onClick={() => setIsJoinCodeOpen(true)}>
                Join with code <ChevronRight className="h-4 w-4" />
              </button>
            </div>
            <div className="hero-proof">
              <span><Check className="h-3.5 w-3.5" /> No account needed</span>
              <span><Check className="h-3.5 w-3.5" /> 2–6 friends</span>
              <span><Check className="h-3.5 w-3.5" /> Open source</span>
            </div>
          </Reveal>

          <Reveal className="demo-wrap" delay={120}>
            <div ref={demoRef} onPointerMove={handleDemoPointerMove} onPointerLeave={() => { demoRef.current?.style.setProperty("--demo-px", "0px"); demoRef.current?.style.setProperty("--demo-py", "0px"); }} aria-label="Animated AddaRoom product demonstration">
            <div className="demo-orbit demo-orbit--one" />
            <div className="demo-orbit demo-orbit--two" />
            <div className="demo-window">
              <div className="demo-window__topbar">
                <div className="demo-window__dots"><i /><i /><i /></div>
                <div className="demo-window__crumb"><span className="signal-pulse" /> Our Adda <span className="demo-window__code">kap-729</span></div>
                <div className="demo-window__live"><Wifi className="h-3 w-3" /> LIVE</div>
              </div>
              <div className="demo-window__body">
                <div className="demo-stage">
                  <div className="demo-stage__label"><Play className="h-3 w-3 fill-current" /> Shared stage</div>
                  <div className="demo-screen"><div className="demo-screen__bar" /><div className="demo-screen__copy"><span>movie-night.mp4</span><strong>Ready when you are.</strong><small>Apurbo is sharing their screen</small></div><div className="demo-screen__scan" /></div>
                  <div className="demo-reaction reaction--one">🔥</div>
                  <div className="demo-reaction reaction--two">👏</div>
                  <div className="demo-chat-pop"><div className="demo-chat-pop__avatar"><img src="/avatars/persona-female-pfp.svg" alt="" /></div><div><strong>Nadia</strong><span>this scene is perfect</span></div><MessageCircle className="h-3.5 w-3.5 text-brand" /></div>
                </div>
                <div className="demo-rail">
                  <div className="demo-rail__heading"><span>In the room</span><b>4/6</b></div>
                  {participants.map((participant, index) => (
                    <div className={`demo-person demo-person--${participant.tone}`} key={participant.name} style={{ animationDelay: `${index * 180}ms` }}>
                      <div className="demo-person__avatar"><img src={participant.avatar} alt="" />{index === 0 && <span className="demo-person__crown">✦</span>}</div>
                      <div><strong>{participant.name}</strong><span>{participant.role}</span></div>
                      {participant.role === "Speaking" ? <Mic2 className="h-3 w-3 text-brand" /> : <span className="demo-person__status" />}
                    </div>
                  ))}
                  <div className="demo-rail__invite"><Users className="h-3.5 w-3.5" /> Invite your circle</div>
                </div>
              </div>
              <div className="demo-window__footer"><div><span className="demo-control demo-control--active"><Mic2 className="h-3.5 w-3.5" /></span><span className="demo-control"><Video className="h-3.5 w-3.5" /></span><span className="demo-control demo-control--share"><MonitorUp className="h-3.5 w-3.5" /></span></div><span className="demo-window__hint">Screen share is on</span><span className="demo-control demo-control--end">Leave</span></div>
            </div>
            <div className="demo-caption"><span className="demo-caption__line" /><span>Everything you need, nothing in the way.</span></div>
            </div>
          </Reveal>
        </section>

        <Reveal><section className="signal-strip"><div><span className="signal-strip__mark">01</span><span>Built for the in-between moments</span></div><div className="signal-strip__line" /><div><span>No public directory</span><LockKeyhole className="h-3.5 w-3.5 text-brand" /></div></section></Reveal>

        <Reveal><section className="feature-section">
          <div className="section-intro"><div className="eyebrow">The room is yours</div><h2>Less platform.<br /><span>More presence.</span></h2><p>AddaRoom keeps the useful parts of being together and leaves the noise at the door.</p></div>
          <div className="feature-list">{features.map(({ icon: Icon, title, copy }, index) => <article className="feature-item" key={title}><span className="feature-item__index">0{index + 1}</span><div className="feature-item__icon"><Icon className="h-5 w-5" /></div><div><h3>{title}</h3><p>{copy}</p></div><ArrowUpRight className="feature-item__arrow h-4 w-4" /></article>)}</div>
        </section></Reveal>

        <Reveal><section className="closing-section"><Sparkles className="h-5 w-5 text-brand" /><h2>Your people are one code away.</h2><button className="button button--primary button--large" onClick={() => setIsCreateOpen(true)}>Start an Adda <ArrowUpRight className="h-4 w-4" /></button></section></Reveal>
      </main>

      <footer className="site-footer"><BrandLogo size="sm" /><span>Open-source under MIT. Made for small circles.</span><span className="hidden sm:inline">Powered by LiveKit &amp; Next.js</span></footer>

      <CreateRoomModal isOpen={isCreateOpen} onClose={() => setIsCreateOpen(false)} />
      {isScannerOpen && <QrScanner onClose={() => setIsScannerOpen(false)} onCode={(code) => { setIsScannerOpen(false); setIsJoinCodeOpen(false); router.push(`/join/${encodeURIComponent(code)}?scan=1`); }} />}
      {isJoinCodeOpen && <div className="modal-backdrop" {...codeModal.backdropProps}><div ref={codeModal.dialogRef} {...codeModal.dialogProps} aria-label="Join a room with a code" className="code-modal"><button className="code-modal__close" onClick={() => setIsJoinCodeOpen(false)} aria-label="Close"><X className="h-4 w-4" /></button><div className="eyebrow"><span className="eyebrow__dot" /> Join a room</div><h2>Enter your invite code.</h2><p>Use the code your friend sent you to step straight into the room. Anyone with the code can join unless the host locked the room or set a password.</p><form onSubmit={handleJoinByCode}><label htmlFor="join-code">Room code</label><input id="join-code" data-autofocus autoComplete="off" autoCapitalize="none" spellCheck={false} value={joinCode} onChange={(event) => { setJoinCode(event.target.value); setJoinCodeError(null); }} placeholder="e.g. kap-729" aria-describedby={joinCodeError ? "join-code-error" : undefined} />{joinCodeError && <p id="join-code-error" role="alert">{joinCodeError}</p>}<button className="button button--primary button--large" type="submit" disabled={!joinCode.trim()}>Continue <ArrowUpRight className="h-4 w-4" /></button></form><div className="code-modal__divider"><span>or</span></div><button className="button button--ghost button--large code-modal__scan" type="button" onClick={() => { soundManager.unlock(); setIsScannerOpen(true); }}><QrCode className="h-4 w-4" /> Scan QR code</button></div></div>}
    </AnimatedBackground>
  );
}
