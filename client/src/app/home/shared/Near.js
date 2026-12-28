"use client";

import { Component, useEffect, useRef, useState } from "react";
import s from "../home.module.css";

class Boundary extends Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed
      ? <p role="alert" className={s.pending}><span>This preview could not load. <button onClick={() => location.reload()}><u>Reload the page</u></button></span></p>
      : this.props.children;
  }
}

// Mounts children shortly before they scroll into view. The caller's class
// reserves their space, so nothing on the page moves when they arrive.
export default function Near({ children, className, margin = "700px" }) {
  const root = useRef(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) { setNear(true); observer.disconnect(); }
    }, { rootMargin: margin });
    observer.observe(root.current);
    return () => observer.disconnect();
  }, [margin]);
  return <div ref={root} className={className}><Boundary>{near ? children : <Pending />}</Boundary></div>;
}

export function Pending() {
  return <div className={s.pending} role="status">Loading preview</div>;
}
