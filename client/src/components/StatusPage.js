import Brand from "./Brand";
import { Button } from "./ui/button";
import Link from "next/link";

export default function StatusPage({ title, children, icon: Icon, href = "/dashboard", label = "Back to dashboard", action }) {
  return (
    <main className="blueprint flex min-h-[100dvh] w-full items-center justify-center p-5">
      <div className="w-full max-w-md rounded-2xl border bg-card px-6 py-10 text-center shadow-sm sm:px-10">
        <Brand className="text-xl" />
        <Icon aria-hidden="true" className="mx-auto mb-5 mt-9 text-primary" size={34} />
        <h1 className="text-2xl font-bold">{title}</h1>
        <div role="status" className="mt-3 text-sm leading-relaxed text-muted-foreground">{children}</div>
        <div className="mt-7 grid gap-2">
          {action}
          <Button variant={action ? "outline" : "default"} asChild><Link href={href}>{label}</Link></Button>
        </div>
      </div>
    </main>
  );
}
