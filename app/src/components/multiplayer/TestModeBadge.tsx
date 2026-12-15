/** Manual +1/−1 scores are a temporary test input. They are never camera-verified push-ups. */
export function TestModeBadge() {
  return (
    <p
      data-testid="test-mode"
      className="inline-block rounded-full border border-[var(--mp-warning)] px-3 py-1 text-xs font-semibold uppercase tracking-wide text-[var(--mp-warning)]"
    >
      Test mode · manual counts, not camera-verified
    </p>
  );
}
