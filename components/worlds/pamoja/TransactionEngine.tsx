"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { ChevronLeft, ChevronRight, Lock, Pause, Play, RotateCcw } from "lucide-react";
import { scenarios, type LaneState, type Mode, type ScenarioId } from "@/lib/pamojaEngine";

const laneStyle: Record<LaneState, { label: string; cls: string }> = {
  idle: { label: "Idle", cls: "border-white/15 text-white/60" },
  running: { label: "Running", cls: "border-[#B4FF39]/70 text-[#B4FF39]" },
  waiting: { label: "Waiting on row lock", cls: "border-amber-300/80 text-amber-200" },
  committed: { label: "Committed", cls: "border-[#B4FF39] bg-[#B4FF39]/10 text-[#B4FF39]" },
  rejected: { label: "Rolled back · 409", cls: "border-[#ff6b4a] bg-[#ff6b4a]/10 text-[#ff9a82]" },
  replayed: { label: "Rolled back · replay 200", cls: "border-sky-300 bg-sky-300/10 text-sky-200" },
  rolledback: { label: "Rolled back", cls: "border-[#ff6b4a] text-[#ff9a82]" },
  skipped: { label: "Skipped (SKIP LOCKED)", cls: "border-sky-300/70 text-sky-200" },
};

const STEP_MS = 3400;

export default function TransactionEngine() {
  const reduce = useReducedMotion();
  const [sid, setSid] = useState<ScenarioId>("last-units");
  const [mode, setMode] = useState<Mode>("guarded");
  const [i, setI] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [started, setStarted] = useState(false);
  const root = useRef<HTMLDivElement | null>(null);

  const sc = scenarios.find((s) => s.id === sid)!;
  const frames = sc.frames[mode];
  const f = frames[Math.min(i, frames.length - 1)];

  // start once, when the world scrolls into view (never under reduced motion)
  useEffect(() => {
    if (started || reduce || !root.current) return;
    const io = new IntersectionObserver((e) => {
      if (e.some((x) => x.isIntersecting)) {
        setStarted(true);
        setPlaying(true);
        io.disconnect();
      }
    }, { threshold: 0.45 });
    io.observe(root.current);
    return () => io.disconnect();
  }, [started, reduce]);

  useEffect(() => {
    if (!playing) return;
    if (i >= frames.length - 1) {
      setPlaying(false);
      return;
    }
    const t = window.setTimeout(() => setI((n) => n + 1), STEP_MS);
    return () => window.clearTimeout(t);
  }, [playing, i, frames.length]);

  const restart = (play: boolean) => {
    setI(0);
    setPlaying(play && !reduce);
  };
  const pickScenario = (id: ScenarioId) => {
    setSid(id);
    restart(true);
  };
  const pickMode = (m: Mode) => {
    setMode(m);
    restart(true);
  };

  const log = useMemo(() => frames.slice(0, i + 1).flatMap((x) => x.newEvents), [frames, i]);
  const activeQty = f.reservations.filter((r) => r.status === "ACTIVE").reduce((n, r) => n + r.qty, 0);
  const limbo = Math.max(0, f.total - f.available - activeQty);
  const count = Math.max(f.total, f.available + activeQty + limbo);
  const cells = Array.from({ length: count }, (_, k) => {
    const kind = k < f.available ? "free" : k < f.available + activeQty ? "reserved" : "limbo";
    return { kind, over: k >= f.total };
  });
  const sum = f.available + activeQty;
  const invariant = sum === f.total && limbo === 0;

  return (
    <div ref={root} className="relative overflow-hidden rounded-sm border border-white/15 bg-[#0a0b0a] text-white">
      <div aria-hidden className="pointer-events-none absolute inset-0 opacity-[0.07] [background-image:linear-gradient(#fff_1px,transparent_1px),linear-gradient(90deg,#fff_1px,transparent_1px)] [background-size:32px_32px]" />
      <div className="relative p-5 md:p-8">
        <div className="flex flex-wrap items-start justify-between gap-6">
          <div role="group" aria-label="Scenario" className="flex flex-wrap gap-2">
            {scenarios.map((s) => (
              <button key={s.id} type="button" aria-pressed={sid === s.id} onClick={() => pickScenario(s.id)}
                className={`rounded-full border px-4 py-2 text-left font-mono text-[12px] uppercase tracking-wide transition-colors ${sid === s.id ? "border-[#B4FF39] bg-[#B4FF39] text-[#0a0b0a]" : "border-white/30 text-white/85 hover:border-white"}`}>
                {s.title}
              </button>
            ))}
          </div>
          <div role="group" aria-label="Implementation" className="flex rounded-full border border-white/25 p-1 font-mono text-[11px] uppercase tracking-wide">
            {([["guarded", "PAMOJA's design"], ["naive", "Without the guard"]] as const).map(([m, label]) => (
              <button key={m} type="button" aria-pressed={mode === m} onClick={() => pickMode(m)}
                className={`rounded-full px-3 py-1.5 transition-colors ${mode === m ? (m === "guarded" ? "bg-[#B4FF39] text-[#0a0b0a]" : "bg-[#ff6b4a] text-[#0a0b0a]") : "text-white/80 hover:text-white"}`}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <p className="mt-5 max-w-2xl font-display text-xl text-white/95 md:text-2xl">{sc.question}</p>

        {/* stage */}
        <div className="mt-7 grid items-stretch gap-4 lg:grid-cols-[1fr_1.15fr_1fr]">
          <ul className="grid gap-3" aria-label="Concurrent requests">
            {sc.lanes.map((name, n) => {
              const st = laneStyle[f.lanes[n]];
              return (
                <li key={name} className={`rounded-sm border p-4 transition-colors duration-500 ${st.cls}`}>
                  <p className="font-mono text-[11px] uppercase tracking-wide text-white/60">Transaction {n + 1}</p>
                  <p className="mt-1 font-display text-lg text-white">{name}</p>
                  <p className="mt-2 font-mono text-xs">{st.label}</p>
                </li>
              );
            })}
          </ul>

          <div className="rounded-sm border border-white/20 bg-white/[0.03] p-4">
            <div className="flex items-center justify-between gap-3">
              <p className="font-mono text-[11px] uppercase tracking-wide text-white/60">listings · PART-001</p>
              <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[11px] uppercase tracking-wide transition-colors ${f.locked ? "border-amber-300 text-amber-200" : "border-white/20 text-white/50"}`}>
                <Lock className="h-3 w-3" aria-hidden /> {f.locked ? "Row locked" : "Unlocked"}
              </span>
            </div>
            <div className="mt-4 flex flex-wrap gap-2" role="img" aria-label={`Stock: ${f.available} available, ${activeQty} reserved, ${limbo} uncommitted, of ${f.total} total units.`}>
              {cells.map((c, k) => (
                <motion.span key={k} layout={!reduce}
                  className={`h-9 w-9 rounded-[3px] border ${c.kind === "free" ? "border-[#B4FF39] bg-transparent" : c.kind === "reserved" ? (c.over ? "border-[#ff6b4a] bg-[#ff6b4a]" : "border-[#B4FF39] bg-[#B4FF39]") : "border-dashed border-amber-300 bg-amber-300/10"} ${c.kind === "free" && c.over ? "!border-[#ff6b4a]" : ""}`} />
              ))}
            </div>
            <dl className="mt-4 grid grid-cols-3 gap-2 text-center font-mono text-[11px] uppercase tracking-wide text-white/60">
              <div><dt>Available</dt><dd className="mt-1 text-2xl text-white">{f.available}</dd></div>
              <div><dt>Active</dt><dd className="mt-1 text-2xl text-white">{activeQty}</dd></div>
              <div><dt>Total</dt><dd className="mt-1 text-2xl text-white">{f.total}</dd></div>
            </dl>
            <p className={`mt-4 rounded-sm border px-3 py-2 font-mono text-[11px] leading-relaxed ${limbo > 0 ? "border-amber-300/50 text-amber-200" : invariant ? "border-[#B4FF39]/50 text-[#B4FF39]" : "border-[#ff6b4a] text-[#ff9a82]"}`}>
              {limbo > 0 ? `${limbo} unit${limbo > 1 ? "s" : ""} taken inside an open transaction (not yet committed)` : `total ${f.total} ${invariant ? "=" : "≠"} available ${f.available} + active ${activeQty}${invariant ? "" : "  — invariant broken"}`}
            </p>
          </div>

          <div className="rounded-sm border border-white/20 p-4">
            <p className="font-mono text-[11px] uppercase tracking-wide text-white/60">reservations</p>
            {f.reservations.length === 0 ? (
              <p className="mt-3 text-sm text-white/60">None committed yet.</p>
            ) : (
              <ul className="mt-3 grid gap-2">
                {f.reservations.map((r) => (
                  <li key={r.id} className="flex items-center justify-between gap-3 rounded-sm border border-white/15 px-3 py-2 text-sm">
                    <span>{r.owner} · {r.qty} unit{r.qty > 1 ? "s" : ""}</span>
                    <span className={`font-mono text-[11px] ${r.status === "ACTIVE" ? "text-[#B4FF39]" : "text-white/60"}`}>{r.status}</span>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-5 font-mono text-[11px] uppercase tracking-wide text-white/60">audit events</p>
            {log.length === 0 ? (
              <p className="mt-2 text-sm text-white/60">No events yet.</p>
            ) : (
              <ol className="mt-2 grid max-h-36 gap-1 overflow-y-auto font-mono text-[11px] text-white/80">
                {log.map((e, k) => <li key={k}><span className="text-white/60">{String(k + 1).padStart(2, "0")}</span> {e}</li>)}
              </ol>
            )}
          </div>
        </div>

        {/* narration */}
        <div className="mt-6 grid gap-5 lg:grid-cols-[1.2fr_1fr]">
          <div aria-live={playing ? "off" : "polite"}>
            <p className="font-mono text-[11px] uppercase tracking-wide text-[#B4FF39]">Step {Math.min(i, frames.length - 1) + 1} of {frames.length}</p>
            <h3 className="mt-2 font-display text-xl leading-snug text-white">{f.caption}</h3>
            <p className="mt-2 max-w-xl text-[15px] leading-relaxed text-white/80">{f.detail}</p>
            {f.verdict && (
              <div className={`mt-4 rounded-sm border p-4 ${f.verdict.ok ? "border-[#B4FF39] bg-[#B4FF39]/10" : "border-[#ff6b4a] bg-[#ff6b4a]/10"}`}>
                <p className={`font-display text-lg ${f.verdict.ok ? "text-[#B4FF39]" : "text-[#ff9a82]"}`}>{f.verdict.title}</p>
                <p className="mt-1 text-sm text-white/85">{f.verdict.text}</p>
              </div>
            )}
          </div>
          <div>
            <p className="font-mono text-[11px] uppercase tracking-wide text-white/60">SQL at this step</p>
            <pre className="mt-2 min-h-[6.5rem] overflow-x-auto rounded-sm border border-white/15 bg-black/50 p-3 font-mono text-[12px] leading-relaxed text-white/90"><code>{f.sql ?? "-- no statement at this step"}</code></pre>
          </div>
        </div>

        {/* controls */}
        <div className="mt-6 flex flex-wrap items-center gap-2 border-t border-white/15 pt-5">
          <Ctl label="Previous step" onClick={() => { setPlaying(false); setI((n) => Math.max(0, n - 1)); }} disabled={i === 0}><ChevronLeft className="h-4 w-4" aria-hidden /></Ctl>
          <button type="button" onClick={() => { if (i >= frames.length - 1) restart(true); else setPlaying((p) => !p); }}
            className="inline-flex items-center gap-2 rounded-full bg-[#B4FF39] px-4 py-2 font-mono text-[12px] font-medium uppercase tracking-wide text-[#0a0b0a] hover:bg-white">
            {playing ? <Pause className="h-3.5 w-3.5" aria-hidden /> : <Play className="h-3.5 w-3.5" aria-hidden />}
            {playing ? "Pause" : i >= frames.length - 1 ? "Replay" : "Play"}
          </button>
          <Ctl label="Next step" onClick={() => { setPlaying(false); setI((n) => Math.min(frames.length - 1, n + 1)); }} disabled={i >= frames.length - 1}><ChevronRight className="h-4 w-4" aria-hidden /></Ctl>
          <Ctl label="Reset" onClick={() => restart(false)}><RotateCcw className="h-4 w-4" aria-hidden /></Ctl>
          <p className="ml-auto max-w-md text-xs leading-relaxed text-white/60">
            A scripted replay of PAMOJA&apos;s documented behaviour, not a live database connection. {mode === "naive" ? "The red mode is illustrative: it shows the failure the design prevents." : ""}
          </p>
        </div>
      </div>
    </div>
  );
}

function Ctl({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button type="button" aria-label={label} onClick={onClick} disabled={disabled}
      className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/30 text-white/85 transition-colors hover:border-white disabled:cursor-not-allowed disabled:opacity-35">
      {children}
    </button>
  );
}
