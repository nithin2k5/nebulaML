import { cn } from "@/lib/utils";

// One real input laid over six drawn cells, so paste, autofill and screen readers work as usual.
export default function CodeInput({ value, onChange, busy, invalid }) {
  return (
    <div className="group relative">
      <input autoFocus id="otp" inputMode="numeric" autoComplete="one-time-code" required value={value} readOnly={busy}
        aria-invalid={invalid || undefined} aria-describedby={invalid ? "auth-error" : undefined}
        onChange={e => onChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
        onSelect={e => {
          const { selectionStart, selectionEnd, value: text } = e.target;
          if (selectionStart === selectionEnd && selectionEnd !== text.length) e.target.setSelectionRange(text.length, text.length);
        }}
        className="absolute inset-0 z-10 h-full w-full cursor-text text-base opacity-0" />
      <div aria-hidden="true" className="grid grid-cols-6 gap-2">
        {Array.from({ length: 6 }, (_, index) => (
          <span key={index} className={cn("grid h-16 place-items-center rounded border border-input text-[28px] font-semibold tabular-nums",
            invalid && "border-destructive", busy && "text-muted-foreground",
            index === Math.min(value.length, 5) && "group-focus-within:border-primary group-focus-within:ring-1 group-focus-within:ring-primary")}>
            {value[index] || (index === value.length && <span className="hidden h-7 w-0.5 bg-primary group-focus-within:block motion-safe:animate-pulse" />)}
          </span>
        ))}
      </div>
    </div>
  );
}
