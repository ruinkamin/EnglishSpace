"use server";

import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/app/actions/auth";
import {
  deleteGoogleLessonEvent,
  getGoogleCalendarConnection,
  markGoogleCalendarSyncError,
  markGoogleCalendarSyncSuccess,
  syncGoogleLessonEvent,
} from "@/lib/google-calendar";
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
        const { error } = await current.supabase.from("lessons")
          .update({ google_event_id: null, google_calendar_id: null })
          .eq("id", lesson.id)
          .eq("workspace_id", current.workspaceId);
        if (error) {
          throw error;
        }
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
