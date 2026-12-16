import "server-only";

import type { WorkspaceContext } from "@/lib/workspace";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import {
  deleteGoogleLessonEvent,
  getGoogleCalendarConnection,
  listGoogleCalendarEvents,
  markGoogleCalendarSyncError,
  markGoogleCalendarSyncSuccess,
  setGoogleLessonEvent,
  syncGoogleLessonEvent,
} from "@/lib/google-calendar";

type SyncOwner = Pick<WorkspaceContext, "supabase" | "workspaceId" | "timezone" | "role" | "user">;

export type GoogleSyncSummary = {
  pushed: number;
  updated: number;
  cancelled: number;
  conflicts: number;
};

type LessonRow = {
  id: string;
  starts_at: string;
  ends_at: string;
  topic: string;
  status: string;
  google_event_id: string | null;
  google_calendar_id: string | null;
  updated_at: string;
  students: { full_name?: string; student_code?: string | null } | null;
};

const DAY = 24 * 60 * 60 * 1000;

async function loadLessons(
  owner: SyncOwner,
  status: string,
  fromIso?: string,
  changedSinceIso?: string,
  onlyLinked = false,
) {
  const rows: LessonRow[] = [];
  for (let offset = 0; ; offset += 200) {
    let query = owner.supabase.from("lessons")
      .select("id, starts_at, ends_at, topic, status, google_event_id, google_calendar_id, updated_at, students(full_name, student_code)")
      .eq("workspace_id", owner.workspaceId)
      .eq("status", status)
      .order("starts_at")
      .range(offset, offset + 199);
    query = status === "cancelled"
      ? query.not("google_event_id", "is", null)
      : query.gte("starts_at", fromIso ?? new Date(Date.now() - 30 * DAY).toISOString());
    if (onlyLinked) {
      query = query.not("google_event_id", "is", null);
    }
    if (changedSinceIso) {
      query = query.or(`google_event_id.is.null,updated_at.gte.${changedSinceIso}`);
    }
    const result = await query;
    if (result.error) {
      throw result.error;
    }
    rows.push(...((result.data ?? []) as unknown as LessonRow[]));
    if ((result.data ?? []).length < 200) {
      return rows;
    }
  }
}

/**
 * Pulls Google changes into English Space before pushing, so a push never
 * overwrites an edit made in Google. A lesson is only overwritten when it was
 * not modified locally since the last successful sync; otherwise it is reported
 * as a conflict and left untouched.
 */
export async function runGoogleCalendarSync(
  owner: SyncOwner,
  options: { pull?: boolean; push?: boolean } = { pull: true, push: true },
): Promise<GoogleSyncSummary> {
  const summary: GoogleSyncSummary = { pushed: 0, updated: 0, cancelled: 0, conflicts: 0 };
  const connection = await getGoogleCalendarConnection(owner);
  if (!connection || connection.connection_status === "reauthorization_required") {
    return summary;
  }

  try {
    if (options.pull !== false) {
      const events = await listGoogleCalendarEvents(
        owner,
        new Date(Date.now() - 30 * DAY).toISOString(),
        new Date(Date.now() + 180 * DAY).toISOString(),
      );
      const linked = events.filter((event) => event.lessonId);
      if (linked.length > 0) {
        const lessonsRes = await owner.supabase.from("lessons")
          .select("id, starts_at, ends_at, status, google_event_id, updated_at")
          .eq("workspace_id", owner.workspaceId)
          .in("id", linked.map((event) => event.lessonId as string));
        if (lessonsRes.error) {
          throw lessonsRes.error;
        }
        const byId = new Map((lessonsRes.data ?? []).map((row) => [row.id, row]));
        const lastSyncedMs = connection.last_synced_at
          ? new Date(connection.last_synced_at).getTime() : 0;
        for (const event of linked) {
          const lesson = byId.get(event.lessonId as string);
          if (!lesson || lesson.google_event_id !== event.id) {
            continue;
          }
          const locallyChanged = new Date(lesson.updated_at).getTime() > lastSyncedMs;
          const patch: Record<string, string> = {};
          if (event.cancelled) {
            if (lesson.status !== "cancelled") {
              patch.status = "cancelled";
            }
          } else if (event.start && event.end) {
            if (new Date(event.start).getTime() !== new Date(lesson.starts_at).getTime()) {
              patch.starts_at = event.start;
            }
            if (new Date(event.end).getTime() !== new Date(lesson.ends_at).getTime()) {
              patch.ends_at = event.end;
            }
          }
          if (Object.keys(patch).length === 0) {
            continue;
          }
          if (locallyChanged) {
            summary.conflicts += 1;
            continue;
          }
          const res = await createSupabaseAdminClient().rpc("server_apply_google_lesson_change", {
            target_workspace: owner.workspaceId,
            actor: owner.user.id,
            target_lesson: lesson.id,
            target_start: patch.starts_at ?? null,
            target_end: patch.ends_at ?? null,
            target_status: patch.status ?? null,
          });
          if (res.error) {
            // Most often the new time overlaps another lesson; leave both untouched.
            summary.conflicts += 1;
            continue;
          }
          if (patch.status === "cancelled") {
            summary.cancelled += 1;
          } else {
            summary.updated += 1;
          }
        }
      }
    }

    if (options.push !== false) {
      if (!connection.selected_calendar_can_write) {
        return summary;
      }
      // Only lessons created, changed or unlinked since the last run are pushed,
      // so a scheduled run makes a handful of Google calls instead of one per lesson.
      const changedSince = connection.last_synced_at
        ? new Date(new Date(connection.last_synced_at).getTime() - 60_000).toISOString()
        : undefined;
      const [activeLessons, cancelledLessons] = await Promise.all([
        loadLessons(owner, "confirmed", new Date(Date.now() - 7 * DAY).toISOString(), changedSince),
        loadLessons(owner, "cancelled", undefined, undefined, true),
      ]);
      for (const lesson of activeLessons) {
        const result = await syncGoogleLessonEvent(owner, {
          id: lesson.id,
          starts_at: lesson.starts_at,
          ends_at: lesson.ends_at,
          topic: lesson.topic,
          student_name: lesson.students?.full_name ?? "",
          student_id: undefined,
          student_code: lesson.students?.student_code ?? undefined,
        }, lesson.google_event_id, lesson.google_calendar_id);
        if (result.status === "synced") {
          summary.pushed += 1;
        }
      }
      for (const lesson of cancelledLessons) {
        if (!lesson.google_event_id) {
          continue;
        }
        await deleteGoogleLessonEvent(owner, lesson.google_event_id, lesson.google_calendar_id);
        await setGoogleLessonEvent(owner, lesson.id, null, null);
        summary.pushed += 1;
      }
    }

    await markGoogleCalendarSyncSuccess(owner);
    return summary;
  } catch (error) {
    await markGoogleCalendarSyncError(owner, error);
    throw error;
  }
}

/** Runs a throttled background sync for one workspace; never throws. */
export async function syncGoogleQuietly(
  owner: SyncOwner,
  minimumIntervalMinutes = 10,
): Promise<void> {
  try {
    const connection = await getGoogleCalendarConnection(owner);
    if (
      !connection ||
      connection.connection_status === "reauthorization_required" ||
      !connection.selected_calendar_can_write
    ) {
      return;
    }
    if (
      connection.last_synced_at &&
      Date.now() - new Date(connection.last_synced_at).getTime() < minimumIntervalMinutes * 60_000
    ) {
      return;
    }
    await runGoogleCalendarSync(owner);
  } catch {
    // Background sync is best effort; the stored connection status carries the error.
  }
}
