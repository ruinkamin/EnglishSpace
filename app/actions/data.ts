"use server";

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/app/actions/auth";
import {
  deleteGoogleLessonEvent,
  ensureGoogleTimeIsFree,
  getGoogleCalendarConnection,
  markGoogleCalendarSyncError,
  markGoogleCalendarSyncSuccess,
  setGoogleLessonEvent,
  syncGoogleLessonEvent,
} from "@/lib/google-calendar";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { normalizeCurrency } from "@/lib/currency";
import { connectIcalFeed, connectPreplyFeed, disconnectIcalFeed, disconnectPreplyFeed, getIcalBusyPeriods, isExternallyBusy } from "@/lib/ical";
import { parseGoogleCalendarLink } from "@/lib/google-embed";
import { getWorkspaceContext, requireTutor } from "@/lib/workspace";
import { notifyTutorTelegram, siteUrl, type TelegramKeyboard } from "@/lib/telegram";

function text(data: FormData, key: string, label: string, maxLength = 1000) {
  const value = data.get(key);
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`Заполните поле «${label}».`);
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    throw new Error(`Поле «${label}» слишком длинное.`);
  }
  return trimmed;
}

function optionalText(data: FormData, key: string, maxLength = 1000) {
  const value = data.get(key);
  if (typeof value !== "string") {
    return "";
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    throw new Error("Слишком длинное значение.");
  }
  return trimmed;
}

function positiveNumber(data: FormData, key: string, label: string) {
  const value = Number(data.get(key));
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`Укажите корректное значение для поля «${label}».`);
  }
  return value;
}

function dateValue(data: FormData, key: string, label: string) {
  const value = text(data, key, label, 80);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Укажите корректную дату и время: «${label}».`);
  }
  return date.toISOString();
}

async function context() {
  const current = await getWorkspaceContext();
  if (!current) {
    throw new Error("Сессия истекла. Войдите в аккаунт снова.");
  }
  return current;
}

async function run(action: () => Promise<ActionResult>): Promise<ActionResult> {
  try {
    return await action();
  } catch (error) {
    const message = error instanceof Error
      ? error.message
      : (error && typeof error === "object" && "message" in error && typeof (error as { message?: unknown }).message === "string"
        ? (error as { message: string }).message
        : "Не удалось выполнить действие.");
    return { ok: false, error: message };
  }
}

type LessonCalendarData = {
  id: string;
  starts_at: string;
  ends_at: string;
  topic: string;
  google_event_id?: string | null;
  google_calendar_id?: string | null;
  students?: { full_name?: string; id?: string; student_code?: string | null } | null;
  student_id?: string | null;
};

async function syncLessonCalendar(current: Awaited<ReturnType<typeof context>>, lesson: LessonCalendarData) {
  try {
    const result = await syncGoogleLessonEvent(current, {
      id: lesson.id,
      starts_at: lesson.starts_at,
      ends_at: lesson.ends_at,
      topic: lesson.topic,
      student_name: lesson.students?.full_name ?? "",
      student_id: lesson.student_id ?? lesson.students?.id ?? "",
      student_code: lesson.students?.student_code ?? "",
    }, lesson.google_event_id, lesson.google_calendar_id);
    if (result.status === "read_only") {
      return "settings.google.warning.readOnlyLesson";
    }
    return undefined;
  } catch (error) {
    await markGoogleCalendarSyncError(current, error);
    return "settings.google.warning.notSynced";
  }
}

async function removeLessonCalendarEvent(
  current: Awaited<ReturnType<typeof context>>,
  lesson: Pick<LessonCalendarData, "id" | "google_event_id" | "google_calendar_id">,
) {
  if (!lesson.google_event_id) {
    return undefined;
  }
  try {
    await deleteGoogleLessonEvent(current, lesson.google_event_id, lesson.google_calendar_id);
    await setGoogleLessonEvent(current, lesson.id, null, null);
    await markGoogleCalendarSyncSuccess(current);
    return undefined;
  } catch (error) {
    await markGoogleCalendarSyncError(current, error);
    return "settings.google.warning.notSynced";
  }
}

export async function createStudentAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const fullName = text(data, "full_name", "Имя ученика", 160);
    const email = optionalText(data, "email", 254);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error("Проверьте адрес электронной почты.");
    }
    const englishLevel = text(data, "english_level", "Уровень английского", 20);
    const allowedLevels = ["Pre-A1", "A1", "A2", "B1", "B2", "C1", "C2"];
    if (!allowedLevels.includes(englishLevel)) {
      throw new Error("Выберите корректный уровень английского.");
    }

    const priceRaw = optionalText(data, "lesson_price", 30);
    const lessonPrice = priceRaw === "" ? null : Number(priceRaw);
    if (lessonPrice !== null && (!Number.isFinite(lessonPrice) || lessonPrice < 0)) {
      throw new Error("Укажите корректную стоимость занятия.");
    }
    const minutesRaw = optionalText(data, "lesson_minutes", 10);
    const lessonMinutes = minutesRaw === "" ? 60 : Number(minutesRaw);
    if (!Number.isInteger(lessonMinutes) || lessonMinutes < 15 || lessonMinutes > 240) {
      throw new Error("Длительность занятия — целое число от 15 до 240 минут.");
    }
    const perWeekRaw = optionalText(data, "lessons_per_week", 20);
    const lessonsPerWeek = perWeekRaw && ["1", "2", "3", "4"].includes(perWeekRaw) ? Number(perWeekRaw) : null;
    const row: Record<string, unknown> = {
      workspace_id: current.workspaceId,
      student_code: `STU-${randomUUID().slice(0, 8).toUpperCase()}`,
      full_name: fullName,
      email: email || null,
      english_level: englishLevel,
      learning_goals: optionalText(data, "learning_goals", 2000),
    };
    let { error } = await current.supabase.from("students")
      .insert({ ...row, lesson_price: lessonPrice, lesson_minutes: lessonMinutes, lessons_per_week: lessonsPerWeek })
      .select("id");
    if (error && /lesson_price|lesson_minutes|lessons_per_week/.test(error.message)) {
      ({ error } = await current.supabase.from("students").insert(row).select("id"));
    }
    if (error) {
      throw error;
    }
    revalidatePath("/dashboard/students");
    revalidatePath("/dashboard");
    return { ok: true, message: "Профиль ученика создан." };
  });
}

export async function issueStudentInviteAction(studentId: string): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const { data: student, error: studentError } = await current.supabase
      .from("students")
      .select("id, auth_user_id")
      .eq("id", studentId)
      .eq("workspace_id", current.workspaceId)
      .maybeSingle();
    if (studentError) {
      throw studentError;
    }
    if (!student || student.auth_user_id) {
      throw new Error("Ученик не найден или уже создал аккаунт.");
    }

    const code = randomBytes(32).toString("base64url");
    const { error } = await current.supabase.from("student_invites").insert({
      workspace_id: current.workspaceId,
      student_id: student.id,
      token_hash: createHash("sha256").update(code).digest("hex"),
      expires_at: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString(),
      created_by: current.user.id,
    });
    if (error) {
      throw error;
    }
    revalidatePath("/dashboard/students");
    return {
      ok: true,
      message: "Приглашение действительно 14 дней.",
      data: { inviteUrl: `/register/student?invite=${encodeURIComponent(code)}` },
    };
  });
}

export async function updateStudentStatusAction(
  studentId: string,
  status: "active" | "archived" | "inactive",
): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const { error } = await current.supabase
      .from("students")
      .update({ status, updated_at: new Date().toISOString() })
      .eq("id", studentId)
      .eq("workspace_id", current.workspaceId);
    if (error) {
      throw error;
    }
    revalidatePath("/dashboard/students");
    return { ok: true, message: status === "active" ? "Профиль восстановлен." : "Статус профиля обновлён." };
  });
}

export async function setStudentAiEnabledAction(
  studentId: string,
  enabled: boolean,
): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const { error } = await current.supabase.from("students")
      .update({ ai_enabled: enabled, updated_at: new Date().toISOString() })
      .eq("id", studentId)
      .eq("workspace_id", current.workspaceId);
    if (error) {
      throw error;
    }
    revalidatePath("/dashboard/students");
    return {
      ok: true,
      message: enabled ? "ИИ разрешён для этого ученика." : "ИИ отключён для этого ученика.",
    };
  });
}

export async function deleteStudentAction(studentId: string): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const { data: linkedLessons, error: lessonsError } = await current.supabase.from("lessons")
      .select("google_event_id, google_calendar_id")
      .eq("student_id", studentId)
      .eq("workspace_id", current.workspaceId)
      .not("google_event_id", "is", null);
    if (lessonsError) {
      throw lessonsError;
    }
    const connection = await getGoogleCalendarConnection(current);
    let warning: string | undefined;
    if (connection) {
      try {
        for (const lesson of linkedLessons ?? []) {
          await deleteGoogleLessonEvent(
            current,
            lesson.google_event_id,
            lesson.google_calendar_id,
          );
        }
      } catch (error) {
        await markGoogleCalendarSyncError(current, error);
        throw error;
      }
    } else if (linkedLessons?.length) {
      warning = "settings.google.warning.disconnectedEvents";
    }
    const { error } = await current.supabase.from("students")
      .delete().eq("id", studentId).eq("workspace_id", current.workspaceId);
    if (error) {
      throw error;
    }
    revalidatePath("/dashboard/students");
    return { ok: true, message: "Профиль и связанные данные удалены.", warning };
  });
}

export async function createLessonAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const studentId = text(data, "student_id", "Ученик", 80);
    const startsAt = dateValue(data, "starts_at", "Начало занятия");
    const endsAt = dateValue(data, "ends_at", "Окончание занятия");
    if (new Date(endsAt) <= new Date(startsAt)) {
      throw new Error("Время окончания должно быть позже времени начала.");
    }
    const { data: student, error: studentError } = await current.supabase.from("students")
      .select("id, full_name")
      .eq("id", studentId)
      .eq("workspace_id", current.workspaceId)
      .maybeSingle();
    if (studentError) {
      throw studentError;
    }
    if (!student) {
      throw new Error("Ученик не найден в вашем пространстве.");
    }
    const snapshot = await ensureGoogleTimeIsFree(current, startsAt, endsAt);
    if (await isExternallyBusy(current.workspaceId, startsAt, endsAt)) {
      throw new Error("Это время занято в вашем внешнем календаре Google (iCal).");
    }
    const { data: lessonId, error } = await createSupabaseAdminClient().rpc("server_create_lesson", {
      target_workspace: current.workspaceId,
      actor: current.user.id,
      target_student: studentId,
      target_start: startsAt,
      target_end: endsAt,
      target_topic: optionalText(data, "topic", 300),
      target_meeting_url: optionalText(data, "meeting_url", 1000) || null,
      expected_tutor: snapshot?.tutorId ?? null,
      expected_updated_at: snapshot?.updatedAt ?? null,
    });
    if (error) {
      throw error;
    }
    const warning = await syncLessonCalendar(current, {
      id: lessonId,
      starts_at: startsAt,
      ends_at: endsAt,
      topic: optionalText(data, "topic", 300),
      students: { full_name: student.full_name },
    });
    revalidatePath("/dashboard/calendar");
    revalidatePath("/dashboard/lessons");
    revalidatePath("/dashboard");
    return { ok: true, message: "Занятие добавлено в календарь.", warning };
  });
}

export async function createBookingAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    if (current.role !== "student") {
      throw new Error("Запросить занятие может только ученик.");
    }
    const startsAt = dateValue(data, "starts_at", "Дата и время");
    let { data: student, error: studentError } = await current.supabase
      .from("students").select("id, lesson_minutes").eq("auth_user_id", current.user.id)
      .eq("workspace_id", current.workspaceId).maybeSingle();
    if (studentError) {
      // lesson_minutes exists only after migration 005; retry with base columns.
      ({ data: student, error: studentError } = await current.supabase
        .from("students").select("id").eq("auth_user_id", current.user.id)
        .eq("workspace_id", current.workspaceId).maybeSingle());
    }
    if (studentError) {
      throw studentError;
    }
    if (!student) {
      throw new Error("Профиль ученика не найден.");
    }
    const { data: settings, error: settingsError } = await current.supabase
      .from("workspace_settings").select("lesson_minutes")
      .eq("workspace_id", current.workspaceId).maybeSingle();
    if (settingsError) {
      throw settingsError;
    }
    if (!settings) {
      throw new Error("Настройки занятия не найдены.");
    }
    const durationRaw = optionalText(data, "duration_minutes", 10);
    const chosenMinutes = durationRaw === "" ? null : Number(durationRaw);
    if (chosenMinutes !== null && ![30, 60, 90, 120].includes(chosenMinutes)) {
      throw new Error("Длительность занятия должна быть 30, 60, 90 или 120 минут.");
    }
    const minutes = chosenMinutes ?? (student as { lesson_minutes?: number | null }).lesson_minutes ?? settings.lesson_minutes ?? 60;
    const overlapChecks = await Promise.all([
      current.supabase.from("lessons").select("id").eq("workspace_id", current.workspaceId)
        .eq("status", "confirmed").lt("starts_at", new Date(new Date(startsAt).getTime() + minutes * 60_000).toISOString()).gt("ends_at", startsAt).limit(1),
      current.supabase.from("bookings").select("id").eq("workspace_id", current.workspaceId)
        .in("status", ["pending", "confirmed"]).lt("starts_at", new Date(new Date(startsAt).getTime() + minutes * 60_000).toISOString()).gt("ends_at", startsAt).limit(1),
      current.supabase.from("blocked_periods").select("id").eq("workspace_id", current.workspaceId)
        .lt("starts_at", new Date(new Date(startsAt).getTime() + minutes * 60_000).toISOString()).gt("ends_at", startsAt).limit(1),
    ]);
    if (overlapChecks.some((check) => (check.data?.length ?? 0) > 0)) {
      throw new Error("Это время уже занято. Выберите другой интервал.");
    }
    const endsAt = new Date(new Date(startsAt).getTime() + minutes * 60_000).toISOString();
    const snapshot = await ensureGoogleTimeIsFree(current, startsAt, endsAt);
    if (await isExternallyBusy(current.workspaceId, startsAt, endsAt)) {
      throw new Error("Это время занято в вашем внешнем календаре Google (iCal).");
    }
    const { error } = await createSupabaseAdminClient().rpc("server_create_booking", {
      target_workspace: current.workspaceId,
      actor: current.user.id,
      target_start: startsAt,
      target_end: endsAt,
      target_message: optionalText(data, "message", 1000),
      expected_tutor: snapshot?.tutorId ?? null,
      expected_updated_at: snapshot?.updatedAt ?? null,
    });
    if (error) {
      if (/booking duration/i.test(error.message ?? "")) {
        throw new Error("Выбранная длительность занятия недоступна. Попробуйте 30, 60, 90 или 120 минут ещё раз.");
      }
      if (/overlap|exclusion|conflicting/i.test(error.message ?? "")) {
        throw new Error("Это время только что заняли. Выберите другой интервал.");
      }
      throw new Error(`Не удалось создать бронирование: ${error.message ?? "ошибка базы данных"}`);
    }
    const { data: pendingRows } = await current.supabase.from("bookings")
      .select("id").eq("workspace_id", current.workspaceId).eq("student_id", student.id)
      .eq("status", "pending").eq("starts_at", startsAt).limit(1);
    const pendingBooking = pendingRows?.[0] ?? null;
    const openBookings: TelegramKeyboard[number] = [{ text: "Open in English Space", url: `${siteUrl()}/dashboard/bookings` }];
    void notifyTelegram(
      current.workspaceId,
      `New lesson request — ${startsAt}.`,
      pendingBooking
        ? [[{ text: "Confirm", callback_data: `bk:approve:${pendingBooking.id}` }, { text: "Reject", callback_data: `bk:reject:${pendingBooking.id}` }], openBookings]
        : [openBookings],
    );
    revalidatePath("/dashboard/bookings");
    revalidatePath("/dashboard");
    return { ok: true, message: "Запрос отправлен преподавателю." };
  });
}

export async function reviewBookingAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const id = text(data, "id", "Заявка", 80);
    const decision = text(data, "decision", "Решение", 20);
    let warning: string | undefined;
    if (decision === "approve") {
      const { data: booking, error: bookingError } = await current.supabase.from("bookings")
        .select("id, starts_at, ends_at, students(id, full_name, student_code)")
        .eq("id", id)
        .eq("workspace_id", current.workspaceId)
        .eq("status", "pending")
        .maybeSingle();
      if (bookingError) {
        throw bookingError;
      }
      if (!booking) {
        throw new Error("Заявка не найдена или уже обработана.");
      }
      const snapshot = await ensureGoogleTimeIsFree(current, booking.starts_at, booking.ends_at);
    if (await isExternallyBusy(current.workspaceId, booking.starts_at, booking.ends_at)) {
      throw new Error("Это время занято в вашем внешнем календаре Google (iCal).");
    }
      const { error } = await createSupabaseAdminClient().rpc("server_review_booking", {
        target_workspace: current.workspaceId, actor: current.user.id, target_booking: id,
        decision, target_message: "", expected_tutor: snapshot?.tutorId ?? null,
        expected_updated_at: snapshot?.updatedAt ?? null,
      });
      if (error) {
        throw error;
      }
      const { data: lesson, error: lessonError } = await current.supabase.from("lessons")
        .select("id, starts_at, ends_at, topic, students(id, full_name, student_code)")
        .eq("booking_id", id)
        .eq("workspace_id", current.workspaceId)
        .maybeSingle();
      if (lessonError) {
        throw lessonError;
      }
      if (!lesson) {
        throw new Error("Подтверждённое занятие не найдено.");
      }
      warning = await syncLessonCalendar(current, lesson as LessonCalendarData);
    } else if (decision === "reject") {
      const { error } = await createSupabaseAdminClient().rpc("server_review_booking", {
        target_workspace: current.workspaceId, actor: current.user.id, target_booking: id,
        decision, target_message: optionalText(data, "message", 1000),
        expected_tutor: null, expected_updated_at: null,
      });
      if (error) {
        throw error;
      }
    } else {
      throw new Error("Неизвестное решение по заявке.");
    }
    revalidatePath("/dashboard/bookings");
    revalidatePath("/dashboard/calendar");
    revalidatePath("/dashboard");
    return { ok: true, message: decision === "approve" ? "Занятие подтверждено и добавлено в календарь." : "Заявка отклонена.", warning };
  });
}

export async function requestLessonCancellationAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    const lessonId = text(data, "lesson_id", "Занятие", 80);
    const reason = optionalText(data, "reason", 1000);
    let warning: string | undefined;
    if (current.role === "tutor") {
      const { data: lesson, error: lessonError } = await current.supabase.from("lessons")
        .select("id, google_event_id, google_calendar_id")
        .eq("id", lessonId)
        .eq("workspace_id", current.workspaceId)
        .maybeSingle();
      if (lessonError) {
        throw lessonError;
      }
      if (!lesson) {
        throw new Error("Занятие не найдено в вашем пространстве.");
      }
      const { error } = await createSupabaseAdminClient().rpc("server_change_lesson", {
        target_workspace: current.workspaceId, actor: current.user.id,
        target_lesson: lessonId, operation: "cancel",
      });
      if (error) {
        throw error;
      }
      warning = await removeLessonCalendarEvent(current, lesson);
    } else {
      const { data: student, error: studentError } = await current.supabase.from("students")
        .select("id").eq("auth_user_id", current.user.id)
        .eq("workspace_id", current.workspaceId).maybeSingle();
      if (studentError) {
        throw studentError;
      }
      if (!student) {
        throw new Error("Профиль ученика не найден.");
      }
      const { error } = await current.supabase.from("cancellation_requests").insert({
        workspace_id: current.workspaceId,
        lesson_id: lessonId,
        student_id: student.id,
        reason,
      });
      if (error) {
        throw error;
      }
    }
    if (current.role === "student") {
      void notifyTelegram(current.workspaceId, "A student requested a lesson cancellation. Open English Space to review it.", [[{ text: "Open in English Space", url: `${siteUrl()}/dashboard/calendar` }]]);
    }
    revalidatePath("/dashboard/calendar");
    revalidatePath("/dashboard/lessons");
    return {
      ok: true,
      message: current.role === "tutor" ? "Занятие отменено." : "Запрос на отмену отправлен преподавателю.",
      warning,
    };
  });
}

export async function rescheduleLessonAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const lessonId = text(data, "lesson_id", "Занятие", 80);
    const startsAt = dateValue(data, "starts_at", "Новое начало");
    const endsAt = dateValue(data, "ends_at", "Новое окончание");
    if (new Date(endsAt) <= new Date(startsAt)) {
      throw new Error("Окончание должно быть позже начала.");
    }
    const { data: lesson, error: lessonError } = await current.supabase.from("lessons")
      .select("id, starts_at, ends_at, topic, google_event_id, google_calendar_id, students(id, full_name, student_code)")
      .eq("id", lessonId)
      .eq("workspace_id", current.workspaceId)
      .eq("status", "confirmed")
      .maybeSingle();
    if (lessonError) {
      throw lessonError;
    }
    if (!lesson) {
      throw new Error("Занятие не найдено в вашем пространстве.");
    }
    const connection = await getGoogleCalendarConnection(current);
    const ignoredEventId = connection?.selected_calendar_id === lesson.google_calendar_id
      ? lesson.google_event_id
      : null;
    const snapshot = await ensureGoogleTimeIsFree(current, startsAt, endsAt, ignoredEventId);
    if (await isExternallyBusy(current.workspaceId, startsAt, endsAt)) {
      throw new Error("Это время занято в вашем внешнем календаре Google (iCal).");
    }
    const { error } = await createSupabaseAdminClient().rpc("server_change_lesson", {
      target_workspace: current.workspaceId,
      actor: current.user.id,
      target_lesson: lessonId,
      operation: "reschedule",
      target_start: startsAt,
      target_end: endsAt,
      expected_tutor: snapshot?.tutorId ?? null,
      expected_updated_at: snapshot?.updatedAt ?? null,
    });
    if (error) {
      throw error;
    }
    const warning = await syncLessonCalendar(current, {
      ...lesson,
      starts_at: startsAt,
      ends_at: endsAt,
    } as LessonCalendarData);
    void notifyTelegram(current.workspaceId, `Lesson rescheduled to ${startsAt}.`, [[{ text: "Open in English Space", url: `${siteUrl()}/dashboard/calendar` }]]);
    revalidatePath("/dashboard/calendar");
    revalidatePath("/dashboard/lessons");
    return { ok: true, message: "Занятие перенесено.", warning };
  });
}

export async function reviewCancellationRequestAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const requestId = text(data, "request_id", "Запрос", 80);
    const decision = text(data, "decision", "Решение", 20);
    if (decision !== "approved" && decision !== "rejected") {
      throw new Error("Недопустимое решение.");
    }
    let lessonToDelete: LessonCalendarData | null = null;
    if (decision === "approved") {
      const { data: cancellation, error: cancellationError } = await current.supabase
        .from("cancellation_requests")
        .select("lesson_id")
        .eq("id", requestId)
        .eq("workspace_id", current.workspaceId)
        .eq("status", "pending")
        .maybeSingle();
      if (cancellationError) {
        throw cancellationError;
      }
      if (!cancellation) {
        throw new Error("Запрос на отмену не найден или уже обработан.");
      }
      const { data: lesson, error: lessonError } = await current.supabase.from("lessons")
        .select("id, starts_at, ends_at, topic, google_event_id, google_calendar_id")
        .eq("id", cancellation.lesson_id)
        .eq("workspace_id", current.workspaceId)
        .maybeSingle();
      if (lessonError) {
        throw lessonError;
      }
      if (!lesson) {
        throw new Error("Занятие не найдено в вашем пространстве.");
      }
      lessonToDelete = lesson;
    }
    const { error } = await createSupabaseAdminClient().rpc("server_resolve_cancellation", {
      target_workspace: current.workspaceId,
      actor: current.user.id,
      target_request: requestId,
      decision,
    });
    if (error) {
      throw error;
    }
    const warning = lessonToDelete
      ? await removeLessonCalendarEvent(current, lessonToDelete)
      : undefined;
    revalidatePath("/dashboard/bookings");
    revalidatePath("/dashboard/calendar");
    revalidatePath("/dashboard/lessons");
    return {
      ok: true,
      message: decision === "approved" ? "Занятие отменено." : "Запрос на отмену отклонён.",
      warning,
    };
  });
}

export async function markAttendanceAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const lessonId = text(data, "lesson_id", "Занятие", 80);
    const status = text(data, "status", "Статус посещаемости", 40);
    const { error } = await current.supabase.rpc("mark_lesson_attendance", {
      target_lesson: lessonId,
      attendance_status: status,
      attendance_note: optionalText(data, "note", 1000),
    });
    if (error) {
      throw error;
    }
    revalidatePath("/dashboard/lessons");
    revalidatePath("/dashboard");
    return { ok: true, message: "Посещаемость сохранена." };
  });
}


// Best-effort workspace notification with a localized translation key.
// Failures (e.g. RLS for student senders) never break the main action.
async function notifyBestEffort(
  current: Awaited<ReturnType<typeof context>>,
  recipientId: string | null | undefined,
  key: string,
  title: string,
  body: string,
  params: Record<string, string> = {},
) {
  if (!recipientId) return;
  await current.supabase.from("notifications").insert({
    workspace_id: current.workspaceId,
    recipient_id: recipientId,
    title,
    body,
    kind: key,
    translation_key: key,
    translation_params: params,
  });
}

async function notifyTelegram(workspaceId: string, textBody: string, keyboard?: TelegramKeyboard) {
  try {
    await notifyTutorTelegram(workspaceId, textBody, keyboard);
  } catch {
    // Telegram notifications are optional.
  }
}

function normalizeVocabTerm(term: string): string {
  return term.trim().toLowerCase().replace(/\s+/g, " ");
}

async function existingVocabTerms(
  current: Awaited<ReturnType<typeof context>>,
  studentId: string,
) {
  const { data, error } = await current.supabase.from("vocabulary")
    .select("term").eq("workspace_id", current.workspaceId).eq("student_id", studentId);
  if (error) throw error;
  return new Set((data ?? []).map((row) => normalizeVocabTerm(String(row.term ?? ""))));
}

export async function createHomeworkAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const studentId = text(data, "student_id", "Ученик", 80);
    const title = text(data, "title", "Название задания", 180);
    const instructions = optionalText(data, "instructions", 5000);
    const dueValue = optionalText(data, "due_at", 80);
    const libraryItemId = optionalText(data, "library_item_id", 80);
    const pageRef = optionalText(data, "page_ref", 300);
    const baseRow = {
      workspace_id: current.workspaceId,
      student_id: studentId,
      title,
      instructions,
      due_at: dueValue ? new Date(dueValue).toISOString() : null,
      created_by: current.user.id,
    };
    let { error } = await current.supabase.from("homework").insert({
      ...baseRow,
      library_item_id: libraryItemId || null,
      page_ref: pageRef,
    });
    if (error && /library_item_id|page_ref/.test(error.message)) {
      ({ error } = await current.supabase.from("homework").insert(baseRow));
    }
    if (error) {
      throw error;
    }
    const { data: studentRow } = await current.supabase.from("students")
      .select("auth_user_id").eq("id", studentId).eq("workspace_id", current.workspaceId).maybeSingle();
    await notifyBestEffort(current, studentRow?.auth_user_id, "notification.homework.assigned", "New homework", `Your tutor assigned: ${title}`, { homework_title: title });
    revalidatePath("/dashboard/homework");
    revalidatePath("/dashboard");
    return { ok: true, message: "Домашнее задание назначено." };
  });
}

export async function submitHomeworkAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    if (current.role !== "student") {
      throw new Error("Отправить ответ может только ученик.");
    }
    const homeworkId = text(data, "homework_id", "Задание", 80);
    const answer = text(data, "answer_text", "Ответ", 10_000);
    const { error } = await current.supabase.rpc("submit_homework", {
      target_homework: homeworkId,
      answer,
    });
    if (error) {
      throw error;
    }
    const { data: member } = await current.supabase.from("workspace_members")
      .select("user_id").eq("workspace_id", current.workspaceId).eq("role", "tutor").limit(1).maybeSingle();
    await notifyBestEffort(current, member?.user_id, "notification.homework.submitted", "Homework submitted", "A student submitted an assignment.");
    void notifyTelegram(current.workspaceId, "Homework submitted by a student. Open English Space to review it.", [[{ text: "Open in English Space", url: `${siteUrl()}/dashboard/homework` }]]);
    revalidatePath("/dashboard/homework");
    revalidatePath("/dashboard");
    return { ok: true, message: "Ответ отправлен преподавателю." };
  });
}

export async function reviewHomeworkSubmissionAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const id = text(data, "submission_id", "Ответ", 80);
    const feedback = text(data, "feedback", "Комментарий", 5000);
    const { error } = await current.supabase.rpc("review_homework_submission", {
      target_submission: id,
      response_feedback: feedback,
    });
    if (error) {
      throw error;
    }
    const { data: submission } = await current.supabase.from("homework_submissions")
      .select("homework_id, homework:homework_id(student_id)").eq("id", id).maybeSingle();
    const studentIdOfSub = (submission?.homework as { student_id?: string } | null)?.student_id;
    if (studentIdOfSub) {
      const { data: studentRow } = await current.supabase.from("students")
        .select("auth_user_id").eq("id", studentIdOfSub).maybeSingle();
      await notifyBestEffort(current, studentRow?.auth_user_id, "notification.homework.reviewed", "Homework reviewed", "Your tutor left feedback on your answer.");
    }
    revalidatePath("/dashboard/homework");
    return { ok: true, message: "Ответ проверен, комментарий сохранён." };
  });
}

export async function addVocabularyAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const studentId = text(data, "student_id", "Ученик", 80);
    const term = text(data, "term", "Слово или выражение", 120);
    const known = await existingVocabTerms(current, studentId);
    if (known.has(normalizeVocabTerm(term))) {
      throw new Error("Это слово уже есть в словаре ученика.");
    }
    const { error } = await current.supabase.from("vocabulary").insert({
      workspace_id: current.workspaceId,
      student_id: studentId,
      term,
      translation: optionalText(data, "translation", 500),
      example: optionalText(data, "example", 1000),
      category: optionalText(data, "category", 80),
      approved_by: current.user.id,
    });
    if (error) {
      throw error;
    }
    revalidatePath("/dashboard/vocabulary");
    return { ok: true, message: "Слово добавлено в словарь ученика." };
  });
}

export async function toggleVocabularyAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    if (current.role !== "student") {
      throw new Error("Изменить статус слов может только ученик.");
    }
    const id = text(data, "id", "Слово", 80);
    const learned = data.get("learned") === "true";
    const { error } = await current.supabase.from("vocabulary").update({ learned })
      .eq("id", id).eq("workspace_id", current.workspaceId);
    if (error) {
      throw error;
    }
    revalidatePath("/dashboard/vocabulary");
    return { ok: true, message: learned ? "Слово отмечено как изученное." : "Слово возвращено на повторение." };
  });
}

export async function createPaymentAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const { data: wsSettings } = await current.supabase.from("workspace_settings")
      .select("currency").eq("workspace_id", current.workspaceId).maybeSingle();
    const wsCurrency = normalizeCurrency(wsSettings?.currency);
    const { error } = await current.supabase.from("payments").insert({
      workspace_id: current.workspaceId,
      student_id: text(data, "student_id", "Ученик", 80),
      amount: positiveNumber(data, "amount", "Сумма"),
      currency: normalizeCurrency(optionalText(data, "currency", 3), wsCurrency),
      description: optionalText(data, "description", 500),
      status: "confirmed",
      paid_at: new Date().toISOString(),
      created_by: current.user.id,
    });
    if (error) {
      throw error;
    }
    revalidatePath("/dashboard/payments");
    revalidatePath("/dashboard");
    return { ok: true, message: "Платёж добавлен." };
  });
}

export async function submitPaymentConfirmationAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    if (current.role !== "student") {
      throw new Error("Подтвердить оплату может только ученик.");
    }
    const { data: student, error: studentError } = await current.supabase.from("students")
      .select("id, full_name").eq("auth_user_id", current.user.id).maybeSingle();
    if (studentError) {
      throw studentError;
    }
    if (!student) {
      throw new Error("Профиль ученика не найден.");
    }
    const amount = positiveNumber(data, "amount", "Сумма");
    if (amount > 1000000) {
      throw new Error("Сумма слишком большая.");
    }
    const details = optionalText(data, "details", 1000);
    const receipt = data.get("receipt");
    let receiptPath = "";
    if (receipt instanceof File && receipt.size > 0) {
      const allowed = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
      if (!allowed.includes(receipt.type)) {
        throw new Error("Квитанция должна быть изображением JPG/PNG/WEBP или PDF.");
      }
      if (receipt.size > 10 * 1024 * 1024) {
        throw new Error("Файл квитанции не должен превышать 10 МБ.");
      }
      const extension = receipt.type === "application/pdf" ? "pdf" : receipt.type === "image/png" ? "png" : receipt.type === "image/webp" ? "webp" : "jpg";
      receiptPath = `${current.workspaceId}/${student.id}/${randomUUID()}.${extension}`;
      const { error: uploadError } = await current.supabase.storage
        .from("payment-receipts")
        .upload(receiptPath, receipt, { contentType: receipt.type, upsert: false });
      if (uploadError) {
        if (/bucket|policy|not found/i.test(uploadError.message)) {
          throw new Error("Хранилище квитанций ещё не настроено. Примените миграцию 014 в Supabase или отправьте платёж без файла.");
        }
        throw new Error(`Не удалось загрузить квитанцию: ${uploadError.message}`);
      }
    }
    const { data: settings } = await current.supabase.from("workspace_settings")
      .select("currency").eq("workspace_id", current.workspaceId).maybeSingle();
    const currency = normalizeCurrency(settings?.currency, "UAH");
    const basePayload = {
      workspace_id: current.workspaceId,
      student_id: student.id,
      amount,
      details,
    };
    let { data: inserted, error } = await current.supabase.from("payment_confirmations").insert({
      ...basePayload,
      currency,
      receipt_path: receiptPath,
    }).select("id").maybeSingle();
    // Deployments before migration 014 still work with the legacy columns.
    if (error && /currency|receipt_path|column/i.test(error.message) && !receiptPath) {
      const retry = await current.supabase.from("payment_confirmations").insert(basePayload).select("id").maybeSingle();
      inserted = retry.data;
      error = retry.error;
    }
    if (error) {
      if (receiptPath) {
        await current.supabase.storage.from("payment-receipts").remove([receiptPath]).catch(() => undefined);
      }
      throw error;
    }
    if (inserted?.id) {
      const url = `${siteUrl()}/dashboard/payments`;
      const keyboard: TelegramKeyboard = [
        [
          { text: "Confirm payment", callback_data: `pay:confirm:${inserted.id}` },
          { text: "Reject", callback_data: `pay:reject:${inserted.id}` },
        ],
        [{ text: "Open payments", url }],
      ];
      await notifyTutorTelegram(
        current.workspaceId,
        `New payment confirmation: ${student.full_name ?? "Student"} reported ${amount.toFixed(2)} ${currency}${details ? ` — ${details}` : ""}${receiptPath ? " (receipt attached)" : ""}.`,
        keyboard,
      ).catch(() => undefined);
    }
    revalidatePath("/dashboard/payments");
    return { ok: true, message: "Информация об оплате отправлена преподавателю." };
  });
}

export async function reviewPaymentConfirmationAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const id = text(data, "id", "Подтверждение оплаты", 80);
    const decision = text(data, "decision", "Решение", 20);
    if (decision !== "confirmed" && decision !== "rejected") {
      throw new Error("Недопустимое решение.");
    }
    const { error } = await current.supabase.rpc("review_payment_confirmation", {
      target_confirmation: id,
      decision,
    });
    if (error) {
      throw error;
    }
    revalidatePath("/dashboard/payments");
    revalidatePath("/dashboard");
    revalidatePath("/dashboard/students");
    return { ok: true, message: decision === "confirmed" ? "Оплата подтверждена." : "Оплата отклонена." };
  });
}

export async function uploadLibraryFileAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const file = data.get("file");
    if (!(file instanceof File) || file.size === 0) {
      throw new Error("Выберите файл для загрузки.");
    }
    const allowedTypes = new Set([
      "application/pdf",
      "image/jpeg",
      "image/png",
      "image/webp",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "audio/mpeg",
      "audio/mp4",
      "audio/wav",
    ]);
    if (!allowedTypes.has(file.type)) {
      throw new Error("Поддерживаются PDF, DOCX, изображения и аудиофайлы.");
    }
    if (file.size > 20 * 1024 * 1024) {
      throw new Error("Максимальный размер файла — 20 МБ.");
    }

    const title = optionalText(data, "title", 180);
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-120) || "material";
    const storagePath = `${current.workspaceId}/${randomUUID()}-${safeName}`;
    const { error: uploadError } = await current.supabase.storage
      .from("workspace-files")
      .upload(storagePath, file, { contentType: file.type, upsert: false });
    if (uploadError) {
      throw uploadError;
    }

    const parentId = optionalText(data, "parent_id", 80) || null;
    const { error: itemError } = await current.supabase.from("library_items").insert({
      workspace_id: current.workspaceId,
      parent_id: parentId,
      title: title || safeName,
      item_type: "file",
      storage_path: storagePath,
      mime_type: file.type,
      file_size: file.size,
      created_by: current.user.id,
    });
    if (itemError) {
      const { error: removeError } = await current.supabase.storage.from("workspace-files").remove([storagePath]);
      throw new Error(removeError
        ? `Файл загружен, но запись не создана; не удалось удалить файл: ${removeError.message}. Причина: ${itemError.message}`
        : `Не удалось сохранить материал: ${itemError.message}`);
    }
    revalidatePath("/dashboard/library");
    return { ok: true, message: "Материал загружен в закрытую библиотеку." };
  });
}

export async function assignLibraryItemAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const { error } = await current.supabase.from("library_assignments").insert({
      workspace_id: current.workspaceId,
      library_item_id: text(data, "item_id", "Материал", 80),
      student_id: text(data, "student_id", "Ученик", 80),
      assigned_by: current.user.id,
    });
    if (error) {
      throw error;
    }
    revalidatePath("/dashboard/library");
    return { ok: true, message: "Материал назначен ученику." };
  });
}

export async function createMonthlyReportAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const reportMonth = text(data, "report_month", "Месяц отчёта", 10);
    if (!/^\d{4}-\d{2}$/.test(reportMonth)) {
      throw new Error("Выберите месяц для отчёта.");
    }
    const { error } = await current.supabase.from("monthly_reports").insert({
      workspace_id: current.workspaceId,
      student_id: text(data, "student_id", "Ученик", 80),
      report_month: `${reportMonth}-01`,
      title: text(data, "title", "Название отчёта", 180),
      body: text(data, "body", "Содержание отчёта", 8000),
      created_by: current.user.id,
    });
    if (error) {
      throw error;
    }
    revalidatePath("/dashboard/reports");
    return { ok: true, message: "Черновик отчёта сохранён." };
  });
}

export async function publishMonthlyReportAction(reportId: string): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const { error } = await current.supabase.from("monthly_reports")
      .update({ status: "published", published_at: new Date().toISOString() })
      .eq("id", reportId).eq("workspace_id", current.workspaceId).eq("status", "draft");
    if (error) {
      throw error;
    }
    revalidatePath("/dashboard/reports");
    return { ok: true, message: "Отчёт опубликован ученику." };
  });
}

export async function sendMessageAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    const body = text(data, "body", "Сообщение", 5000);
    let recipientId: string | null = null;
    if (current.role === "tutor") {
      const studentId = text(data, "student_id", "Ученик", 80);
      const { data: student, error } = await current.supabase.from("students")
        .select("auth_user_id").eq("id", studentId).maybeSingle();
      if (error) {
        throw error;
      }
      recipientId = student?.auth_user_id ?? null;
    } else {
      const { data: tutor, error } = await current.supabase.from("workspace_members")
        .select("user_id").eq("workspace_id", current.workspaceId).eq("role", "tutor").limit(1).maybeSingle();
      if (error) {
        throw error;
      }
      recipientId = tutor?.user_id ?? null;
    }
    if (!recipientId) {
      throw new Error("У получателя ещё нет аккаунта в English Space.");
    }
    const { error } = await current.supabase.from("messages").insert({
      workspace_id: current.workspaceId,
      sender_id: current.user.id,
      recipient_id: recipientId,
      subject: optionalText(data, "subject", 180),
      body,
    });
    if (error) {
      throw error;
    }
    await notifyBestEffort(current, recipientId, "notification.message.received", "New message", "You have a new message.");
    if (current.role === "student") {
      void notifyTelegram(current.workspaceId, `New message from a student: ${body.slice(0, 300)}`, [[{ text: "Open in English Space", url: `${siteUrl()}/dashboard/messages` }]]);
    }
    revalidatePath("/dashboard/messages");
    return { ok: true, message: "Сообщение отправлено в кабинет получателя." };
  });
}

export async function saveWorkspaceSettingsAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const lessonMinutes = Number(data.get("lesson_minutes"));
    const price = Number(data.get("price_per_lesson"));
    const currency = normalizeCurrency(text(data, "currency", "Валюта", 3));
    if (!Number.isInteger(lessonMinutes) || lessonMinutes < 15 || lessonMinutes > 240) {
      throw new Error("Длительность занятия должна быть от 15 до 240 минут.");
    }
    if (!Number.isFinite(price) || price < 0) {
      throw new Error("Проверьте стоимость и код валюты.");
    }
    const { error } = await current.supabase.from("workspace_settings").update({
      lesson_minutes: lessonMinutes,
      price_per_lesson: price,
      currency,
      ai_enabled: data.get("ai_enabled") === "true",
      updated_at: new Date().toISOString(),
    }).eq("workspace_id", current.workspaceId);
    if (error) {
      throw error;
    }
    await current.supabase.from("workspaces").update({ currency }).eq("id", current.workspaceId);
    revalidatePath("/dashboard/settings");
    return { ok: true, message: "Настройки сохранены." };
  });
}

export async function saveAvailabilityAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const weekday = Number(data.get("weekday"));
    const startsAt = text(data, "starts_at", "Начало рабочего времени", 5);
    const endsAt = text(data, "ends_at", "Окончание рабочего времени", 5);
    const lessonMinutes = Number(data.get("lesson_minutes"));
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6 ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(startsAt) ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(endsAt) ||
        endsAt <= startsAt || !Number.isInteger(lessonMinutes) || lessonMinutes < 15 || lessonMinutes > 240) {
      throw new Error("Проверьте день недели, время и длительность занятия.");
    }
    const { error } = await current.supabase.from("availability").upsert({
      workspace_id: current.workspaceId,
      weekday,
      starts_at: startsAt,
      ends_at: endsAt,
      lesson_minutes: lessonMinutes,
      is_enabled: true,
    }, { onConflict: "workspace_id,weekday,starts_at" });
    if (error) {
      throw error;
    }
    revalidatePath("/dashboard/settings");
    revalidatePath("/dashboard/calendar");
    return { ok: true, message: "Рабочее время сохранено." };
  });
}

export async function createBlockedPeriodAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const startsAt = dateValue(data, "starts_at", "Начало периода");
    const endsAt = dateValue(data, "ends_at", "Окончание периода");
    if (new Date(endsAt) <= new Date(startsAt)) {
      throw new Error("Окончание должно быть позже начала.");
    }
    const { error } = await current.supabase.from("blocked_periods").insert({
      workspace_id: current.workspaceId,
      starts_at: startsAt,
      ends_at: endsAt,
      reason: optionalText(data, "reason", 500),
      created_by: current.user.id,
    });
    if (error) {
      throw error;
    }
    revalidatePath("/dashboard/calendar");
    return { ok: true, message: "Период недоступности добавлен." };
  });
}

export async function createPrivateNoteAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const { error } = await current.supabase.from("student_private_notes").insert({
      workspace_id: current.workspaceId,
      student_id: text(data, "student_id", "Ученик", 80),
      author_id: current.user.id,
      body: text(data, "body", "Заметка", 4000),
    });
    if (error) {
      throw error;
    }
    revalidatePath("/dashboard/students");
    return { ok: true, message: "Личная заметка сохранена и видна только преподавателю." };
  });
}

export async function saveLessonNoteAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const lessonId = text(data, "lesson_id", "Занятие", 80);
    const body = text(data, "body", "Нотатка", 4000);
    const { data: lesson, error: lessonError } = await current.supabase.from("lessons")
      .select("id, student_id").eq("id", lessonId).eq("workspace_id", current.workspaceId).maybeSingle();
    if (lessonError) {
      throw lessonError;
    }
    if (!lesson) {
      throw new Error("Занятие не найдено в вашем пространстве.");
    }
    const { error } = await current.supabase.from("lesson_private_notes").insert({
      workspace_id: current.workspaceId,
      lesson_id: lessonId,
      author_id: current.user.id,
      body,
    });
    if (error) {
      throw error;
    }
    revalidatePath(`/dashboard/lessons/${lessonId}`);
    if (lesson.student_id) {
      revalidatePath(`/dashboard/students/${lesson.student_id}`);
    }
    return { ok: true, message: "Нотатка збережена. Її бачить лише викладач." };
  });
}

export async function markNotificationReadAction(notificationId: string): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    const { error } = await current.supabase.from("notifications")
      .update({ read_at: new Date().toISOString() })
      .eq("id", notificationId)
      .eq("recipient_id", current.user.id)
      .is("read_at", null);
    if (error) {
      throw error;
    }
    revalidatePath("/dashboard/notifications");
    revalidatePath("/dashboard");
    return { ok: true, message: "Уведомление отмечено прочитанным." };
  });
}

export async function updateStudentAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const level = text(data, "english_level", "Уровень английского", 20);
    if (!["Pre-A1", "A1", "A2", "B1", "B2", "C1", "C2"].includes(level)) {
      throw new Error("Укажите корректный уровень английского.");
    }
    const studentId = text(data, "student_id", "Ученик", 80);
    const priceRaw = optionalText(data, "lesson_price", 20);
    const lessonPrice = priceRaw === "" ? null : Number(priceRaw);
    if (lessonPrice !== null && (!Number.isFinite(lessonPrice) || lessonPrice < 0 || lessonPrice > 100000)) {
      throw new Error("Укажите корректную цену занятия ученика.");
    }
    const minutesRaw = optionalText(data, "lesson_minutes", 10);
    const lessonMinutes = minutesRaw === "" ? null : Number(minutesRaw);
    if (lessonMinutes !== null && (!Number.isInteger(lessonMinutes) || lessonMinutes < 15 || lessonMinutes > 240)) {
      throw new Error("Длительность занятия — целое число от 15 до 240 минут.");
    }
    const baseUpdate = {
      full_name: text(data, "full_name", "Имя ученика", 160),
      email: optionalText(data, "email", 254) || null,
      english_level: level,
      learning_goals: optionalText(data, "learning_goals", 2000),
      updated_at: new Date().toISOString(),
    };
    const rawPerWeek = optionalText(data, "lessons_per_week", 20);
    const lessonsPerWeek = rawPerWeek && ["1", "2", "3", "4"].includes(rawPerWeek) ? Number(rawPerWeek) : null;
    const meetingUrl = optionalText(data, "meeting_url", 1000) || null;
    let warning: string | undefined;
    let { error } = await current.supabase.from("students").update({
      ...baseUpdate,
      lesson_price: lessonPrice,
      lesson_minutes: lessonMinutes,
      lessons_per_week: lessonsPerWeek,
      meeting_url: meetingUrl,
      needs_setup: false,
    }).eq("id", studentId).eq("workspace_id", current.workspaceId);
    if (error && /meeting_url/.test(error.message)) {
      ({ error } = await current.supabase.from("students").update({
        ...baseUpdate,
        lesson_price: lessonPrice,
        lesson_minutes: lessonMinutes,
        lessons_per_week: lessonsPerWeek,
        needs_setup: false,
      }).eq("id", studentId).eq("workspace_id", current.workspaceId));
      if (!error) {
        warning = "Ссылка Google Meet требует миграцию 010 в Supabase.";
      }
    }
    if (error && /lessons_per_week/.test(error.message)) {
      ({ error } = await current.supabase.from("students").update({
        ...baseUpdate,
        lesson_price: lessonPrice,
        lesson_minutes: lessonMinutes,
        needs_setup: false,
      }).eq("id", studentId).eq("workspace_id", current.workspaceId));
      if (!error) {
        warning = "Частота занятий в неделю требует миграцию 007 в Supabase.";
      }
    }
    if (error && /lesson_price|lesson_minutes|needs_setup/.test(error.message)) {
      const columnError = error;
      ({ error } = await current.supabase.from("students").update(baseUpdate)
        .eq("id", studentId).eq("workspace_id", current.workspaceId));
      if (!error) {
        warning = `Основные данные сохранены, но цена и длительность не записаны (Supabase: ${columnError.message})`;
      }
    }
    if (error) { throw error; }
    revalidatePath("/dashboard/students");
    return { ok: true, message: "Профиль ученика обновлён.", ...(warning ? { warning } : {}) };
  });
}

export async function updateVocabularyAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const vocabId = text(data, "id", "Слово", 80);
    const term = text(data, "term", "Слово или выражение", 120);
    const { data: existingRow } = await current.supabase.from("vocabulary")
      .select("student_id").eq("id", vocabId).eq("workspace_id", current.workspaceId).maybeSingle();
    if (existingRow) {
      const known = await existingVocabTerms(current, String(existingRow.student_id));
      const normalized = normalizeVocabTerm(term);
      const own = normalizeVocabTerm(String(existingRow.student_id));
      void own;
      // duplicate only if another row holds the same normalized term
      const { data: dupRows } = await current.supabase.from("vocabulary")
        .select("id, term").eq("workspace_id", current.workspaceId).eq("student_id", existingRow.student_id)
        .neq("id", vocabId);
      if ((dupRows ?? []).some((row) => normalizeVocabTerm(String(row.term ?? "")) === normalized)) {
        throw new Error("Это слово уже есть в словаре ученика.");
      }
      void known;
    }
    const { error } = await current.supabase.from("vocabulary").update({
      term,
      translation: optionalText(data, "translation", 500),
      example: optionalText(data, "example", 1000),
      category: optionalText(data, "category", 80),
    }).eq("id", vocabId).eq("workspace_id", current.workspaceId);
    if (error) { throw error; }
    revalidatePath("/dashboard/vocabulary");
    return { ok: true, message: "Слово обновлено." };
  });
}

export async function deleteVocabularyAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    const id = text(data, "id", "Слово", 80);
    if (current.role !== "tutor") {
      const { data: student } = await current.supabase.from("students")
        .select("id").eq("auth_user_id", current.user.id).maybeSingle();
      if (!student) { throw new Error("Профиль ученика не найден."); }
      const { error } = await current.supabase.from("vocabulary").delete()
        .eq("id", id).eq("workspace_id", current.workspaceId).eq("student_id", student.id);
      if (error) { throw error; }
    } else {
      const { error } = await current.supabase.from("vocabulary").delete()
        .eq("id", id).eq("workspace_id", current.workspaceId);
      if (error) { throw error; }
    }
    revalidatePath("/dashboard/vocabulary");
    return { ok: true, message: "Слово удалено." };
  });
}

export async function createLibraryFolderAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const parentId = optionalText(data, "parent_id", 80) || null;
    if (parentId) {
      const { data: parent } = await current.supabase.from("library_items")
        .select("item_type").eq("id", parentId).eq("workspace_id", current.workspaceId).maybeSingle();
      if (!parent || parent.item_type !== "folder") { throw new Error("Родительская папка не найдена."); }
    }
    const { error } = await current.supabase.from("library_items").insert({
      workspace_id: current.workspaceId,
      parent_id: parentId,
      title: text(data, "title", "Название папки", 180),
      item_type: "folder",
      created_by: current.user.id,
    });
    if (error) { throw error; }
    revalidatePath("/dashboard/library");
    return { ok: true, message: "Папка создана." };
  });
}

export async function deleteLibraryItemAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const id = text(data, "id", "Материал", 80);
    const { data: item } = await current.supabase.from("library_items")
      .select("item_type, storage_path").eq("id", id).eq("workspace_id", current.workspaceId).maybeSingle();
    if (!item) { throw new Error("Материал не найден."); }
    if (item.item_type === "folder") {
      const { count } = await current.supabase.from("library_items")
        .select("id", { count: "exact", head: true })
        .eq("parent_id", id).eq("workspace_id", current.workspaceId);
      if (count && count > 0) { throw new Error("library.folderNotEmpty"); }
    }
    const { error } = await current.supabase.from("library_items").delete()
      .eq("id", id).eq("workspace_id", current.workspaceId);
    if (error) { throw error; }
    if (item.storage_path) {
      await current.supabase.storage.from("workspace-files").remove([item.storage_path]);
    }
    revalidatePath("/dashboard/library");
    return { ok: true, message: "Материал удалён." };
  });
}

export async function savePaymentReminderTemplateAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const body = text(data, "body", "Текст напоминания", 2000);
    const { error } = await current.supabase.from("message_templates").upsert({
      workspace_id: current.workspaceId,
      title: "Payment reminder",
      body,
      category: "payment_reminder",
      updated_at: new Date().toISOString(),
    }, { onConflict: "workspace_id,title" });
    if (error) { throw error; }
    revalidatePath("/dashboard/settings");
    return { ok: true, message: "Шаблон напоминания об оплате сохранён." };
  });
}

export async function sendPaymentReminderAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const studentId = text(data, "student_id", "Ученик", 80);
    const { data: student, error: studentError } = await current.supabase.from("students")
      .select("full_name, auth_user_id").eq("id", studentId).eq("workspace_id", current.workspaceId).maybeSingle();
    if (studentError) { throw studentError; }
    if (!student?.auth_user_id) { throw new Error("error.recipientNoAccount"); }
    const { data: template } = await current.supabase.from("message_templates")
      .select("body").eq("workspace_id", current.workspaceId).eq("category", "payment_reminder").maybeSingle();
    const { data: reminderSettings } = await current.supabase.from("workspace_settings")
      .select("currency, price_per_lesson").eq("workspace_id", current.workspaceId).maybeSingle();
    const reminderCurrency = normalizeCurrency(reminderSettings?.currency);
    const body = (template?.body || "Hello {name}, this is a friendly reminder about payment for your lessons. Please check your balance on the Payments page and let me know if you have already paid. Thank you!")
      .replaceAll("{name}", student.full_name)
      .replaceAll("{currency}", reminderCurrency)
      .replaceAll("{price}", String(reminderSettings?.price_per_lesson ?? 0));
    const { error } = await current.supabase.from("messages").insert({
      workspace_id: current.workspaceId,
      sender_id: current.user.id,
      recipient_id: student.auth_user_id,
      subject: "Payment reminder",
      body,
    });
    if (error) { throw error; }
    await current.supabase.from("notifications").insert({
      workspace_id: current.workspaceId,
      recipient_id: student.auth_user_id,
      title: "Payment reminder",
      body,
      kind: "payment_reminder",
    });
    revalidatePath("/dashboard/payments");
    revalidatePath("/dashboard/messages");
    return { ok: true, message: "Напоминание об оплате отправлено ученику." };
  });
}

export async function saveTeacherProfileAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const firstName = optionalText(data, "first_name", 80);
    const lastName = optionalText(data, "last_name", 80);
    const fullName = `${firstName} ${lastName}`.trim();
    if (!fullName) {
      throw new Error("Укажите имя и фамилию.");
    }
    const priceRaw = optionalText(data, "default_price", 20);
    const price = priceRaw === "" ? 0 : Number(priceRaw);
    if (!Number.isFinite(price) || price < 0 || price > 100000) {
      throw new Error("Укажите корректную цену занятия.");
    }
    const currency = normalizeCurrency(optionalText(data, "currency", 3));
    const email = optionalText(data, "email", 200).toLowerCase();
    let { error } = await current.supabase.from("profiles").update({
      full_name: fullName,
      bio: optionalText(data, "bio", 1000),
      teaching_languages: optionalText(data, "teaching_languages", 300),
      specialization: optionalText(data, "specialization", 300),
      student_levels: optionalText(data, "student_levels", 300),
    }).eq("id", current.user.id);
    let profileWarning: string | undefined;
    if (error) {
      // Profile extra columns exist only after migration 005: save the name.
      ({ error } = await current.supabase.from("profiles")
        .update({ full_name: fullName }).eq("id", current.user.id));
      if (!error) {
        profileWarning = "Имя сохранено; остальные поля профиля требуют миграцию 005 в Supabase.";
      }
    }
    if (error) {
      throw error;
    }
    const durationRaw = optionalText(data, "lesson_minutes", 10);
    const duration = durationRaw === "" ? null : Number(durationRaw);
    if (duration !== null && (!Number.isInteger(duration) || duration < 15 || duration > 240)) {
      throw new Error("Длительность занятия — целое число от 15 до 240 минут.");
    }
    await current.supabase.from("workspace_settings")
      .update({ price_per_lesson: price, currency, ...(duration !== null ? { lesson_minutes: duration } : {}) })
      .eq("workspace_id", current.workspaceId);
    await current.supabase.from("workspaces").update({ currency }).eq("id", current.workspaceId);
    let warning: string | undefined;
    if (email && email !== (current.user.email ?? "").toLowerCase()) {
      const { error: emailError } = await current.supabase.auth.updateUser({ email });
      if (emailError) {
        warning = "Профиль сохранён, но адрес почты изменить не удалось: подтверждение смены почты отправлено по Supabase.";
      }
    }
    revalidatePath("/dashboard/profile");
    const combinedWarning = [profileWarning, warning].filter(Boolean).join(" ");
    return { ok: true, message: "Профиль сохранён.", ...(combinedWarning ? { warning: combinedWarning } : {}) };
  });
}

export async function uploadTeacherPhotoAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const file = data.get("photo");
    if (!(file instanceof File) || file.size === 0) {
      throw new Error("Выберите файл фотографии.");
    }
    const types: Record<string, string> = {
      "image/jpeg": "jpg",
      "image/png": "png",
      "image/webp": "webp",
    };
    const ext = types[file.type];
    if (!ext) {
      throw new Error("Поддерживаются фотографии JPG, PNG и WebP.");
    }
    if (file.size > 5 * 1024 * 1024) {
      throw new Error("Размер фотографии — не более 5 МБ.");
    }
    const path = `${current.user.id}/photo-${Date.now()}.${ext}`;
    const admin = createSupabaseAdminClient();
    const { error: uploadError } = await admin.storage.from("avatars").upload(path, file, { upsert: true, contentType: file.type });
    if (uploadError) {
      throw uploadError;
    }
    const { data: publicData } = admin.storage.from("avatars").getPublicUrl(path);
    const { error } = await current.supabase.from("profiles")
      .update({ photo_url: publicData.publicUrl }).eq("id", current.user.id);
    if (error) {
      throw error;
    }
    revalidatePath("/dashboard/profile");
    return { ok: true, message: "Фотография обновлена." };
  });
}

export async function generateTeacherInviteCodeAction(_data?: FormData): Promise<ActionResult> { void _data;
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const code = randomBytes(6).toString("hex").toUpperCase();
    const { error } = await createSupabaseAdminClient().from("workspaces")
      .update({ student_invite_code: code }).eq("id", current.workspaceId);
    if (error) {
      throw error;
    }
    revalidatePath("/dashboard/profile");
    return { ok: true, message: "Код приглашения обновлён.", data: { inviteCode: code } };
  });
}

export async function connectIcalAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    await connectIcalFeed(current.workspaceId, text(data, "ical_url", "Ссылка iCal", 2000));
    revalidatePath("/dashboard/settings");
    revalidatePath("/dashboard/calendar");
    return { ok: true, message: "Календарь iCal подключён. Занятые периоды будут блокировать бронирования." };
  });
}

export async function disconnectIcalAction(_data?: FormData): Promise<ActionResult> { void _data;
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    await disconnectIcalFeed(current.workspaceId);
    revalidatePath("/dashboard/settings");
    revalidatePath("/dashboard/calendar");
    return { ok: true, message: "Календарь iCal отключён." };
  });
}

export async function refreshIcalAction(_data?: FormData): Promise<ActionResult> { void _data;
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    await getIcalBusyPeriods(current.workspaceId, true);
    revalidatePath("/dashboard/settings");
    revalidatePath("/dashboard/calendar");
    return { ok: true, message: "Занятые периоды iCal обновлены." };
  });
}


export async function savePublicCalendarAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const parsed = parseGoogleCalendarLink(text(data, "public_calendar_url", "Ссылка на публичный Google Calendar", 2000));
    if (!parsed) {
      throw new Error("Неверная ссылка Google Calendar. Вставьте обычную ссылку вида https://calendar.google.com/calendar/u/0?cid=... на публичный календарь.");
    }
    const supabase = current.supabase;
    const { error } = await supabase
      .from("workspaces")
      .update({ public_calendar_id: parsed.calendarId })
      .eq("id", current.workspaceId);
    if (error) {
      if (/public_calendar_id/.test(error.message)) {
        throw new Error("В базе данных не хватает колонки public_calendar_id: выполните миграцию supabase/migrations/202612090006_public_google_calendar.sql в Supabase, затем повторите.");
      }
      throw new Error(error.message);
    }
    // Best effort only: try the public basic.ics feed for read-only busy
    // periods. Display via the embed iframe works regardless of this.
    let busyNote = "";
    try {
      await connectIcalFeed(current.workspaceId, parsed.publicIcalUrl);
      busyNote = " Проверка конфликтов по публичному iCal включена.";
    } catch {
      busyNote = " Публичный iCal недоступен (вероятно, календарь не публичный), поэтому проверка конфликтов по нему не включена, но отображение календаря работает.";
    }
    revalidatePath("/dashboard/settings");
    revalidatePath("/dashboard/calendar");
    return { ok: true, message: `Календарь подключён и отображается на странице Calendar.${busyNote}` };
  });
}

export async function disconnectPublicCalendarAction(_data?: FormData): Promise<ActionResult> { void _data;
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const supabase = current.supabase;
    const { error } = await supabase
      .from("workspaces")
      .update({ public_calendar_id: null })
      .eq("id", current.workspaceId);
    if (error && /public_calendar_id/.test(error.message)) {
      throw new Error("В базе данных не хватает колонки public_calendar_id: выполните миграцию supabase/migrations/202612090006_public_google_calendar.sql в Supabase.");
    }
    if (error) throw new Error(error.message);
    try {
      await disconnectIcalFeed(current.workspaceId);
    } catch {
      // Display removal already succeeded; a stale busy connection is harmless.
    }
    revalidatePath("/dashboard/settings");
    revalidatePath("/dashboard/calendar");
    return { ok: true, message: "Календарь отключён." };
  });
}

export async function deletePaymentAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const rawPaymentId = data.get("payment_id") ?? data.get("id");
    const paymentId = typeof rawPaymentId === "string" ? rawPaymentId.trim() : "";
    if (!paymentId || paymentId.length > 80) {
      throw new Error("Не указан идентификатор платежа.");
    }
    const { error, data: deletedRows } = await current.supabase.from("payments").delete()
      .eq("id", paymentId).eq("workspace_id", current.workspaceId).select("id");
    if (error) { throw error; }
    if (!deletedRows || deletedRows.length === 0) { throw new Error("Платёж не найден или нет прав на его удаление."); }
    revalidatePath("/dashboard/payments");
    revalidatePath("/dashboard/students");
    revalidatePath("/dashboard");
    return { ok: true, message: "Платёж удалён, баланс ученика пересчитан." };
  });
}

function ledgerUpgradeHint(error: { code?: string; message?: string }) {
  return error.code === "PGRST202" || /Could not find the function|does not exist/i.test(error.message ?? "");
}

export async function refundPaymentAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const paymentId = text(data, "payment_id", "Платёж", 80);
    const reason = text(data, "reason", "Причина возврата", 500);
    const { data: result, error } = await current.supabase.rpc("server_refund_payment", {
      target_payment: paymentId,
      reason,
    });
    if (error) {
      if (ledgerUpgradeHint(error)) {
        throw new Error("Модуль балансов ещё не применён в базе данных: выполните миграцию 014 в Supabase.");
      }
      throw error;
    }
    revalidatePath("/dashboard/payments");
    revalidatePath("/dashboard/students");
    revalidatePath("/dashboard");
    return {
      ok: true,
      message: result === "already_refunded"
        ? "Возврат по этому платежу уже был записан."
        : "Возврат записан, баланс ученика обновлён.",
    };
  });
}

export async function addLedgerAdjustmentAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const studentId = text(data, "student_id", "Ученик", 80);
    const amount = Number(data.get("amount"));
    if (!Number.isFinite(amount) || amount === 0) {
      throw new Error("Сумма корректировки должна быть ненулевой.");
    }
    if (Math.abs(amount) > 1000000) {
      throw new Error("Сумма корректировки слишком большая.");
    }
    const currency = normalizeCurrency(text(data, "currency", "Валюта", 3));
    const note = text(data, "reason", "Комментарий", 500);
    const { error } = await current.supabase.rpc("server_add_ledger_adjustment", {
      target_student: studentId,
      delta_amount: Math.round(amount * 100) / 100,
      target_currency: currency,
      note,
    });
    if (error) {
      if (ledgerUpgradeHint(error)) {
        throw new Error("Модуль балансов ещё не применён в базе данных: выполните миграцию 014 в Supabase.");
      }
      throw error;
    }
    revalidatePath("/dashboard/payments");
    revalidatePath("/dashboard/students");
    revalidatePath("/dashboard");
    return { ok: true, message: "Корректировка записана в историю баланса." };
  });
}

export async function addSuggestedVocabularyAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const studentId = text(data, "student_id", "Ученик", 80);
    const raw = text(data, "words_json", "Слова", 20000);
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error("Некорректный список слов.");
    }
    if (!Array.isArray(parsed)) {
      throw new Error("Некорректный список слов.");
    }
    const known = await existingVocabTerms(current, studentId);
    const rows: { workspace_id: string; student_id: string; term: string; translation: string; example: string; approved_by: string }[] = [];
    const seen = new Set<string>();
    for (const item of parsed.slice(0, 60)) {
      if (!item || typeof item !== "object") continue;
      const candidate = item as Record<string, unknown>;
      const term = typeof candidate.term === "string" ? candidate.term.trim().slice(0, 120) : "";
      if (!term) continue;
      const normalized = normalizeVocabTerm(term);
      if (known.has(normalized) || seen.has(normalized)) continue;
      seen.add(normalized);
      rows.push({
        workspace_id: current.workspaceId,
        student_id: studentId,
        term,
        translation: typeof candidate.translation === "string" ? candidate.translation.trim().slice(0, 500) : "",
        example: typeof candidate.example === "string" ? candidate.example.trim().slice(0, 1000) : "",
        approved_by: current.user.id,
      });
    }
    if (rows.length === 0) {
      return { ok: true, message: "Новых слов не найдено: все предложения уже есть в словаре ученика." };
    }
    const { error } = await current.supabase.from("vocabulary").insert(rows);
    if (error) { throw error; }
    revalidatePath("/dashboard/vocabulary");
    return { ok: true, message: `В словарь ученика добавлено слов: ${rows.length}.` };
  });
}

type PaymentDetail = {
  id: string;
  label: string;
  recipient: string;
  bank: string;
  card_number: string;
  iban: string;
  banka_link: string;
  purpose: string;
  instructions: string;
};

async function readPaymentDetails(current: Awaited<ReturnType<typeof context>>): Promise<PaymentDetail[]> {
  const { data, error } = await current.supabase.from("workspace_settings")
    .select("payment_details").eq("workspace_id", current.workspaceId).maybeSingle();
  if (error) {
    if (/payment_details/.test(error.message)) return [];
    throw error;
  }
  return Array.isArray(data?.payment_details) ? (data.payment_details as PaymentDetail[]) : [];
}

export async function savePaymentDetailsAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const bankaLink = optionalText(data, "banka_link", 500);
    if (bankaLink && !/^https?:\/\/[^\s]+$/i.test(bankaLink)) {
      throw new Error("Ссылка на Monobank Банку должна начинаться с https://");
    }
    const purpose = optionalText(data, "purpose", 1000) || optionalText(data, "instructions", 1000);
    const detail: PaymentDetail = {
      id: optionalText(data, "detail_id", 80) || crypto.randomUUID(),
      label: text(data, "label", "Название", 120),
      recipient: optionalText(data, "recipient", 200),
      bank: optionalText(data, "bank", 200),
      card_number: optionalText(data, "card_number", 40),
      iban: optionalText(data, "iban", 200),
      banka_link: bankaLink,
      purpose,
      instructions: purpose,
    };
    const existing = await readPaymentDetails(current);
    const next = existing.some((item) => item.id === detail.id)
      ? existing.map((item) => (item.id === detail.id ? detail : item))
      : [...existing, detail];
    const { error } = await current.supabase.from("workspace_settings")
      .update({ payment_details: next }).eq("workspace_id", current.workspaceId);
    if (error) {
      if (/payment_details/.test(error.message)) {
        throw new Error("В базе данных не хватает колонки payment_details: выполните миграцию supabase/migrations/202612090007_student_profile_payments_preply.sql в Supabase.");
      }
      throw error;
    }
    revalidatePath("/dashboard/settings");
    revalidatePath("/dashboard/payments");
    return { ok: true, message: "Реквизиты для оплаты сохранены." };
  });
}

export async function deletePaymentDetailAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const id = text(data, "detail_id", "Реквизиты", 80);
    const existing = await readPaymentDetails(current);
    const next = existing.filter((item, idx) => (item.id || String(idx)) !== id);
    const { error } = await current.supabase.from("workspace_settings")
      .update({ payment_details: next }).eq("workspace_id", current.workspaceId);
    if (error) { throw error; }
    revalidatePath("/dashboard/settings");
    revalidatePath("/dashboard/payments");
    return { ok: true, message: "Реквизиты для оплаты удалены." };
  });
}

export async function setMainBookAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const studentId = text(data, "student_id", "Ученик", 80);
    const libraryItemId = optionalText(data, "library_item_id", 80) || null;
    const { error } = await current.supabase.from("students")
      .update({ main_book_id: libraryItemId })
      .eq("id", studentId).eq("workspace_id", current.workspaceId);
    if (error) {
      if (/main_book_id/.test(error.message)) {
        throw new Error("В базе данных не хватает колонки main_book_id: выполните миграцию supabase/migrations/202612090007_student_profile_payments_preply.sql в Supabase.");
      }
      throw error;
    }
    revalidatePath(`/dashboard/students/${studentId}`);
    revalidatePath("/dashboard/students");
    return { ok: true, message: libraryItemId ? "Основная книга ученика сохранена." : "Основная книга снята." };
  });
}

export async function unassignLibraryItemAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const studentId = text(data, "student_id", "Ученик", 80);
    const libraryItemId = text(data, "library_item_id", "Материал", 80);
    const { error } = await current.supabase.from("library_assignments").delete()
      .eq("workspace_id", current.workspaceId)
      .eq("student_id", studentId)
      .eq("library_item_id", libraryItemId);
    if (error) { throw error; }
    await current.supabase.from("students").update({ main_book_id: null })
      .eq("id", studentId).eq("workspace_id", current.workspaceId).eq("main_book_id", libraryItemId);
    revalidatePath(`/dashboard/students/${studentId}`);
    revalidatePath("/dashboard/library");
    return { ok: true, message: "Книга убрана у ученика. В общей библиотеке материал сохранён." };
  });
}

export async function markConversationReadAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    const otherId = text(data, "other_id", "Собеседник", 80);
    const { error } = await current.supabase.from("messages")
      .update({ read_at: new Date().toISOString() })
      .eq("workspace_id", current.workspaceId)
      .eq("recipient_id", current.user.id)
      .eq("sender_id", otherId)
      .is("read_at", null);
    if (error) { throw error; }
    revalidatePath("/dashboard/messages");
    return { ok: true, message: "Сообщения отмечены прочитанными." };
  });
}

export async function returnHomeworkSubmissionAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const id = text(data, "submission_id", "Ответ", 80);
    const feedback = optionalText(data, "feedback", 5000);
    const { error } = await current.supabase.from("homework_submissions")
      .update({ status: "returned", feedback: feedback || "Пожалуйста, доработайте ответ." })
      .eq("id", id).eq("workspace_id", current.workspaceId);
    if (error) { throw error; }
    revalidatePath("/dashboard/homework");
    return { ok: true, message: "Работа возвращена ученику на доработку." };
  });
}

export async function connectPreplyAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const periods = await connectPreplyFeed(current.workspaceId, text(data, "preply_url", "Ссылка iCal Preply", 2000));
    revalidatePath("/dashboard/settings");
    revalidatePath("/dashboard/calendar");
    return { ok: true, message: `Календарь Preply подключён: заблокировано периодов: ${periods.length}.` };
  });
}

export async function disconnectPreplyAction(_data?: FormData): Promise<ActionResult> {
  void _data;
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    await disconnectPreplyFeed(current.workspaceId);
    revalidatePath("/dashboard/settings");
    revalidatePath("/dashboard/calendar");
    return { ok: true, message: "Календарь Preply отключён." };
  });
}

export async function createAnnouncementAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const title = text(data, "title", "Заголовок", 200);
    const body = text(data, "body", "Текст объявления", 5000);
    const audienceType = text(data, "audience_type", "Получатели", 20);
    let audience: string[] = [];
    if (audienceType === "all") {
      const { data: rows, error } = await current.supabase.from("students")
        .select("id").eq("workspace_id", current.workspaceId).eq("status", "active");
      if (error) { throw error; }
      audience = (rows ?? []).map((row) => String((row as Record<string, unknown>).id));
    } else {
      const raw = text(data, "student_ids", "Ученики", 5000);
      const ids = [...new Set(raw.split(",").map((v) => v.trim()).filter(Boolean))];
      if (!ids.length) { throw new Error("Выберите хотя бы одного ученика или отправьте всем."); }
      const { data: rows, error } = await current.supabase.from("students")
        .select("id").eq("workspace_id", current.workspaceId).in("id", ids);
      if (error) { throw error; }
      audience = (rows ?? []).map((row) => String((row as Record<string, unknown>).id));
      if (!audience.length) { throw new Error("Выбранные ученики не найдены в вашем рабочем пространстве."); }
    }
    const validFrom = text(data, "valid_from", "Начало действия", 40);
    const validUntil = text(data, "valid_until", "Конец действия", 40);
    const fromDate = validFrom ? new Date(validFrom) : null;
    const untilDate = validUntil ? new Date(validUntil) : null;
    if ((fromDate && Number.isNaN(fromDate.getTime())) || (untilDate && Number.isNaN(untilDate.getTime()))) {
      throw new Error("Некорректный период действия объявления.");
    }
    if (fromDate && untilDate && untilDate.getTime() < fromDate.getTime()) {
      throw new Error("Дата окончания не может быть раньше даты начала.");
    }
    const { error } = await current.supabase.from("announcements").insert({
      workspace_id: current.workspaceId,
      tutor_id: current.user.id,
      title, body,
      audience_student_ids: audience,
      valid_from: fromDate ? fromDate.toISOString() : null,
      valid_until: untilDate ? untilDate.toISOString() : null,
    });
    if (error) { throw error; }
    revalidatePath("/dashboard/announcements");
    return { ok: true, message: `Объявление отправлено ученикам: ${audience.length}.` };
  });
}

export async function deleteAnnouncementAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const id = text(data, "id", "Объявление", 80);
    const { error, data: deleted } = await current.supabase.from("announcements").delete()
      .eq("id", id).eq("workspace_id", current.workspaceId).eq("tutor_id", current.user.id).select("id");
    if (error) { throw error; }
    if (!deleted || deleted.length === 0) { throw new Error("Объявление не найдено или нет прав на удаление."); }
    revalidatePath("/dashboard/announcements");
    return { ok: true, message: "Объявление удалено." };
  });
}

export async function importLessonReportAction(data: FormData): Promise<ActionResult> {
  return run(async () => {
    const current = await context();
    requireTutor(current.role);
    const studentId = text(data, "student_id", "Ученик", 80);
    const lessonId = optionalText(data, "lesson_id", 80) || null;
    const transcript = text(data, "transcript", "Транскрипт отчёта", 50000);
    const summary = optionalText(data, "summary", 5000);
    const speaking = optionalText(data, "speaking_stats", 5000);
    let stats: unknown = null;
    if (speaking) { try { stats = JSON.parse(speaking); } catch { stats = { raw: speaking }; } }
    const { error } = await current.supabase.from("lesson_reports").insert({
      workspace_id: current.workspaceId,
      tutor_id: current.user.id,
      student_id: studentId,
      lesson_id: lessonId,
      source: "readai_import",
      transcript,
      summary: summary || null,
      speaking_stats: stats,
    });
    if (error) {
      if (/lesson_reports/.test(error.message)) {
        throw new Error("В базе данных нет таблицы lesson_reports: выполните миграцию supabase/migrations/202612090010_readai_meet.sql в Supabase.");
      }
      throw new Error(error.message);
    }
    revalidatePath(`/dashboard/students/${studentId}`);
    return { ok: true, message: "Отчёт сохранён в истории ученика." };
  });
}
