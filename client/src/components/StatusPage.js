import Brand from "./Brand";
import { Button } from "./ui/button";
import Link from "next/link";
import { ArrowRight } from "lucide-react";

export default function StatusPage({ title, children, icon: Icon, href = "/dashboard", label = "Back to dashboard", action }) {
  return (
    <main className="flex min-h-[100dvh] w-full flex-col px-5 sm:px-10 lg:px-16">
      <div className="flex h-[68px] items-center"><Brand className="text-[21px]" /></div>
      <div className="my-auto w-full max-w-[1000px] py-10">
        <div className="brackets p-7 sm:p-12 lg:p-16">
          <Icon aria-hidden="true" className="mb-8 text-primary" size={30} strokeWidth={1.75} />
          <h1 className="text-[clamp(40px,7vw,92px)] font-semibold leading-[.95] tracking-[-.058em]">{title}</h1>
          <div role="status" className="mt-6 max-w-[30em] text-lg leading-relaxed text-muted-foreground">{children}</div>
          <div className="mt-9 flex flex-wrap gap-3">
            {action}
            <Button size="lg" className="gap-5" variant={action ? "outline" : "default"} asChild>
              <Link href={href}>{label}{!action && <ArrowRight />}</Link>
            </Button>
          </div>
        </div>
      </div>
    </main>
  );
}
