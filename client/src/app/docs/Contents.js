"use client";

import { ChevronDown } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { groups } from "./sections";

const topics = groups.flatMap(group => group.topics);

function List({ current }) {
  return groups.map(({ title, topics }) => (
    <div key={title} className="mb-6 last:mb-0">
      <p className="mb-1 text-sm text-muted-foreground">{title}</p>
      <ul>
        {topics.map(([id, name]) => (
          <li key={id}>
            <a href={"#" + id} aria-current={current === id ? "location" : undefined}
              className={cn("-ml-4 flex min-h-11 items-center border-l-2 border-transparent pl-3.5 text-[15px] hover:text-primary lg:min-h-8", current === id && "border-primary font-medium text-primary")}>{name}</a>
          </li>
        ))}
      </ul>
    </div>
  ));
}

/** The contents list: beside the page on laptops, a menu under the header on smaller screens. */
export default function Contents() {
  const [current, setCurrent] = useState(topics[0][0]);
  const menu = useRef(null);

  useLayoutEffect(() => { // stops listening before the page and the ref are removed
    function track() {
      const end = scrollY + innerHeight >= document.documentElement.scrollHeight - 2;
      // The end of the page can be too short to scroll the last topics up to the line.
      const line = end ? innerHeight : 180;
      setCurrent((topics.findLast(([id]) => document.getElementById(id)?.getBoundingClientRect().top < line) || topics[0])[0]);
    }
    function outside(event) {
      if (!menu.current.contains(event.target)) menu.current.open = false;
    }
    track();
    addEventListener("scroll", track, { passive: true });
    addEventListener("resize", track);
    document.addEventListener("pointerdown", outside);
    return () => {
      removeEventListener("scroll", track);
      removeEventListener("resize", track);
      document.removeEventListener("pointerdown", outside);
    };
  }, []);

  return (
    <>
      <nav aria-label="Contents" className="sticky top-[68px] hidden max-h-[calc(100dvh-68px)] self-start overflow-y-auto py-8 pl-4 [scrollbar-width:thin] lg:block">
        <List current={current} />
      </nav>
      <details ref={menu} className="group sticky top-[68px] z-10 -mx-[clamp(20px,5.4vw,80px)] border-y bg-white lg:hidden"
        onKeyDown={event => { if (event.key === "Escape" && menu.current.open) { menu.current.open = false; menu.current.querySelector("summary").focus(); } }}>
        <summary className="flex min-h-[52px] cursor-pointer list-none items-center justify-between gap-4 px-[clamp(20px,5.4vw,80px)] font-medium !-outline-offset-2 [&::-webkit-details-marker]:hidden">
          <span><span className="sr-only">Contents. Now at </span>{topics.find(([id]) => id === current)[1]}</span>
          <ChevronDown size={18} aria-hidden="true" className="transition-transform group-open:rotate-180" />
        </summary>
        <nav aria-label="Contents" className="absolute inset-x-0 top-full grid max-h-[calc(100dvh-124px)] gap-x-10 overflow-y-auto border-b bg-white py-6 pl-[calc(clamp(20px,5.4vw,80px)+16px)] pr-[clamp(20px,5.4vw,80px)] sm:grid-cols-2"
          onClick={event => { if (event.target.closest("a")) menu.current.open = false; }}>
          <List current={current} />
        </nav>
      </details>
    </>
  );
}
