import { initials } from "../../lib/format.ts";

/** Initials avatar. Decorative: the name is always shown as text next to it. */
export function Avatar({ name }: { name: string }) {
  return (
    <span aria-hidden="true" className="grid size-14 shrink-0 place-items-center rounded-full bg-accent-soft text-lg font-semibold text-accent">
      {initials(name)}
    </span>
  );
}
