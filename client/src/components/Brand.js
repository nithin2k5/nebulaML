import Link from "next/link";

export default function Brand({ href = "/", className = "" }) {
  return (
    <Link href={href} className={`inline-flex shrink-0 items-center gap-2 font-bold tracking-[-.055em] text-foreground ${className}`} aria-label="NebulaML home">
      <svg width="36" height="36" viewBox="0 0 36 36" fill="none" aria-hidden="true">
        <path d="M2 11 11 6v19l-9 5zM25 11l9-5v19l-9 5z" fill="#183edb" />
        <path d="M2 11 11 6l23 19-9 5z" fill="#3566ff" />
        <path d="M2 11v7l9 7v-6.6zM34 25v-7l-9-7v6.6z" fill="#112fba" />
      </svg>
      NebulaML
    </Link>
  );
}
