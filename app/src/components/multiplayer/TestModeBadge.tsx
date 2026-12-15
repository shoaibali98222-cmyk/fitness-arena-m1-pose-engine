/** Manual +1/−1 scores are a temporary test input. They are never camera-verified push-ups. */
export function TestModeBadge() {
  return (
    <p
      data-testid="test-mode"
      className="inline-block rounded-md border border-[var(--mp-line)] px-2 py-0.5 text-xs font-medium text-[var(--mp-muted)]"
    >
      Test mode · manual counts, not camera-verified
    </p>
  );
}
