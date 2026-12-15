"use server";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

export type ActionResult =
  | { ok: true; message?: string; data?: Record<string, string>; warning?: string }
  | { ok: false; error: string };

function required(value: FormDataEntryValue | null, label: string) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`Заполните поле «${label}».`);
  }
  return value.trim();
}

function actionError(error: unknown): ActionResult {
  return {
    ok: false,
    error: error instanceof Error ? error.message : "Не удалось выполнить запрос.",
  };
}

async function requestOrigin(): Promise<string | null> {
  const requestHeaders = await headers();
  const host = requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host");
  if (!host || !/^[a-zA-Z0-9.-]+(:\d+)?$/.test(host)) {
    return null;
  }
  const isLocal = host.startsWith("localhost") || host.startsWith("127.");
  const proto = requestHeaders.get("x-forwarded-proto") ?? (isLocal ? "http" : "https");
  return `${proto}://${host}`;
}

async function authCallbackUrl(next?: string) {
  // Prefer the origin the user actually registered on, so production emails
  // never fall back to localhost when NEXT_PUBLIC_SITE_URL is unset there.
  const origin =
    (await requestOrigin()) ??
    process.env.NEXT_PUBLIC_SITE_URL ??
    "http://localhost:3000";
  const url = new URL("/auth/callback", origin);
  if (next) {
    url.searchParams.set("next", next);
  }
  return url.toString();
}

export async function signInAction(formData: FormData): Promise<ActionResult> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return { ok: false, error: "Сначала настройте подключение к Supabase." };
  }

  try {
    const email = required(formData.get("email"), "Электронная почта");
    const password = required(formData.get("password"), "Пароль");
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      return actionError(error);
    }
    return { ok: true };
  } catch (error) {
    return actionError(error);
  }
}

export async function signUpTutorAction(formData: FormData): Promise<ActionResult> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return { ok: false, error: "Сначала настройте подключение к Supabase." };
  }

  try {
    const fullName = required(formData.get("full_name"), "Имя");
    const email = required(formData.get("email"), "Электронная почта");
    const password = required(formData.get("password"), "Пароль");
    if (password.length < 8) {
      throw new Error("Пароль должен содержать не менее 8 символов.");
    }

    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        emailRedirectTo: await authCallbackUrl(),
        data: { full_name: fullName, workspace_name: "English Space", role: "tutor" },
      },
    });

    if (error) {
      return actionError(error);
    }
    return {
      ok: true,
      message: data.session
        ? "Аккаунт создан. Сейчас откроется ваше пространство."
        : "Аккаунт создан. Подтвердите электронную почту по ссылке из письма.",
      data: { session: data.session ? "true" : "false" },
    };
  } catch (error) {
    return actionError(error);
  }
}

export async function signUpStudentAction(formData: FormData): Promise<ActionResult> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return { ok: false, error: "Сначала настройте подключение к Supabase." };
  }

  try {
    const fullName = required(formData.get("full_name"), "Имя");
    const email = required(formData.get("email"), "Электронная почта");
    const password = required(formData.get("password"), "Пароль");
    const inviteCode = required(formData.get("invite_code"), "Код приглашения");
    if (password.length < 8) {
      throw new Error("Пароль должен содержать не менее 8 символов.");
    }

    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        emailRedirectTo: await authCallbackUrl(),
        data: { full_name: fullName, role: "student", invite_code: inviteCode },
      },
    });

    if (error) {
      return actionError(error);
    }
    return {
      ok: true,
      message: data.session
        ? "Аккаунт ученика создан."
        : "Аккаунт создан. Подтвердите электронную почту по ссылке из письма.",
      data: { session: data.session ? "true" : "false" },
    };
  } catch (error) {
    return actionError(error);
  }
}

export async function passwordResetAction(formData: FormData): Promise<ActionResult> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return { ok: false, error: "Сначала настройте подключение к Supabase." };
  }

  try {
    const email = required(formData.get("email"), "Электронная почта");
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: await authCallbackUrl("/reset-password"),
    });
    if (error) {
      return actionError(error);
    }
    return { ok: true, message: "Если адрес зарегистрирован, письмо для сброса пароля отправлено." };
  } catch (error) {
    return actionError(error);
  }
}

export async function updatePasswordAction(formData: FormData): Promise<ActionResult> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return { ok: false, error: "Сначала настройте подключение к Supabase." };
  }

  try {
    const password = required(formData.get("password"), "Новый пароль");
    if (password.length < 8) {
      throw new Error("Пароль должен содержать не менее 8 символов.");
    }
    const { error } = await supabase.auth.updateUser({ password });
    if (error) {
      return actionError(error);
    }
    return { ok: true, message: "Пароль обновлён." };
  } catch (error) {
    return actionError(error);
  }
}

export async function signOutAction() {
  const supabase = await createSupabaseServerClient();
  if (supabase) {
    const { error } = await supabase.auth.signOut();
    if (error) {
      throw error;
    }
  }
  redirect("/login");
}

/** Resends the signup confirmation email with a production redirect. Never creates accounts. */
export async function resendConfirmationAction(formData: FormData): Promise<ActionResult> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return { ok: false, error: "Сначала настройте подключение к Supabase." };
  }
  try {
    const email = required(formData.get("email"), "Электронная почта ").toLowerCase();
    const { error } = await supabase.auth.resend({
      type: "signup",
      email,
      options: { emailRedirectTo: await authCallbackUrl() },
    });
    if (error) {
      // Supabase reports already-confirmed accounts distinctly; surface a friendly state.
      if (/already.*confirm|confirmed/i.test(error.message)) {
        return { ok: false, error: "Этот адрес электронной почты уже подтверждён. Попробуйте войти." };
      }
      return actionError(error);
    }
    return { ok: true, message: "Письмо с подтверждением отправлено. Проверьте входящие и папку «Спам»." };
  } catch (error) {
    return actionError(error);
  }
}
