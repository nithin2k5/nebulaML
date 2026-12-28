import { ArrowRight } from "lucide-react";
import Footer from "../home/Footer";
import Header, { StartLink } from "../home/Header";
import { REPOSITORY } from "../home/data/links";
import { modelCount } from "../home/data/registry";
import s from "../home/home.module.css";
import { SUPPORT_EMAIL } from "@/lib/config";
import { allowances, contactAbout, plans } from "@/lib/plans";
import { cn } from "@/lib/utils";

const description = "Compare the Free, Pro and Team plans: projects, images, training runs and teammates.";

export const metadata = {
  title: "Pricing · NebulaML",
  description,
  openGraph: { title: "NebulaML pricing", description, type: "website", siteName: "NebulaML" },
};

const link = "font-medium text-primary underline underline-offset-4 hover:text-deep";
const questions = [
  ["What happens when I reach a limit?", "Only the next addition is refused, such as an upload or a new project. Everything you already have stays, and you can keep labeling and exporting it."],
  ["Whose plan counts on a shared project?", "The owner’s. Images a teammate uploads and runs they start use the owner’s allowance, so teammates can stay on Free."],
  ["How are training runs counted?", "Each run counts when it starts, including automatic retraining. Deleting a run does not give it back. The count resets on the 1st of each month, UTC."],
  ["How do I pay?", <>There is no online payment yet. Write to <a key="mail" className={link} href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a> with your username and the plan you want.</>],
  ["Can I run NebulaML myself?", <>Yes. The <a key="code" className={link} href={REPOSITORY} target="_blank" rel="noreferrer">code</a> is MIT licensed, and a server you run can switch plan limits off.</>],
  ["Do some features cost extra?", `No. Every plan has all ${modelCount} models, labeling, evaluation, exports and the prediction API.`],
];

/** One square per 1,000 images, twenty to a row. */
function Scale({ images }) {
  const count = images / 1000;
  return (
    <svg viewBox="0 0 200 100" className="w-full max-w-[400px]" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <rect key={i} x={i % 20 * 10} y={90 - Math.floor(i / 20) * 10} width="8" height="8" className="fill-primary" />
      ))}
    </svg>
  );
}

export default function PricingPage() {
  return (
    <div className={s.home} id="top">
      <a href="#main" className={s.skip}>Skip to content</a>
      <Header home={false} />
      <main id="main" className={s.wrap}>
        <div className="pb-[clamp(44px,6vw,88px)] pt-[clamp(48px,7vw,112px)]">
          <h1 className={cn(s.h2, "max-w-[12em]")}>Start free. Pay when you need more room.</h1>
          <p className={cn(s.lead, "mt-6")}>Every plan has the same features. What changes is how much you can store, train and share. Prices are in US dollars.</p>
        </div>

        <div className="grid border-t border-foreground lg:grid-cols-3 lg:gap-x-[clamp(48px,6vw,96px)]">
          {plans.map((plan, index) => (
            <section key={plan.id} aria-labelledby={plan.id} className={cn("relative flex min-w-0 flex-col py-9 lg:pb-12",
              index > 0 && "border-t lg:border-t-0 lg:before:absolute lg:before:inset-y-0 lg:before:-left-[clamp(24px,3vw,48px)] lg:before:border-l")}>
              <h2 id={plan.id} className="scroll-mt-28 text-[clamp(24px,2vw,30px)] font-semibold tracking-[-.04em]">{plan.name}</h2>
              <p className="mt-5 flex items-baseline gap-3">
                <span className="text-[clamp(64px,7.4vw,112px)] font-semibold leading-[.9] tracking-[-.06em] tabular-nums">${plan.price}</span>
                <span className="text-muted-foreground">a month</span>
              </p>
              <div className="mt-9 hidden lg:block"><Scale images={plan.images} /></div>
              <ul className="mb-9 mt-8 border-t">
                {allowances(plan).map(([amount, label]) => (
                  <li key={label} className="flex items-baseline justify-between gap-4 border-b py-3.5">
                    <span className="text-muted-foreground">{label[0].toUpperCase() + label.slice(1)}</span>
                    <span className="text-xl font-semibold tracking-[-.03em] tabular-nums">{amount}</span>
                  </li>
                ))}
              </ul>
              <div className="mt-auto grid">
                {plan.price
                  ? <a href={contactAbout(plan)} className="flex min-h-[52px] items-center justify-between gap-5 rounded border border-[#b4c1da] pl-5 pr-[18px] font-medium hover:border-primary hover:text-primary">Contact us about {plan.name} <ArrowRight size={17} aria-hidden="true" /></a>
                  : <StartLink />}
              </div>
            </section>
          ))}
        </div>
        <p className="hidden border-t pt-4 text-[15px] text-muted-foreground lg:block">Each blue square is room for 1,000 images.</p>

        <section aria-labelledby="questions" className="grid gap-x-16 gap-y-8 py-[clamp(72px,9vw,144px)] lg:grid-cols-[minmax(0,4fr)_minmax(0,8fr)]">
          <h2 id="questions" className="text-[clamp(32px,3.6vw,56px)] font-semibold leading-none tracking-[-.05em]">Before you choose</h2>
          <dl className="grid gap-x-12 border-t md:grid-cols-2">
            {questions.map(([question, answer]) => (
              <div key={question} className="border-b py-6">
                <dt className="text-lg font-semibold tracking-[-.02em]">{question}</dt>
                <dd className="mt-2 leading-relaxed text-muted-foreground">{answer}</dd>
              </div>
            ))}
          </dl>
        </section>
      </main>
      <Footer />
    </div>
  );
}
