import { useState, type ReactNode } from "react";

/** Shared pieces of the Account screen. They use the app's semantic tokens only, so both themes work. */

const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

export const primaryButton = `h-11 w-full rounded-xl bg-accent px-4 text-sm font-semibold text-accent-ink transition-opacity hover:opacity-90 disabled:opacity-40 ${focusRing}`;
export const secondaryButton = `h-11 rounded-xl border border-line px-4 text-sm font-medium hover:bg-raised disabled:opacity-40 ${focusRing}`;

type BannerTone = "success" | "error" | "info";

const BANNER_TONES: Record<BannerTone, string> = {
  success: "border-success/40 bg-success/10 text-success",
  error: "border-danger/40 bg-danger/10 text-danger",
  info: "border-line bg-raised text-ink",
};

/** Errors are announced at once (role=alert). Success and info messages are announced politely (role=status). */
export function Banner({ tone, children }: { tone: BannerTone; children: ReactNode }) {
  return (
    <div role={tone === "error" ? "alert" : "status"} className={`rounded-xl border px-4 py-3 text-sm ${BANNER_TONES[tone]}`}>
      {children}
    </div>
  );
}

interface TextFieldProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: "text" | "email" | "password";
  autoComplete: string;
  hint?: string;
  error?: string;
  maxLength?: number;
  inputMode?: "email" | "text";
  /** Content placed at the right edge of the input (the password show/hide button). */
  trailing?: ReactNode;
}

/** Label, input, hint and error as one unit. The error replaces the hint and is linked to the input for screen readers. */
export function TextField({
  id, label, value, onChange, type = "text", autoComplete, hint, error, maxLength, inputMode, trailing,
}: TextFieldProps) {
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium">{label}</label>
      <div className="relative">
        <input
          id={id}
          name={id}
          type={type}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete={autoComplete}
          inputMode={inputMode}
          maxLength={maxLength}
          autoCapitalize="none"
          spellCheck={false}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={`h-11 w-full rounded-xl border bg-canvas px-3 text-base text-ink placeholder:text-muted disabled:opacity-60 md:text-sm ${
            error ? "border-danger" : "border-line"
          } ${trailing ? "pr-16" : ""} ${focusRing}`}
        />
        {trailing && <div className="absolute inset-y-0 right-1 flex items-center">{trailing}</div>}
      </div>
      {error ? (
        <p id={`${id}-error`} className="mt-1.5 text-xs text-danger">{error}</p>
      ) : hint ? (
        <p id={`${id}-hint`} className="mt-1.5 text-xs text-muted">{hint}</p>
      ) : null}
    </div>
  );
}

/** A password input with a Show/Hide button. The password is never stored anywhere but this component's state. */
export function PasswordField(props: Omit<TextFieldProps, "type" | "trailing">) {
  const [visible, setVisible] = useState(false);
  return (
    <TextField
      {...props}
      type={visible ? "text" : "password"}
      trailing={
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          aria-pressed={visible}
          aria-controls={props.id}
          className={`rounded-lg px-2.5 py-1.5 text-xs font-medium text-muted hover:text-ink ${focusRing}`}
        >
          {visible ? "Hide" : "Show"}
        </button>
      }
    />
  );
}

/** Moves keyboard focus to a field after a failed check, so the error is not missed. */
export function focusField(id: string): void {
  if (typeof document !== "undefined") document.getElementById(id)?.focus();
}
