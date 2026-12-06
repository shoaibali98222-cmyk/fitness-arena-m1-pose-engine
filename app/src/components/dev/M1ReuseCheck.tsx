import { useState } from "react";
import { runM1ReuseChecks } from "../../workout/m1ReuseCheck.ts";

/** Developer panel: results of the M1 reuse checks (no camera, no model download, no network). */
export function M1ReuseCheck() {
  const [checks] = useState(runM1ReuseChecks);
  const passed = checks.filter((c) => c.ok).length;
  const allOk = passed === checks.length;
  return (
    <section aria-labelledby="m1-reuse-title" className="mt-10">
      <h2 id="m1-reuse-title" className="text-lg font-semibold tracking-tight">M1 reuse check</h2>
      <p className="mt-1 text-sm text-muted">
        The Workout app imports the existing M1 camera, MediaPipe and UI modules directly. These checks run them inside the
        app bundle with synthetic data. They do not open the camera or download the model.
      </p>
      <p role="status" data-testid="m1-reuse-summary" className={`mt-3 text-sm font-medium ${allOk ? "text-success" : "text-danger"}`}>
        {passed} of {checks.length} checks passed
      </p>
      <ul className="mt-3 divide-y divide-line rounded-xl border border-line bg-surface text-sm">
        {checks.map((c) => (
          <li key={c.name} data-ok={c.ok ? "true" : "false"} className="flex items-start gap-3 px-5 py-3">
            <span aria-hidden="true" className={`mt-0.5 font-semibold ${c.ok ? "text-success" : "text-danger"}`}>{c.ok ? "✓" : "✗"}</span>
            <div className="min-w-0">
              <p className="font-medium">
                <span className="sr-only">{c.ok ? "Passed: " : "Failed: "}</span>
                {c.name}
              </p>
              <p className="break-words text-xs text-muted">{c.detail}</p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
