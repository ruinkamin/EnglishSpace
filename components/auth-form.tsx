"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { LanguageSelector, useI18n } from "@/components/locale-provider";
import { translateActionText } from "@/lib/i18n/action-text";
import {
  passwordResetAction,
  signInAction,
  signUpStudentAction,
  signUpTutorAction,
  updatePasswordAction,
  type ActionResult,
} from "@/app/actions/auth";

type AuthMode = "login" | "tutor" | "student" | "forgot" | "reset";

const headings: Record<AuthMode, { title: string; subtitle: string }> = {
  login: { title: "auth.login.title", subtitle: "auth.login.subtitle" },
  tutor: { title: "auth.tutor.title", subtitle: "auth.tutor.subtitle" },
  student: { title: "auth.student.title", subtitle: "auth.student.subtitle" },
  forgot: { title: "auth.forgot.title", subtitle: "auth.forgot.subtitle" },
  reset: { title: "auth.reset.title", subtitle: "auth.reset.subtitle" },
};

export function AuthForm({
  mode,
  initialInviteCode = "",
}: {
  mode: AuthMode;
  initialInviteCode?: string;
}) {
  const router = useRouter();
  const { locale, t } = useI18n();
  const [result, setResult] = useState<ActionResult | null>(null);
  const [pending, setPending] = useState(false);
  const heading = headings[mode];

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setResult(null);

    const formData = new FormData(event.currentTarget);
    const action = {
      login: signInAction,
      tutor: signUpTutorAction,
      student: signUpStudentAction,
      forgot: passwordResetAction,
      reset: updatePasswordAction,
    }[mode];
    const actionResult = await action(formData);
    setResult(actionResult);
    setPending(false);

    if (actionResult.ok && (
      mode === "login" ||
      mode === "reset" ||
      ((mode === "tutor" || mode === "student") && actionResult.data?.session === "true")
    )) {
      router.push("/dashboard");
      router.refresh();
    }
  }

  return (
    <section className="auth-card">
      <Link className="brand auth-brand" href="/">
        <span className="brand-mark">e</span>
        <span>English Space</span>
      </Link>
      <div className="auth-language"><LanguageSelector /></div>
      <p className="eyebrow">{t("auth.eyebrow")}</p>
      <h1>{t(heading.title)}</h1>
      <p className="auth-subtitle">{t(heading.subtitle)}</p>

      <form className="auth-form" onSubmit={submit}>
        {(mode === "tutor" || mode === "student") && (
          <label>
            {t("auth.name")}
            <input name="full_name" autoComplete="name" required maxLength={160} />
          </label>
        )}
        {mode === "student" && (
          <label>
            {t("auth.inviteCode")}
            <input name="invite_code" required autoComplete="off" defaultValue={initialInviteCode} />
          </label>
        )}
        {mode !== "reset" && (
          <label>
            {t("auth.email")}
            <input name="email" type="email" autoComplete="email" required />
          </label>
        )}
        {mode !== "forgot" && (
          <label>
            {mode === "reset" ? t("auth.newPassword") : t("auth.password")}
            <input
              name="password"
              type="password"
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              minLength={8}
              required
            />
          </label>
        )}
        {mode === "login" && (
          <div className="auth-inline-link">
            <Link href="/forgot-password">{t("auth.forgotLink")}</Link>
          </div>
        )}
        <button className="primary-button auth-submit" disabled={pending}>
          {pending ? t("auth.wait") : mode === "login" ? t("auth.signIn") : mode === "forgot" ? t("auth.sendLink") : mode === "reset" ? t("auth.savePassword") : t("auth.createAccount")}
        </button>
      </form>

      {result && (
        <p className={result.ok ? "form-feedback success" : "form-feedback error"} role="status">
          {translateActionText(locale, result.ok ? result.message ?? "" : result.error)}
        </p>
      )}

      <div className="auth-footer">
        {mode === "login" ? (
          <>
            <span>{t("auth.tutorPrompt")}</span> <Link href="/register">{t("auth.createWorkspaceLink")}</Link>
            <br />
            <span>{t("auth.studentPrompt")}</span> <Link href="/register/student">{t("auth.enterInvite")}</Link>
          </>
        ) : mode === "forgot" || mode === "reset" ? (
          <Link href="/login">{t("auth.backToSignIn")}</Link>
        ) : (
          <>
            {t("auth.alreadyAccount")} <Link href="/login">{t("auth.signIn")}</Link>
          </>
        )}
      </div>
    </section>
  );
}
