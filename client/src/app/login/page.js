import AuthForm from "@/components/AuthForm";
import { workspaceDestination } from "@/lib/destination";

export const metadata = { title: "Sign in · Seefold", referrer: "no-referrer" };

export default async function LoginPage({ searchParams }) {
  return <AuthForm destination={workspaceDestination((await searchParams).next)} />;
}
