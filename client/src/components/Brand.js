import Link from "next/link";

export default function Brand({ href = "/", className = "" }) {
  return (
    <Link href={href} className={`inline-flex shrink-0 items-center gap-2 font-bold tracking-[-.055em] text-foreground ${className}`} aria-label="Seefold home">
      <svg width="26" height="36" viewBox="5 0 26 36" fill="none" aria-hidden="true">
        <path d="M11 2h19l-5 9H6zM11 25h19l-5 9H6z" fill="#183edb" />
        <path d="M11 2 6 11l19 23 5-9z" fill="#3566ff" />
        <path d="M11 2h7l7 9h-6.6zM25 34h-7l-7-9h6.6z" fill="#112fba" />
      </svg>
      Seefold
    </Link>
  );
}
