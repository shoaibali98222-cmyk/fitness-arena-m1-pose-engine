const block = "rounded-2xl border border-line bg-surface motion-safe:animate-pulse";

export function DashboardSkeleton() {
  return (
    <div role="status" aria-label="Loading dashboard" className="space-y-4">
      <h1 className="sr-only">Dashboard</h1>
      <div className={`h-56 ${block}`} />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[0, 1, 2, 3].map((i) => <div key={i} className={`h-24 ${block}`} />)}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        {[0, 1, 2, 3].map((i) => <div key={i} className={`h-56 ${block}`} />)}
      </div>
    </div>
  );
}
