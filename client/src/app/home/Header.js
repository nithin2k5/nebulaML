"use client";

import Link from "next/link";
import { ArrowDown, ArrowRight, ChevronDown, Menu, X } from "lucide-react";
import { SiGithub } from "react-icons/si";
import { useEffect, useRef, useState } from "react";
import Brand from "@/components/Brand";
import { useAuth } from "@/context/AuthContext";
import { DOCS, REPOSITORY } from "./data/links";
import s from "./home.module.css";

const stages = [
  ["Data", "Import, split, count", "raw-data"],
  ["Annotation", "Boxes and polygons", "annotation"],
  ["Training", "Runs from frozen versions", "training"],
  ["Evaluation", "Scores and mistakes", "evaluation"],
  ["Deployment", "One endpoint, eight formats", "deployment"],
];
const links = [["Workspace", "#workspace"], ["Models", "#models"], ["API", "#api"]];

export function StartLink({ className = s.primary }) {
  const { user } = useAuth();
  return (
    <Link href={user ? "/dashboard" : "/register"} className={className}>
      {user ? "Open dashboard" : "Get started"} <ArrowRight size={17} aria-hidden="true" />
    </Link>
  );
}

function ProductMenu({ current }) {
  const [open, setOpen] = useState(false);
  const root = useRef(null);
  useEffect(() => {
    if (!open) return;
    const outside = event => { if (!root.current.contains(event.target)) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  return (
    <div ref={root}
      onKeyDown={event => { if (event.key === "Escape" && open) { setOpen(false); root.current.querySelector("button").focus(); } }}
      onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
      <button aria-expanded={open} aria-controls="product-menu" data-section="product" aria-current={current ? "location" : undefined}
        onClick={() => setOpen(!open)}>
        Product <ChevronDown size={15} aria-hidden="true" />
      </button>
      {open && (
        <div id="product-menu" className={s.menu} onClick={event => { if (event.target.closest("a")) setOpen(false); }}>
          <ol>
            {stages.map(([name, text, id]) => <li key={id}><a href={"#" + id}><strong>{name}</strong><span>{text}</span></a></li>)}
          </ol>
          <a href="#workspace"><ArrowDown size={20} aria-hidden="true" />Try the workspace with sample images</a>
        </div>
      )}
    </div>
  );
}

export default function Header() {
  const { user } = useAuth();
  const [section, setSection] = useState(null);
  const header = useRef(null);
  const nav = useRef(null);
  const marker = useRef(null);
  const sheet = useRef(null);

  useEffect(() => {
    const ids = ["product", "workspace", "models", "api"];
    function track() {
      header.current.toggleAttribute("data-raised", scrollY > 12);
      const line = innerHeight * .4;
      const active = ids.findLast(id => document.getElementById(id)?.getBoundingClientRect().top < line);
      const past = document.getElementById("api")?.getBoundingClientRect().bottom < line;
      setSection(past ? null : active || null);
    }
    track();
    addEventListener("scroll", track, { passive: true });
    return () => removeEventListener("scroll", track);
  }, []);

  useEffect(() => {
    function place() {
      const target = section && nav.current.querySelector(`[data-section="${section}"]`);
      marker.current.style.opacity = target ? 1 : 0;
      if (!target) return;
      const x = target.getBoundingClientRect().left - nav.current.getBoundingClientRect().left;
      marker.current.style.transform = `translateX(${x + 14}px) scaleX(${(target.offsetWidth - 28) / 100})`;
    }
    place();
    addEventListener("resize", place);
    return () => removeEventListener("resize", place);
  }, [section]);

  const close = () => sheet.current.close();
  return (
    <header ref={header} className={s.header}>
      <div className={s.wrap}>
        <Brand href="#top" className={s.brand} />
        <nav ref={nav} aria-label="Main" className={s.nav}>
          <ProductMenu current={section === "product"} />
          {links.map(([name, href]) => (
            <a key={href} href={href} data-section={href.slice(1)} aria-current={section === href.slice(1) ? "location" : undefined}>{name}</a>
          ))}
          <a href={DOCS} target="_blank" rel="noreferrer">Docs</a>
          <i ref={marker} className={s.marker} style={{ opacity: 0 }} aria-hidden="true" />
        </nav>
        <div className={s.access}>
          <a href={REPOSITORY} target="_blank" rel="noreferrer" className={s.wide} aria-label="NebulaML on GitHub"><SiGithub size={19} aria-hidden="true" /></a>
          {!user && <Link href="/login" className={s.wide}>Sign in</Link>}
          <StartLink />
          <button className={s.burger} aria-label="Open menu" aria-haspopup="dialog" onClick={() => sheet.current.showModal()}><Menu size={23} aria-hidden="true" /></button>
        </div>
      </div>
      <dialog ref={sheet} className={s.sheet} aria-label="Menu">
        <div>
          <header>
            <Brand href="#top" className={s.brand} />
            <button className={s.burger} aria-label="Close menu" onClick={close}><X size={23} aria-hidden="true" /></button>
          </header>
          <nav aria-label="Mobile" onClick={event => { if (event.target.closest("a")) close(); }}>
            <a href="#product">Product</a>
            {links.map(([name, href]) => <a key={href} href={href}>{name}</a>)}
            <a href={DOCS} target="_blank" rel="noreferrer">Docs</a>
            <a href={REPOSITORY} target="_blank" rel="noreferrer">GitHub</a>
          </nav>
          <footer>
            {!user && <Link href="/login" className={s.outline}>Sign in</Link>}
            <StartLink />
          </footer>
        </div>
      </dialog>
    </header>
  );
}
