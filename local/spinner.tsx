export function Spinner({ label }: { label?: string }) {
  return <span className="gb-loading" role="status" aria-live="polite">
    <svg className="gb-spinner" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeDasharray="40 17"/>
    </svg>
    {label ? <span>{label}</span> : null}
  </span>;
}
