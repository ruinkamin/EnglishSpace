"use server";

import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/app/actions/auth";
import {
  deleteGoogleLessonEvent,
  getGoogleCalendarConnection,
  markGoogleCalendarSyncError,
  markGoogleCalendarSyncSuccess,
  setGoogleLessonEvent,
  syncGoogleLessonEvent,
} from "@/lib/google-calendar";
import { extractStudentCode, listGoogleCalendarEvents } from "@/lib/google-calendar";
import { getWorkspaceContext, requireTutor } from "@/lib/workspace";

async function tutorContext() {
  const current = await getWorkspaceContext();
  if (!current) {
    throw new Error("Your session has expired. Sign in again.");
  }
  requireTutor(current.role);
  return current;
}

async function handle(action: () => Promise<ActionResult>): Promise<ActionResult> {
  try {
    return await action();
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Google Calendar action failed.",
    };
  }
}

export async function selectGoogleCalendarAction(calendarId: string): Promise<ActionResult> {
  return handle(async () => {
    const current = await tutorContext();
    const value = calendarId.trim();
    if (!value || value.length > 500) {
      throw new Error("Choose a valid Google Calendar.");
    }
    const { error } = await current.supabase.rpc("select_google_calendar", {
      target_workspace: current.workspaceId,
      target_calendar_id: value,
    });
    if (error) {
      throw error;
    }
    revalidatePath("/dashboard/settings");
    revalidatePath("/dashboard/calendar");
    return { ok: true, data: { status: "calendar_selected" } };
  });
}

export async function disconnectGoogleCalendarAction(): Promise<ActionResult> {
  return handle(async () => {
    const current = await tutorContext();
    const { error } = await current.supabase.rpc("disconnect_google_calendar", {
      target_workspace: current.workspaceId,
    });
    if (error) {
      throw error;
    }
    revalidatePath("/dashboard/settings");
    revalidatePath("/dashboard/calendar");
    return { ok: true, data: { status: "disconnected" } };
  });
}

export async function syncGoogleCalendarAction(): Promise<ActionResult> {
  return handle(async () => {
    const current = await tutorContext();
    const connection = await getGoogleCalendarConnection(current);
    if (!connection) {
      throw new Error("Connect Google Calendar before synchronizing.");
    }
    if (connection.connection_status === "reauthorization_required") {
      throw new Error("Google authorization expired or was revoked. Reconnect your calendar.");
    }
    if (!connection.selected_calendar_can_write) {
      throw new Error("This calendar is read-only. Choose a calendar with edit access to sync lessons.");
    }

    const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    async function loadLessons(status: "confirmed" | "cancelled") {
      const rows = [];
      for (let offset = 0; ; offset += 200) {
        let query = current.supabase.from("lessons")
          .select("id, starts_at, ends_at, topic, google_event_id, google_calendar_id, students(full_name)")
          .eq("workspace_id", current.workspaceId)
          .eq("status", status)
          .order("starts_at")
          .range(offset, offset + 199);
        if (status === "confirmed") {
          query = query.gte("starts_at", since);
        } else {
          query = query.not("google_event_id", "is", null);
        }
        const result = await query;
        if (result.error) {
          throw result.error;
        }
        rows.push(...(result.data ?? []));
        if ((result.data ?? []).length < 200) {
          return rows;
        }
      }
    }

    const [activeLessons, cancelledLessons] = await Promise.all([
      loadLessons("confirmed"),
      loadLessons("cancelled"),
    ]);

    let processed = 0;
    try {
      for (const lesson of activeLessons) {
        const relation = lesson.students as { full_name?: string } | null;
        await syncGoogleLessonEvent(current, {
          id: lesson.id,
          starts_at: lesson.starts_at,
          ends_at: lesson.ends_at,
          topic: lesson.topic,
          student_name: relation?.full_name ?? "",
        }, lesson.google_event_id, lesson.google_calendar_id);
        processed += 1;
      }

      for (const lesson of cancelledLessons) {
        await deleteGoogleLessonEvent(
          current,
          lesson.google_event_id,
          lesson.google_calendar_id,
        );
        await setGoogleLessonEvent(current, lesson.id, null, null);
        processed += 1;
      }
    } catch (error) {
      const message = await markGoogleCalendarSyncError(current, error);
      throw new Error(`Google Calendar sync stopped after ${processed} items. ${message}`);
    }

    await markGoogleCalendarSyncSuccess(current);
    revalidatePath("/dashboard/settings");
    revalidatePath("/dashboard/calendar");
    revalidatePath("/dashboard/lessons");
    return {
      ok: true,
      data: { status: "sync_complete", count: String(processed) },
    };
  });
}

export async function linkExistingGoogleEventsAction(): Promise<ActionResult> {
  return handle(async () => {
    const current = await tutorContext();
    const connection = await getGoogleCalendarConnection(current);
    if (!connection) {
      throw new Error("Connect Google Calendar before linking events.");
    }
    if (connection.connection_status === "reauthorization_required") {
      throw new Error("Google authorization expired or was revoked. Reconnect your calendar.");
    }
    const now = Date.now();
    const fromIso = new Date(now - 90 * 24 * 60 * 60 * 1000).toISOString();
    const toIso = new Date(now + 180 * 24 * 60 * 60 * 1000).toISOString();
    const events = await listGoogleCalendarEvents(current, fromIso, toIso);
    const studentsRes = await current.supabase
      .from("students")
      .select("id, full_name, student_code")
      .eq("workspace_id", current.workspaceId);
    if (studentsRes.error) {
      throw studentsRes.error;
    }
    const students = studentsRes.data ?? [];
    const byCode = new Map(students.filter((st) => st.student_code).map((st) => [String(st.student_code).toLowerCase(), st]));
    const byId = new Map(students.map((st) => [st.id, st]));
    const lessonsRes = await current.supabase
      .from("lessons")
      .select("id, student_id, starts_at, google_event_id, status")
      .eq("workspace_id", current.workspaceId)
      .eq("status", "confirmed")
      .is("google_event_id", null)
      .gte("starts_at", fromIso)
      .lte("starts_at", toIso);
    if (lessonsRes.error) {
      throw lessonsRes.error;
    }
    const lessons = lessonsRes.data ?? [];
    let linked = 0;
    for (const event of events) {
      if (event.cancelled || event.lessonId || !event.start) {
        continue;
      }
      const code = event.studentCode ?? extractStudentCode(`${event.summary}\n${event.description}`);
      const student = (event.studentId ? byId.get(event.studentId) : undefined)
        ?? (code ? byCode.get(code.toLowerCase()) : undefined);
      if (!student) {
        continue;
      }
      const startMs = new Date(event.start).getTime();
      const lesson = lessons.find((row) => row.student_id === student.id
        && Math.abs(new Date(row.starts_at).getTime() - startMs) <= 15 * 60 * 1000
        && !row.google_event_id);
      if (!lesson) {
        continue;
      }
      await setGoogleLessonEvent(current, lesson.id, event.id, connection.selected_calendar_id);
      lesson.google_event_id = event.id;
      linked += 1;
    }
    if (linked > 0) {
      await markGoogleCalendarSyncSuccess(current);
    }
    return { ok: true, data: { status: "link_complete", count: String(linked), scanned: String(events.length) } };
  });
}

export async function syncChangesFromGoogleAction(): Promise<ActionResult> {
  return handle(async () => {
    const current = await tutorContext();
    const connection = await getGoogleCalendarConnection(current);
    if (!connection) {
      throw new Error("Connect Google Calendar before synchronizing changes.");
    }
    if (connection.connection_status === "reauthorization_required") {
      throw new Error("Google authorization expired or was revoked. Reconnect your calendar.");
    }
    const now = Date.now();
    const fromIso = new Date(now - 30 * 24 * 60 * 60 * 1000).toISOString();
    const toIso = new Date(now + 180 * 24 * 60 * 60 * 1000).toISOString();
    const events = await listGoogleCalendarEvents(current, fromIso, toIso);
    const linked = events.filter((event) => event.lessonId);
    if (linked.length === 0) {
      return { ok: true, data: { status: "changes_complete", count: "0", cancelled: "0" } };
    }
    const lessonsRes = await current.supabase
      .from("lessons")
      .select("id, starts_at, ends_at, status, google_event_id")
      .eq("workspace_id", current.workspaceId)
      .in("id", linked.map((event) => event.lessonId as string));
    if (lessonsRes.error) {
      throw lessonsRes.error;
    }
    const byId = new Map((lessonsRes.data ?? []).map((row) => [row.id, row]));
    let updated = 0;
    let cancelled = 0;
    for (const event of linked) {
      const lesson = byId.get(event.lessonId as string);
      if (!lesson || lesson.google_event_id !== event.id) {
        continue;
      }
      if (event.cancelled) {
        if (lesson.status !== "cancelled") {
          const res = await current.supabase.from("lessons")
            .update({ status: "cancelled" })
            .eq("id", lesson.id).eq("workspace_id", current.workspaceId);
          if (!res.error) {
            cancelled += 1;
          }
        }
        continue;
      }
      const startChanged = event.start && new Date(event.start).getTime() !== new Date(lesson.starts_at).getTime();
      const endChanged = event.end && new Date(event.end).getTime() !== new Date(lesson.ends_at).getTime();
      if (startChanged || endChanged) {
        const res = await current.supabase.from("lessons")
          .update({
            starts_at: event.start ?? lesson.starts_at,
            ends_at: event.end ?? lesson.ends_at,
          })
          .eq("id", lesson.id).eq("workspace_id", current.workspaceId);
        if (!res.error) {
          updated += 1;
        }
      }
    }
    await markGoogleCalendarSyncSuccess(current);
    return { ok: true, data: { status: "changes_complete", count: String(updated), cancelled: String(cancelled) } };
  });
}
