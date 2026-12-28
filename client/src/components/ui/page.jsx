import { cn } from "@/lib/utils";

/** Title, one-line summary and the page's main actions. */
export function PageHeader({ as: Heading = "h2", title, children, actions, className }) {
  return (
    <div className={cn("flex flex-wrap items-end justify-between gap-x-10 gap-y-5 pb-8", className)}>
      <div className="min-w-0">
        <Heading className="page-heading">{title}</Heading>
        {children && <p className="page-summary">{children}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2.5">{actions}</div>}
    </div>
  );
}

/** A row of ruled figures. Items are [label, value, note]. */
export function Stats({ items, className }) {
  return (
    <dl className={cn("grid grid-cols-2 gap-x-6 gap-y-7 sm:gap-x-10", items.length === 3 ? "sm:grid-cols-3" : "lg:grid-cols-4", className)}>
      {items.map(([label, value, note]) => (
        <div key={label} className="flex min-w-0 flex-col border-t border-input pt-3.5">
          <dt className="text-[15px] text-muted-foreground">{label}</dt>
          <dd className="mt-1.5 text-[clamp(30px,3.2vw,44px)] font-semibold leading-none tracking-[-.05em] tabular-nums">{value ?? "—"}</dd>
          {note && <dd className="mt-2.5 text-sm text-muted-foreground">{note}</dd>}
        </div>
      ))}
    </dl>
  );
}

/** Label and value lines, divided by hairlines. */
export function Facts({ items, className }) {
  return (
    <dl className={cn("divide-y text-[15px]", className)}>
      {items.filter(([, value]) => value != null).map(([label, value]) => (
        <div key={label} className="flex items-baseline justify-between gap-6 py-2.5">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="min-w-0 text-right font-medium tabular-nums [overflow-wrap:anywhere]">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** What a page shows before it has data, framed like an empty detection. */
export function EmptyState({ title, children, action, as: Heading = "h3", className }) {
  return (
    <div className={cn("brackets flex min-h-72 flex-col items-start justify-end gap-2 p-6 sm:p-10", className)}>
      <Heading className="text-[clamp(24px,2.6vw,36px)] font-semibold leading-[1.05] tracking-[-.045em]">{title}</Heading>
      <div className="max-w-[34em] text-base leading-relaxed text-muted-foreground">{children}</div>
      {action && <div className="mt-4 flex flex-wrap gap-2.5">{action}</div>}
    </div>
  );
}

/** Horizontal bars for counts per class. Items are [label, value]. */
export function BarList({ items, unit = "" }) {
  const max = Math.max(1, ...items.map(([, value]) => value));
  return (
    <ul className="space-y-4">
      {items.map(([label, value]) => (
        <li key={label}>
          <div className="flex items-baseline justify-between gap-4 text-[15px]">
            <span className="truncate font-medium">{label}</span>
            <span className="shrink-0 tabular-nums text-muted-foreground">{value.toLocaleString()}{unit}</span>
          </div>
          <div className="mt-2 h-2 bg-muted" aria-hidden="true"><div className="h-full bg-primary" style={{ width: `${(value / max) * 100}%` }} /></div>
        </li>
      ))}
    </ul>
  );
}

/** Vertical bars over a sequence. Items are { value: 0–1, label, strong }. */
export function Columns({ items, start, end, caption }) {
  return (
    <figure>
      <div className="flex h-44 items-end gap-[3px] border-b border-input" role="img" aria-label={caption + ". " + items.map(item => item.label).join(", ")}>
        {items.map((item, i) => (
          <div key={i} title={item.label} className={cn("min-w-0 flex-1 hover:bg-deep", item.strong ? "bg-primary" : "bg-[#b9cdff]")}
            style={{ height: `${Math.max(2, Math.min(1, item.value) * 100)}%` }} />
        ))}
      </div>
      <figcaption className="mt-2.5 flex justify-between gap-4 text-sm text-muted-foreground">
        <span className="tabular-nums">{start}</span><span className="text-center">{caption}</span><span className="tabular-nums">{end}</span>
      </figcaption>
    </figure>
  );
}

const tones = { info: "bg-primary", warning: "bg-amber-600", error: "bg-destructive" };

/** One finding: a coloured marker, what was found and what to do. */
export function Notice({ tone = "warning", title, children, className, ...props }) {
  return (
    <div className={cn("grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 border-b py-4", className)} {...props}>
      <span aria-hidden="true" className={cn("mt-[7px] h-2.5 w-2.5", tones[tone])} />
      <div>
        <p className="text-base font-medium">{title}</p>
        {children && <div className="mt-1 text-[15px] leading-relaxed text-muted-foreground">{children}</div>}
      </div>
    </div>
  );
}

/** A ruled row that can be picked. The square marks the current choice. */
export function Choice({ selected, title, children, className, ...props }) {
  return (
    <button type="button" aria-pressed={selected}
      className={cn("grid w-full grid-cols-[auto_minmax(0,1fr)] gap-x-4 border-b py-4 text-left hover:text-primary", className)} {...props}>
      <span aria-hidden="true" className={cn("mt-1 grid h-4 w-4 place-items-center border", selected ? "border-primary" : "border-[#8fa0c0]")}>
        {selected && <span className="h-2 w-2 bg-primary" />}
      </span>
      <span>
        <span className="block text-base font-medium">{title}</span>
        {children && <span className="mt-0.5 block text-[15px] leading-relaxed text-muted-foreground">{children}</span>}
      </span>
    </button>
  );
}

/** A two-column section: what it is on the left, the controls on the right. */
export function Section({ title, summary, children, className }) {
  return (
    <section className={cn("grid gap-x-14 gap-y-6 border-t border-input py-9 lg:grid-cols-[minmax(0,4fr)_minmax(0,7fr)]", className)}>
      <div>
        <h3 className="section-heading">{title}</h3>
        {summary && <div className="mt-2.5 max-w-[36em] text-[15px] leading-relaxed text-muted-foreground">{summary}</div>}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

/** A dark code panel that keeps its own horizontal scroll. */
export function CodeBlock({ children, label, action }) {
  return (
    <div className="overflow-hidden rounded bg-navy text-white">
      <div className="flex min-h-12 items-center justify-between gap-4 border-b border-white/15 pl-5 pr-2 text-sm"><span>{label}</span>{action}</div>
      <pre tabIndex={0} aria-label={label} className="overflow-x-auto p-5 font-mono text-[13px] leading-relaxed text-[#dfe8ff]">{children}</pre>
    </div>
  );
}
