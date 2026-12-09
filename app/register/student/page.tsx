import { AuthForm } from "@/components/auth-form";

export default async function RegisterStudentPage({
  searchParams,
}: {
  searchParams: Promise<{ invite?: string }>;
}) {
  const { invite } = await searchParams;
  return <main className="auth-page"><AuthForm mode="student" initialInviteCode={invite} /></main>;
}
