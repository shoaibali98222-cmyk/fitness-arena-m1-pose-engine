import { version as reactVersion } from "react";
import { PushUpEngine } from "@engine";
import { M1ReuseCheck } from "../components/dev/M1ReuseCheck.tsx";
import { LAB_PATH } from "../nav.ts";

/**
 * Developer page: proves the toolchain wiring (React, Tailwind tokens, the unchanged M1 engine import)
 * and shows browser capabilities the workout screen will need. Not part of the product navigation.
 */
export function DevStatus() {
  const engine = new PushUpEngine();
  const c = engine.config;
  const nav = typeof navigator !== "undefined" ? navigator : undefined;
  const rows: Array<[string, string]> = [
    ["React", reactVersion],
    ["Build mode", import.meta.env.MODE],
    ["Pose engine (M1)", `linked, top ${c.topRatio} / bottom ${c.bottomRatio}, min visibility ${c.visibilityThreshold}`],
    ["Secure context (camera needs it)", String(window.isSecureContext)],
    ["Camera API available", String(!!nav?.mediaDevices?.getUserMedia)],
    ["Screen wake lock available", String(!!nav && "wakeLock" in nav)],
    ["Viewport", `${window.innerWidth} x ${window.innerHeight}`],
  ];
  return (
    <section>
      <h1 className="text-2xl font-semibold tracking-tight">System status</h1>
      <p className="mt-1 text-muted">Toolchain and browser checks for developers.</p>
      <dl className="mt-6 divide-y divide-line rounded-xl border border-line bg-surface text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="grid gap-1 px-5 py-3 sm:grid-cols-[16rem_1fr]">
            <dt className="text-muted">{k}</dt>
            <dd className="break-words font-medium">{v}</dd>
          </div>
        ))}
      </dl>
      <M1ReuseCheck />
      <p className="mt-8 text-sm">
        The M1 developer lab (camera test and trace export) is still available at{" "}
        <a href={LAB_PATH} className="font-medium text-accent underline underline-offset-2">{LAB_PATH}</a>.
      </p>
    </section>
  );
}
