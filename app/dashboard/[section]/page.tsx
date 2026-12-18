import { after } from "next/server";
import { notFound, redirect } from "next/navigation";
import { ModulePage, type ModuleKey } from "@/components/module-page";
import type { LedgerEntry } from "@/components/ledger-panel";
import { getGoogleCalendarConnection } from "@/lib/google-calendar";
import { getWorkspaceContext } from "@/lib/workspace";
import { normalizeCurrency } from "@/lib/currency";
import { getIcalBusyPeriods, getIcalConnection } from "@/lib/ical";
import { telegramBotToken, telegramWebhookSecret } from "@/lib/telegram";
import { syncGoogleQuietly } from "@/lib/google-sync";

const sections = new Set<ModuleKey>([
  "students",
  "calendar",
  "lessons",
  "bookings",
  "homework",
  "vocabulary",
  "payments",
  "library",
  "reports",
  "messages",
  "notifications",
  "announcements",
  "settings",
  "profile",
]);

type DataRow = Record<string, unknown>;

function raise(error: { message: string } | null) {
  if (error) {
    throw new Error(error.message);
  }
}

export default async function DashboardSectionPage({
  params,
  searchParams,
}: {
  params: Promise<{ section: string }>;
  searchParams: Promise<{ calendar?: string }>;
}) {
  const [{ section: rawSection }, { calendar }] = await Promise.all([params, searchParams]);
  // /dashboard/finances is the single financial workspace: it renders the
  // payments/balances module under the new navigation label.
  const sectionAliases: Record<string, ModuleKey> = { finances: "payments" };
  const section = sectionAliases[rawSection] ?? (rawSection as ModuleKey);
  if (!sections.has(section)) {
    notFound();
  }
  const current = await getWorkspaceContext();
  if (!current) {
    redirect("/login");
  }
  if (current.role === "parent") {
    redirect("/dashboard");
  }
  if (current.role !== "tutor" && ["students", "bookings", "settings", "profile"].includes(section)) {
    redirect("/dashboard");
  }

  const { supabase, workspaceId, role, user } = current;
  const tutor = role === "tutor";
  if (tutor) {
    // Background Google refresh, at most once per 10 minutes (see lib/google-sync).
    after(() => syncGoogleQuietly(current));
  }
  let students: DataRow[] = [];
  let studentId: string | null = null;
  if (tutor) {
    const withPrice = await supabase.from("students")
      .select("id, full_name, status, lesson_price")
      .eq("workspace_id", workspaceId)
      .eq("status", "active")
      .order("full_name");
    if (!withPrice.error) {
      students = withPrice.data ?? [];
    } else {
      const result = await supabase.from("students")
        .select("id, full_name, status")
        .eq("workspace_id", workspaceId)
        .eq("status", "active")
        .order("full_name");
      raise(result.error);
      students = result.data ?? [];
    }
  } else {
    const result = await supabase.from("students")
      .select("id")
      .eq("workspace_id", workspaceId)
      .eq("auth_user_id", user.id)
      .maybeSingle();
    raise(result.error);
    studentId = result.data?.id ?? null;
  }

  let records: DataRow[] = [];
  let paymentBalances: { student_id: string; full_name: string; paid_lessons: number | null; used_lessons: number; remaining: number | null; currency: string; lesson_price: number | null; paid_total: number; money_remainder: number }[] = [];
  let paymentDetails: DataRow[] = [];
  let ledgerEntries: LedgerEntry[] = [];
  let ledgerCurrency = "UAH";
  let ledgerEnabled = false;
  let books: DataRow[] = [];
  let conversationStudents: DataRow[] = [];
  let studentLessonsPerWeek: number | null = null;
  let paymentTemplate = "";
  let teacherProfile: DataRow | null = null;
  let inviteCode = "";
  let icalStatus: DataRow | null = null;
  let icalBusyPeriods: { start: string; end: string }[] = [];
  let publicCalendarId = "";
  let availability: DataRow[] = [];
  let blockedPeriods: DataRow[] = [];
  let calendarBookings: DataRow[] = [];
  let attendanceRecords: DataRow[] = [];
  let aiReports: DataRow[] = [];
  let settings: DataRow | null = null;
  let googleConnection = null;
  let telegram: { configured: boolean; linked: boolean; enabled: boolean; pendingCode: string } | null = null;


  {
    // Public Google Calendar id (migration 006). Tolerated when the column
    // does not exist yet: the embed panel simply stays hidden.
    const publicCalendarResult = await supabase
      .from("workspaces")
      .select("public_calendar_id")
      .eq("id", workspaceId)
      .maybeSingle();
    if (!publicCalendarResult.error) {
      publicCalendarId = String(publicCalendarResult.data?.public_calendar_id ?? "");
    }
  }

  if (section === "students") {
    const baseColumns = "id, auth_user_id, student_code, full_name, email, english_level, learning_goals, ai_enabled, status, created_at";
    // Migration 005 columns are optional until applied: fall back to the base
    // columns instead of failing the whole page with a server error.
    const result = await supabase.from("students")
      .select(`${baseColumns}, lesson_price, lesson_minutes, needs_setup`)
      .eq("workspace_id", workspaceId)
      .order("created_at", { ascending: false });
    if (result.error) {
      const fallback = await supabase.from("students")
        .select(baseColumns)
        .eq("workspace_id", workspaceId)
        .order("created_at", { ascending: false });
      raise(fallback.error);
      records = fallback.data ?? [];
    } else {
      records = result.data ?? [];
    }

    {
      const weeklyResult = await supabase.from("students")
        .select("id, lessons_per_week, main_book_id")
        .eq("workspace_id", workspaceId);
      if (!weeklyResult.error) {
        const byId = new Map((weeklyResult.data ?? []).map((row) => [String(row.id), row]));
        records = records.map((row) => ({
          ...row,
          lessons_per_week: byId.get(String(row.id))?.lessons_per_week ?? null,
          main_book_id: byId.get(String(row.id))?.main_book_id ?? null,
        }));
      }
    }

    const notesResult = await supabase.from("student_private_notes")
      .select("id, student_id, body, created_at")
      .eq("workspace_id", workspaceId)
      .order("created_at", { ascending: false });
    raise(notesResult.error);
    const notesByStudent = new Map<string, DataRow[]>();
    for (const note of notesResult.data ?? []) {
      const studentNotes = notesByStudent.get(note.student_id) ?? [];
      studentNotes.push(note);
      notesByStudent.set(note.student_id, studentNotes);
    }
    records = records.map((student) => ({
      ...student,
      private_notes: notesByStudent.get(student.id as string) ?? [],
    }));

    {
      // Nearest upcoming lesson per student, for the students list.
      const upcoming = await supabase.from("lessons")
        .select("student_id, starts_at, ends_at")
        .eq("workspace_id", workspaceId)
        .in("status", ["confirmed", "pending"])
        .gte("starts_at", new Date().toISOString())
        .order("starts_at", { ascending: true });
      if (upcoming.error) {
        console.error("students next lesson load", upcoming.error.message);
      } else {
        const nextByStudent = new Map<string, string>();
        for (const lesson of upcoming.data ?? []) {
          const sid = String(lesson.student_id ?? "");
          if (sid && !nextByStudent.has(sid)) nextByStudent.set(sid, String(lesson.starts_at));
        }
        records = records.map((student) => ({
          ...student,
          next_lesson_at: nextByStudent.get(String(student.id)) ?? null,
        }));
      }
    }
  }

  if (section === "calendar") {
    let result = await supabase.from("lessons")
      .select("id, starts_at, ends_at, topic, status, meeting_url, students(id, full_name), attendance(status)")
      .eq("workspace_id", workspaceId)
      .eq("status", "confirmed")
      // eslint-disable-next-line react-hooks/purity -- server component, query window start
      .gte("starts_at", new Date(Date.now() - 14 * 86_400_000).toISOString())
      .order("starts_at")
      .limit(200);
    if (result.error) {
      console.error("calendar lessons load (with meeting_url)", result.error.message);
      result = (await supabase.from("lessons")
        .select("id, starts_at, ends_at, topic, status, students(id, full_name), attendance(status)")
        .eq("workspace_id", workspaceId)
        .eq("status", "confirmed")
        // eslint-disable-next-line react-hooks/purity -- server component, query window start
        .gte("starts_at", new Date(Date.now() - 14 * 86_400_000).toISOString())
        .order("starts_at")
        .limit(200)) as typeof result;
      if (result.error) { console.error("calendar lessons load", result.error.message); }
    }
    records = result.error ? [] : result.data ?? [];

    const availabilityResult = await supabase.from("availability")
      .select("id, weekday, starts_at, ends_at, lesson_minutes, break_minutes")
      .eq("workspace_id", workspaceId)
      .eq("is_enabled", true)
      .order("weekday")
      .order("starts_at");
    if (availabilityResult.error) { console.error("availability load", availabilityResult.error.message); }
    availability = availabilityResult.error ? [] : availabilityResult.data ?? [];

    if (tutor) {
      const blockedResult = await supabase.from("blocked_periods")
        .select("id, starts_at, ends_at, reason")
        .eq("workspace_id", workspaceId)
        .gte("ends_at", new Date().toISOString())
        .order("starts_at")
        .limit(30);
      if (blockedResult.error) { console.error("blocked periods load", blockedResult.error.message); }
      blockedPeriods = blockedResult.error ? [] : blockedResult.data ?? [];
    }
  }

  if (section === "calendar") {
    const bookingsResult = await supabase.from("bookings")
      .select("id, starts_at, ends_at, status, student_id, students(full_name)")
      .eq("workspace_id", workspaceId)
      .in("status", ["pending", "confirmed"])
      // eslint-disable-next-line react-hooks/purity -- server component, query window start
      .gte("starts_at", new Date(Date.now() - 14 * 86_400_000).toISOString())
      .order("starts_at")
      .limit(200);
    if (!bookingsResult.error) {
      calendarBookings = bookingsResult.data ?? [];
    }
  }

  if (section === "lessons") {
    let result = await supabase.from("lessons")
      .select("id, starts_at, ends_at, topic, status, meeting_url, students(id, full_name), attendance(status, marked_at)")
      .eq("workspace_id", workspaceId)
      .order("starts_at", { ascending: false })
      .limit(100);
    if (result.error) {
      console.error("lessons load (with meeting_url)", result.error.message);
      result = (await supabase.from("lessons")
        .select("id, starts_at, ends_at, topic, status, students(id, full_name), attendance(status, marked_at)")
        .eq("workspace_id", workspaceId)
        .order("starts_at", { ascending: false })
        .limit(100)) as typeof result;
      if (result.error) { console.error("lessons load", result.error.message); }
    }
    records = result.error ? [] : result.data ?? [];

    if (!tutor && studentId) {
      const attendanceResult = await supabase.from("attendance")
        .select("id, status, marked_at, lessons(starts_at)")
        .eq("workspace_id", workspaceId)
        .eq("student_id", studentId)
        .order("marked_at", { ascending: false })
        .limit(90);
      raise(attendanceResult.error);
      attendanceRecords = attendanceResult.data ?? [];
      const weeklyResult = await supabase.from("students")
        .select("lessons_per_week").eq("id", studentId).maybeSingle();
      if (!weeklyResult.error) {
        studentLessonsPerWeek = typeof weeklyResult.data?.lessons_per_week === "number" ? weeklyResult.data.lessons_per_week : null;
      }
    } else if (tutor) {
      const reportsResult = await supabase.from("ai_reports")
        .select("id, student_id, report_type, content, status, created_at")
        .eq("workspace_id", workspaceId)
        .order("created_at", { ascending: false })
        .limit(50);
      raise(reportsResult.error);
      aiReports = reportsResult.data ?? [];
    }
  }

  if (section === "bookings") {
    const query = supabase.from("bookings")
      .select("id, starts_at, ends_at, status, student_message, tutor_message, students(id, full_name)")
      .eq("workspace_id", workspaceId)
      .order("starts_at", { ascending: false })
      .limit(100);
    if (tutor) {
      const [bookingResult, cancellationResult] = await Promise.all([
        query,
        supabase.from("cancellation_requests")
          .select("id, lesson_id, student_id, reason, status, created_at, students(id, full_name), lessons(starts_at)")
          .eq("workspace_id", workspaceId)
          .order("created_at", { ascending: false })
          .limit(100),
      ]);
      if (bookingResult.error) { console.error("bookings load", bookingResult.error.message); }
      if (cancellationResult.error) { console.error("cancellation requests load", cancellationResult.error.message); }
      records = [
        ...(bookingResult.data ?? []).map((booking) => ({ ...booking, record_type: "booking" })),
        ...(cancellationResult.data ?? []).map((request) => {
          const lessonRelation = request.lessons as { starts_at?: string } | null;
          return {
            ...request,
            starts_at: lessonRelation?.starts_at ?? "",
            record_type: "cancellation",
          };
        }),
      ];
    } else {
      const result = await query.eq("student_id", studentId ?? "");
      if (result.error) { console.error("student bookings load", result.error.message); }
      records = result.error ? [] : result.data ?? [];
    }
  }

  if (section === "homework") {
    if (tutor) {
      const [assignments, submissions] = await Promise.all([
        supabase.from("homework")
          .select("id, title, instructions, due_at, status, students(id, full_name)")
          .eq("workspace_id", workspaceId)
          .order("created_at", { ascending: false })
          .limit(100),
        supabase.from("homework_submissions")
          .select("id, homework_id, answer_text, feedback, status, submitted_at, homework(title, instructions), students(id, full_name)")
          .eq("workspace_id", workspaceId)
          .order("submitted_at", { ascending: false })
          .limit(100),
      ]);
      raise(assignments.error ?? submissions.error);
      records = [
        ...(assignments.data ?? []).map((assignment) => ({ ...assignment, record_type: "assignment" })),
        ...(submissions.data ?? []).map((submission) => ({
          ...submission,
          submission_id: submission.id,
          record_type: "submission",
        })),
      ];
    } else if (studentId) {
      const result = await supabase.from("homework")
        .select("id, title, instructions, due_at, status, homework_submissions(id, answer_text, feedback, status, submitted_at)")
        .eq("workspace_id", workspaceId)
        .eq("student_id", studentId)
        .order("created_at", { ascending: false })
        .limit(100);
      raise(result.error);
      records = (result.data ?? []).map((assignment) => {
        const submission = Array.isArray(assignment.homework_submissions)
          ? assignment.homework_submissions[0]
          : null;
        return {
          ...assignment,
          homework_id: assignment.id,
          answer_text: submission?.answer_text ?? "",
          feedback: submission?.feedback ?? "",
          status: submission?.status ?? assignment.status,
        };
      });
    }
  }

  if (section === "homework") {
    const [refsResult, itemsResult] = await Promise.all([
      supabase.from("homework").select("id, page_ref, library_item_id").eq("workspace_id", workspaceId),
      supabase.from("library_items").select("id, title, item_type").eq("workspace_id", workspaceId).order("title"),
    ]);
    const titleById = new Map<string, string>();
    if (!itemsResult.error) {
      books = itemsResult.data ?? [];
      for (const item of books) {
        titleById.set(String(item.id), String(item.title ?? ""));
      }
    }
    books = books.filter((item) => item.item_type !== "folder");
    if (!refsResult.error) {
      const refById = new Map((refsResult.data ?? []).map((row) => [String(row.id), row]));
      records = records.map((row) => {
        const ref = refById.get(String(row.id));
        if (!ref) return row;
        const libraryItemId = ref.library_item_id ? String(ref.library_item_id) : "";
        return {
          ...row,
          page_ref: String(ref.page_ref ?? ""),
          library_item_id: libraryItemId || null,
          book_title: libraryItemId ? (titleById.get(libraryItemId) ?? "") : "",
        };
      });
    }
  }

  if (section === "vocabulary") {
    const query = supabase.from("vocabulary")
      .select("id, student_id, term, translation, example, category, learned, students(id, full_name)")
      .eq("workspace_id", workspaceId)
      .order("term");
    const result = tutor ? await query : await query.eq("student_id", studentId ?? "");
    raise(result.error);
    records = result.data ?? [];
  }

  if (section === "payments") {
    if (tutor) {
      const [payments, confirmations] = await Promise.all([
        supabase.from("payments")
          .select("*, students(id, full_name)")
          .eq("workspace_id", workspaceId)
          .order("created_at", { ascending: false })
          .limit(1000),
        supabase.from("payment_confirmations")
          .select("*, students(id, full_name)")
          .eq("workspace_id", workspaceId)
          .order("created_at", { ascending: false })
          .limit(100),
      ]);
      raise(payments.error ?? confirmations.error);
      records = [
        ...(payments.data ?? []).map((payment) => ({ ...payment, record_type: "payment" })),
        ...(confirmations.data ?? []).map((confirmation) => ({
          ...confirmation,
          currency: normalizeCurrency((confirmation as DataRow).currency),
          description: confirmation.details,
          record_type: "confirmation",
        })),
      ];
    } else if (studentId) {
      const [payments, confirmations] = await Promise.all([
        supabase.from("payments")
          .select("*, students(id, full_name)")
          .eq("workspace_id", workspaceId)
          .eq("student_id", studentId)
          .order("created_at", { ascending: false }),
        supabase.from("payment_confirmations")
          .select("*, students(id, full_name)")
          .eq("workspace_id", workspaceId)
          .eq("student_id", studentId)
          .order("created_at", { ascending: false }),
      ]);
      raise(payments.error ?? confirmations.error);
      records = [
        ...(payments.data ?? []).map((payment) => ({ ...payment, record_type: "payment" })),
        ...(confirmations.data ?? []).map((confirmation) => ({
          ...confirmation,
          currency: normalizeCurrency((confirmation as DataRow).currency),
          description: confirmation.details,
          record_type: "confirmation",
        })),
      ];
    }

    // Confirmed confirmations already produced a payment row (migration 014):
    // show that payment once and move its receipt over to it.
    const receiptByPayment = new Map<string, DataRow>();
    for (const row of records) {
      if (row.record_type === "confirmation" && String(row.status ?? "") === "confirmed") {
        const key = String(row.payment_id ?? "");
        if (key) receiptByPayment.set(key, row);
      }
    }
    records = records
      .filter((row) => row.record_type !== "confirmation" || row.status === "pending")
      .map((row) => {
        if (row.record_type !== "payment") return row;
        const conf = receiptByPayment.get(String(row.id ?? ""));
        if (!conf) return row;
        return {
          ...row,
          receipt_path: conf.receipt_path ?? "",
          receipt_confirmation_id: conf.id ?? null,
        };
      });
  }

  if (section === "payments") {
    const [settingsResult, attendanceResult] = await Promise.all([
      supabase.from("workspace_settings").select("price_per_lesson, currency").eq("workspace_id", workspaceId).maybeSingle(),
      supabase.from("attendance").select("student_id, status").eq("workspace_id", workspaceId).eq("status", "attended").limit(1000),
    ]);
    raise(settingsResult.error ?? attendanceResult.error);
    const price = Number(settingsResult.data?.price_per_lesson ?? 0);
    const currency = normalizeCurrency(settingsResult.data?.currency);
    {
      const detailsResult = await supabase.from("workspace_settings")
        .select("payment_details").eq("workspace_id", workspaceId).maybeSingle();
      if (!detailsResult.error && Array.isArray(detailsResult.data?.payment_details)) {
        paymentDetails = detailsResult.data.payment_details as DataRow[];
      }
    }
    let ownPrice: number | null = null;
    if (!tutor && studentId) {
      const ownResult = await supabase.from("students")
        .select("lesson_price").eq("id", studentId).maybeSingle();
      if (!ownResult.error) {
        ownPrice = typeof ownResult.data?.lesson_price === "number" ? ownResult.data.lesson_price : null;
      }
    }
    const balanceNames = new Map<string, string>();
    for (const row of records) {
      const sid = String(row.student_id ?? "");
      const rel = row.students as { full_name?: string } | null;
      if (sid && rel?.full_name) { balanceNames.set(sid, rel.full_name); }
    }
    const balanceStudents = tutor ? students : studentId ? [{ id: studentId, full_name: balanceNames.get(studentId) ?? "" }] : [];
    paymentBalances = balanceStudents.map((student) => {
      const sid = String(student.id);
      const paid = records.filter((r) => String(r.student_id ?? "") === sid && r.record_type === "payment" && r.status === "confirmed")
        .reduce((sum, r) => sum + Number(r.amount ?? 0), 0);
      const used = (attendanceResult.data ?? []).filter((a) => String(a.student_id) === sid).length;
      const rawStudentPrice = (student as { lesson_price?: unknown }).lesson_price;
      const studentPrice = typeof rawStudentPrice === "number" && rawStudentPrice > 0
        ? rawStudentPrice
        : (ownPrice !== null && ownPrice > 0 ? ownPrice : price);
      const paidLessons = studentPrice > 0 ? Math.floor(paid / studentPrice) : null;
      const moneyRemainder = studentPrice > 0 && paidLessons !== null
        ? Math.round((paid - paidLessons * studentPrice) * 100) / 100
        : paid;
      return {
        student_id: sid,
        full_name: String(student.full_name || balanceNames.get(sid) || ""),
        paid_lessons: paidLessons,
        used_lessons: used,
        remaining: paidLessons === null ? null : paidLessons - used,
        currency,
        lesson_price: studentPrice > 0 ? studentPrice : null,
        paid_total: paid,
        money_remainder: moneyRemainder,
      };
    });
    ledgerCurrency = currency;
    {
      // The ledger is the source of truth once migration 014 is applied. Load the
      // whole history in pages so totals and balances are never cut at one page.
      const rows: DataRow[] = [];
      let ledgerAvailable = true;
      for (let from = 0; from < 10000; from += 1000) {
        let pageQuery = supabase.from("ledger_entries")
          .select("id, student_id, kind, amount, currency, description, lesson_id, payment_id, created_at, students(full_name)")
          .eq("workspace_id", workspaceId)
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .range(from, from + 999);
        if (!tutor) {
          pageQuery = pageQuery.eq("student_id", studentId ?? "");
        }
        const pageResult = await pageQuery;
        if (pageResult.error) {
          if (/ledger_entries|does not exist|schema cache|Could not find/i.test(pageResult.error.message)) {
            ledgerAvailable = false;
          } else {
            raise(pageResult.error);
          }
          break;
        }
        rows.push(...(pageResult.data ?? []));
        if (!pageResult.data || pageResult.data.length < 1000) break;
      }
      if (ledgerAvailable) {
        ledgerEnabled = true;
        ledgerEntries = rows.map((row) => {
          const rel = row.students as { full_name?: string } | null;
          return { ...(row as unknown as LedgerEntry), student_name: rel?.full_name ?? "" };
        });
        const balanceByStudent = new Map<string, Map<string, number>>();
        for (const entry of ledgerEntries) {
          const perCurrency = balanceByStudent.get(entry.student_id) ?? new Map<string, number>();
          const cur = String(entry.currency || currency);
          perCurrency.set(cur, (perCurrency.get(cur) ?? 0) + Number(entry.amount ?? 0));
          balanceByStudent.set(entry.student_id, perCurrency);
        }
        paymentBalances = paymentBalances.map((balance) => {
          const net = Math.round((balanceByStudent.get(balance.student_id)?.get(currency) ?? 0) * 100) / 100;
          const price = Number(balance.lesson_price ?? 0);
          const paidLessons = price > 0 ? Math.floor(Math.max(net, 0) / price) : null;
          const moneyRemainder = price > 0 && paidLessons !== null
            ? Math.round((Math.max(net, 0) - paidLessons * price) * 100) / 100
            : Math.max(net, 0);
          return {
            ...balance,
            paid_total: net,
            paid_lessons: paidLessons,
            remaining: paidLessons,
            money_remainder: moneyRemainder,
          };
        });
      }
    }
    const receiptRecords = records.filter((r) => typeof r.receipt_path === "string" && r.receipt_path);
    if (receiptRecords.length > 0) {
      const signed = await Promise.all(
        receiptRecords.map((r) => {
          const path = String(r.receipt_path);
          return supabase.storage.from("payment-receipts").createSignedUrl(path, 3600);
        }),
      );
      const urlByRecord = new Map<string, string>();
      receiptRecords.forEach((r, index) => {
        const url = signed[index]?.data?.signedUrl;
        if (url) urlByRecord.set(`${String(r.record_type)}:${String(r.id)}`, url);
      });
      records = records.map((r) => {
        const url = urlByRecord.get(`${String(r.record_type)}:${String(r.id)}`);
        return url ? { ...r, receipt_url: url } : r;
      });
    }
    records = [...records].sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
  }

  if (section === "library") {
    if (tutor) {
      const result = await supabase.from("library_items")
        .select("id, parent_id, title, item_type, storage_path, mime_type, file_size, created_at")
        .eq("workspace_id", workspaceId)
        .order("created_at", { ascending: false })
        .limit(100);
      raise(result.error);
      records = result.data ?? [];
    } else if (studentId) {
      const result = await supabase.from("library_assignments")
        .select("library_items(id, parent_id, title, item_type, storage_path, mime_type, file_size)")
        .eq("workspace_id", workspaceId)
        .eq("student_id", studentId);
      raise(result.error);
      records = (result.data ?? []).flatMap((assignment) => {
        const relation = assignment.library_items;
        const item = Array.isArray(relation)
          ? relation[0] as DataRow | undefined
          : relation as DataRow | null;
        return item ? [item] : [];
      });
    }

    records = await Promise.all(records.map(async (item) => {
      const path = item.storage_path;
      if (typeof path !== "string" || !path) {
        return item;
      }
      const { data, error } = await supabase.storage.from("workspace-files").createSignedUrl(path, 10 * 60);
      raise(error);
      if (!data) {
        throw new Error("Не удалось создать защищённую ссылку на файл.");
      }
      return { ...item, signed_url: data.signedUrl };
    }));
  }

  if (section === "reports") {
    const query = supabase.from("monthly_reports")
      .select("id, student_id, report_month, title, body, status, published_at, students(id, full_name)")
      .eq("workspace_id", workspaceId)
      .order("report_month", { ascending: false });
    const result = tutor ? await query : await query.eq("student_id", studentId ?? "").eq("status", "published");
    raise(result.error);
    records = result.data ?? [];
  }

  if (section === "messages") {
    const result = await supabase.from("messages")
      .select("id, sender_id, recipient_id, subject, body, read_at, created_at")
      .eq("workspace_id", workspaceId)
      .or(`sender_id.eq.${user.id},recipient_id.eq.${user.id}`)
      .order("created_at", { ascending: true })
      .limit(300);
    if (result.error) { console.error("messages load", result.error.message); }
    records = result.error ? [] : (result.data ?? []).map((message) => ({ ...message, current_user_id: user.id }));
    if (tutor) {
      const peopleResult = await supabase.from("students")
        .select("id, full_name, auth_user_id")
        .eq("workspace_id", workspaceId)
        .eq("status", "active")
        .not("auth_user_id", "is", null)
        .order("full_name");
      if (!peopleResult.error) {
        conversationStudents = peopleResult.data ?? [];
      }
    }
  }

  if (section === "announcements" && tutor) {
    const ann = await supabase.from("announcements")
      .select("id, title, body, audience_student_ids, valid_from, valid_until, created_at")
      .eq("workspace_id", workspaceId).order("created_at", { ascending: false }).limit(100);
    records = ann.error ? [] : ann.data ?? [];
  }

  if (section === "notifications") {
    const result = await supabase.from("notifications")
      .select("id, title, body, kind, read_at, created_at, translation_key, translation_params")
      .eq("recipient_id", user.id)
      .order("created_at", { ascending: false })
      .limit(100);
    if (result.error) { console.error("notifications load", result.error.message); }
    records = result.error ? [] : result.data ?? [];
  }

  if (section === "profile") {
    const [profileResult, settingsResult] = await Promise.all([
      supabase.from("profiles").select("*").eq("id", user.id).maybeSingle(),
      supabase.from("workspace_settings").select("*").eq("workspace_id", workspaceId).maybeSingle(),
    ]);
    raise(profileResult.error ?? settingsResult.error);
    // student_invite_code exists only after migration 005; tolerate its absence.
    const workspaceResult = await supabase.from("workspaces").select("student_invite_code").eq("id", workspaceId).maybeSingle();
    if (workspaceResult.error) {
    }
    teacherProfile = profileResult.data ? { ...profileResult.data, email: user.email ?? "" } : null;
    settings = settingsResult.data;
    inviteCode = String(workspaceResult.data?.student_invite_code ?? "");
  }

  if (section === "settings") {
    const [settingsResult, availabilityResult] = await Promise.all([
      supabase.from("workspace_settings").select("*").eq("workspace_id", workspaceId).maybeSingle(),
      supabase.from("availability").select("id, weekday, starts_at, ends_at, lesson_minutes, break_minutes, is_enabled")
        .eq("workspace_id", workspaceId).order("weekday").order("starts_at"),
    ]);
    raise(settingsResult.error ?? availabilityResult.error);
    settings = settingsResult.data;
    availability = availabilityResult.data ?? [];
    const templateResult = await supabase.from("message_templates")
      .select("body").eq("workspace_id", workspaceId).eq("category", "payment_reminder").maybeSingle();
    raise(templateResult.error);
    paymentTemplate = String(templateResult.data?.body ?? "");
    googleConnection = await getGoogleCalendarConnection(current);
    if (Array.isArray(settings?.payment_details)) {
      paymentDetails = settings.payment_details as DataRow[];
    }
    icalStatus = (await getIcalConnection(workspaceId)) as DataRow | null;
    icalBusyPeriods = await getIcalBusyPeriods(workspaceId);
    const [telegramLinkResult, telegramCodeResult] = await Promise.all([
      supabase.from("telegram_links").select("notifications_enabled")
        .eq("workspace_id", workspaceId).eq("user_id", user.id).maybeSingle(),
      supabase.from("telegram_link_codes").select("code, expires_at")
        .eq("workspace_id", workspaceId).eq("user_id", user.id).gt("expires_at", new Date().toISOString())
        .order("expires_at", { ascending: false }).limit(1).maybeSingle(),
    ]);
    telegram = {
      configured: Boolean(telegramBotToken() && telegramWebhookSecret()),
      linked: !telegramLinkResult.error && Boolean(telegramLinkResult.data),
      enabled: Boolean(telegramLinkResult.data?.notifications_enabled),
      pendingCode: (!telegramCodeResult.error && telegramCodeResult.data?.code ? String(telegramCodeResult.data.code) : ""),
    };
  }

  return (
    <ModulePage
      section={section}
      headingKey={rawSection === "finances" ? "finances" : section}
      role={role}
      records={records}
      students={students as { id: string; full_name: string; status?: string; lesson_price?: number | null }[]}
      settings={settings}
      availability={availability}
      blockedPeriods={blockedPeriods}
      calendarBookings={calendarBookings}
      attendanceRecords={attendanceRecords}
      aiReports={aiReports}
      googleConnection={googleConnection}
      telegram={telegram}
      googleStatus={calendar}
      paymentBalances={paymentBalances}
      ledgerEntries={ledgerEntries}
      ledgerCurrency={ledgerCurrency}
      ledgerEnabled={ledgerEnabled}
      paymentTemplate={paymentTemplate}
      teacherProfile={teacherProfile}
      inviteCode={inviteCode}
      icalStatus={icalStatus}
      icalBusyPeriods={icalBusyPeriods}
      publicCalendarId={publicCalendarId}
      paymentDetails={paymentDetails}
      books={books}
      conversationStudents={conversationStudents}
      studentLessonsPerWeek={studentLessonsPerWeek}
    />
  );
}
