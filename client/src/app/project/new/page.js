import { Suspense } from "react";
import NewProject from "./NewProject";

export const metadata = { title: "New project · Seefold" };

export default function Page() {
  return <Suspense><NewProject /></Suspense>;
}
