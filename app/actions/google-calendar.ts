"use server";

import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/app/actions/auth";
import {
  getGoogleCalendarConnection,
  markGoogleCalendarSyncSuccess,
  setGoogleLessonEvent,
} from "@/lib/google-calendar";
import { runGoogleCalendarSync } from "@/lib/google-sync";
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

    const summary = await runGoogleCalendarSync(current);
    revalidatePath("/dashboard/settings");
    revalidatePath("/dashboard/calendar");
    revalidatePath("/dashboard/lessons");
    return {
      ok: true,
      data: {
        status: summary.conflicts > 0 ? "sync_conflicts" : "sync_complete",
        count: String(summary.pushed),
        conflicts: String(summary.conflicts),
      },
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
    const summary = await runGoogleCalendarSync(current, { pull: true, push: false });
    revalidatePath("/dashboard/calendar");
    revalidatePath("/dashboard/lessons");
    return {
      ok: true,
      data: {
        status: "changes_complete",
        count: String(summary.updated),
        cancelled: String(summary.cancelled),
        conflicts: String(summary.conflicts),
      },
    };
  });
}
