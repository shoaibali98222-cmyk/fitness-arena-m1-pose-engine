import { Link } from "react-router-dom";

export function NotFound() {
  return (
    <section>
      <h1 className="text-2xl font-semibold tracking-tight">Page not found</h1>
      <p className="mt-1 text-muted">That address does not exist in the app.</p>
      <Link to="/" className="mt-4 inline-block rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-ink">
        Back to dashboard
      </Link>
    </section>
  );
}
