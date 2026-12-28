import Link from "next/link";
import Brand from "@/components/Brand";
import { API_REFERENCE, DOCS, REPOSITORY } from "./data/links";
import s from "./home.module.css";

const columns = [
  ["Product", [["Workspace demo", "/#workspace"], ["Model catalogue", "/#models"], ["Prediction API", "/#api"], ["Pricing", "/pricing"]]],
  ["Documentation", [["Getting started", DOCS + "#quick-start"], ["Prediction API guide", DOCS + "#prediction-api"], ["API reference", API_REFERENCE], ["Text recognition guide", REPOSITORY + "/blob/HEAD/docs/heat-number-ocr.md"]]],
  ["Open source", [["GitHub", REPOSITORY], ["Issues", REPOSITORY + "/issues"], ["MIT license", REPOSITORY + "/blob/HEAD/LICENSE"]]],
];

export default function Footer() {
  return (
    <footer className={s.footer}>
      <div className={s.wrap}>
        <Brand href="/" className={s.brand} />
        <nav aria-label="Footer">
          {columns.map(([title, links]) => (
            <div key={title}><h2>{title}</h2><ul>{links.map(([name, href]) => <li key={name}><Link href={href}>{name}</Link></li>)}</ul></div>
          ))}
        </nav>
      </div>
    </footer>
  );
}
