import AuthForm from "@/components/AuthForm";
import { workspaceDestination } from "@/lib/destination";

export const metadata = { title: "Create account · NebulaML", referrer: "no-referrer" };

export default async function RegisterPage({ searchParams }) {
  return <AuthForm signup destination={workspaceDestination((await searchParams).next)} />;
}
