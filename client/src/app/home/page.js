import dynamic from "next/dynamic";
import { ArrowDown, ArrowRight } from "lucide-react";
import { SiGithub } from "react-icons/si";
import Brand from "@/components/Brand";
import Header, { StartLink } from "./Header";
import FalconLab from "./hero/FalconLab";
import FalconMark from "./closing/FalconMark";
import Story from "./story/Story";
import Near, { Pending } from "./shared/Near";
import { modelCount } from "./data/registry";
import { API_REFERENCE, DOCS, REPOSITORY } from "./data/links";
import s from "./home.module.css";
import hero from "./hero/hero.module.css";
import slots from "./slots.module.css";
import closing from "./closing/closing.module.css";

const Workspace = dynamic(() => import("./workspace/Workspace"), { loading: Pending });
const ModelMap = dynamic(() => import("./models/ModelMap"), { loading: Pending });
const Console = dynamic(() => import("./developer/Console"), { loading: Pending });

const description = "NebulaML is an open-source computer vision platform. Manage datasets, annotate images, train and evaluate models, and serve predictions from your own server.";

export const metadata = {
  title: "NebulaML: open-source computer vision, from images to API",
  description,
  openGraph: { title: "NebulaML: teach machines what to see", description, type: "website", siteName: "NebulaML" },
  twitter: { card: "summary", title: "NebulaML: teach machines what to see", description },
};

const footer = [
  ["Product", [["Workspace demo", "#workspace"], ["Model catalogue", "#models"], ["Prediction API", "#api"]]],
  ["Documentation", [["Getting started", DOCS], ["API reference", API_REFERENCE], ["Text recognition guide", REPOSITORY + "/blob/HEAD/docs/heat-number-ocr.md"]]],
  ["Open source", [["GitHub", REPOSITORY], ["Issues", REPOSITORY + "/issues"], ["MIT licence", REPOSITORY + "/blob/HEAD/LICENSE"]]],
];

export default function HomePage() {
  return (
    <div className={s.home} id="top">
      <a href="#main" className={s.skip}>Skip to content</a>
      <Header />
      <main id="main">
        <section className={hero.hero} aria-label="Introduction">
          <div className={s.wrap + " " + hero.copy}>
            <div>
              <h1><span>Teach</span> <span>machines</span> <span>what to see.</span></h1>
              <p><strong>NebulaML is an open-source computer vision platform.</strong> Label images, train models, measure them and serve predictions from your own server.</p>
              <div className={hero.actions}>
                <StartLink />
                <a href={REPOSITORY} target="_blank" rel="noreferrer" className={s.link}><SiGithub size={18} aria-hidden="true" /> Explore on GitHub</a>
                <a href="#workspace" className={s.link}>Try it here <ArrowDown size={16} aria-hidden="true" /></a>
              </div>
            </div>
          </div>
          <FalconLab />
        </section>

        <section id="product" className={slots.product}>
          <div className={s.wrap}>
            <h2 className={s.h2}>Follow one photo from raw file to live endpoint.</h2>
          </div>
          <Story />
          <p className={s.wrap}>Sample photo and labels. Predictions and training curves are simulated for this page.</p>
        </section>

        <section id="workspace" className={s.workspace}>
          <div className={s.wrap}>
            <div className={s.split}>
              <h2 className={s.h2}>Now you try.</h2>
              <p className={s.lead}>Move a box, trace a runner or raise the confidence until the mistakes disappear. No account needed.</p>
            </div>
            <Near className={slots.workspace}><Workspace /></Near>
          </div>
        </section>

        <section id="models" className={s.models}>
          <div className={s.wrap}>
            <div className={s.split}>
              <h2 className={s.h2}>{modelCount} models, one way to train them.</h2>
              <p className={s.lead}>Start small for speed or go large for accuracy. Every detector is scored through the same metrics, so results compare fairly.</p>
            </div>
            <Near className={slots.models}><ModelMap /></Near>
          </div>
        </section>

        <section id="api" className={s.api}>
          <div className={s.wrap}>
            <h2 className={s.h2}>Send an image.<br />Get back objects.</h2>
            <div className={slots.intro}>
              <p className={s.lead}>Use an API key and the ID of a finished run. The response gives each object a class, a confidence and its pixel coordinates.</p>
              <a href={API_REFERENCE} target="_blank" rel="noreferrer" className={s.link}>Read the API reference <ArrowRight size={17} aria-hidden="true" /></a>
            </div>
            <Near className={slots.console}><Console /></Near>
          </div>
        </section>

        <section className={closing.closing} aria-label="Get started">
          <div className={s.wrap}>
            <FalconMark />
            <div className={closing.copy}>
              <h2><span>Turn your</span> <span>images into</span> <span>intelligence.</span></h2>
              <div className={closing.actions}>
                <StartLink className="" />
                <a href={DOCS} target="_blank" rel="noreferrer">Read the docs</a>
                <a href={REPOSITORY} target="_blank" rel="noreferrer"><SiGithub size={18} aria-hidden="true" /> View on GitHub</a>
              </div>
            </div>
          </div>
        </section>
      </main>
      <footer className={s.footer}>
        <div className={s.wrap}>
          <Brand href="#top" className={s.brand} />
          <nav aria-label="Footer">
            {footer.map(([title, links]) => (
              <div key={title}><h2>{title}</h2><ul>{links.map(([name, href]) => <li key={name}><a href={href}>{name}</a></li>)}</ul></div>
            ))}
          </nav>
        </div>
      </footer>
    </div>
  );
}
