/** @jsxImportSource react */
export function StreamingDots({ label }: { label: string }) {
  return <span role="status" aria-label={label} data-bbff-streaming-dots="" className="inline-flex h-6 items-center gap-1.5">{[0, 1, 2].map((dot) => <span key={dot} className="size-1.5 rounded-full bg-[var(--bbff-text-muted)]" />)}</span>;
}
