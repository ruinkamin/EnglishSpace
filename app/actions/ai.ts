"use server";

import OpenAI from "openai";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/app/actions/auth";
import type { Locale } from "@/lib/i18n/messages";
import { getWorkspaceContext, requireTutor } from "@/lib/workspace";

function field(data: FormData, key: string, label: string, maxLength: number) {
  const entry = data.get(key);
  if (typeof entry !== "string" || !entry.trim()) {
    throw new Error(`Заполните поле «${label}».`);
  }
  const result = entry.trim();
  if (result.length > maxLength) {
    throw new Error(`Поле «${label}» превышает допустимую длину.`);
  }
  return result;
}

async function aiContext() {
  const context = await getWorkspaceContext();
  if (!context) {
    throw new Error("Сессия истекла. Войдите снова.");
  }
  requireTutor(context.role);
  if (!process.env.AI_API_KEY && !process.env.OPENAI_API_KEY) {
    throw new Error("ИИ не настроен: добавьте AI_API_KEY (или OPENAI_API_KEY) в серверное окружение Vercel.");
  }

  const { data: settings, error } = await context.supabase.from("workspace_settings")
    .select("ai_enabled").eq("workspace_id", context.workspaceId).maybeSingle();
  if (error) {
    throw error;
  }
  if (!settings?.ai_enabled) {
    throw new Error("Сначала включите ИИ в настройках пространства.");
  }
  return context;
}

async function createDraftReport(
  context: NonNullable<Awaited<ReturnType<typeof getWorkspaceContext>>>,
  studentId: string,
  reportType: "homework_check" | "lesson_analysis",
  content: Record<string, string>,
  lessonId?: string,
) {
  const { error } = await context.supabase.from("ai_reports").insert({
    workspace_id: context.workspaceId,
    student_id: studentId,
    lesson_id: lessonId ?? null,
    report_type: reportType,
    content,
    status: "draft",
    created_by: context.user.id,
  });
  if (error) {
    throw error;
  }
  revalidatePath("/dashboard/homework");
  revalidatePath("/dashboard/lessons");
  return { ok: true, message: "Черновик ИИ сохранён только для преподавателя.", data: { review: content.review } } as const;
}

function responseLanguage(language: Locale) {
  const names: Record<Locale, string> = {
    en: "English",
    uk: "Ukrainian",
    ru: "Russian",
    de: "German",
    pl: "Polish",
    es: "Spanish",
  };
  return names[language];
}

export async function checkHomeworkWithAIAction(data: FormData): Promise<ActionResult> {
  try {
    const context = await aiContext();
    const homeworkId = field(data, "homework_id", "Задание", 80);
    const answer = typeof data.get("answer_text") === "string" ? String(data.get("answer_text")).trim().slice(0, 12000) : "";
    const answerKey = typeof data.get("answer_key") === "string" ? String(data.get("answer_key")).trim().slice(0, 8000) : "";
    const image = data.get("image");
    const hasImage = image instanceof File && image.size > 0;
    if (!answer && !hasImage) {
      throw new Error("Добавьте текстовый ответ или фотографию задания.");
    }
    if (hasImage && (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(image.type) || image.size > 10 * 1024 * 1024)) {
      throw new Error("Выберите JPG, PNG, WEBP или GIF размером не более 10 МБ.");
    }

    const { data: homework, error } = await context.supabase.from("homework")
      .select("id, student_id, title, instructions, students(full_name, ai_enabled)")
      .eq("id", homeworkId)
      .eq("workspace_id", context.workspaceId)
      .maybeSingle();
    if (error) {
      throw error;
    }
    if (!homework) {
      throw new Error("Задание не найдено в вашем пространстве.");
    }
    const student = homework.students as { full_name?: string; ai_enabled?: boolean } | null;
    if (!student?.ai_enabled) {
      throw new Error("Сначала разрешите ИИ для этого ученика в его профиле.");
    }

    const client = new OpenAI({ apiKey: process.env.AI_API_KEY ?? process.env.OPENAI_API_KEY });
    const prompt = [
      `Ученик: ${student.full_name ?? "не указано"}`,
      `Задание: ${homework.title}`,
      `Инструкция: ${homework.instructions || "не указана"}`,
      `Ключ ответа: ${answerKey || "не предоставлен"}`,
      `Ответ ученика:\n${answer || "Ответ приложен изображением."}`,
    ].join("\n\n");
    const content: Array<
      | { type: "input_text"; text: string }
      | { type: "input_image"; image_url: string; detail: "auto" }
    > = [
      { type: "input_text", text: prompt },
    ];
    if (hasImage) {
      const base64 = Buffer.from(await image.arrayBuffer()).toString("base64");
      content.push({ type: "input_image", image_url: `data:${image.type};base64,${base64}`, detail: "auto" });
    }
    const response = await client.responses.create({
      model: process.env.OPENAI_MODEL || "gpt-4.1-mini",
      input: [
        {
          role: "system",
          content: `Ты помощник преподавателя английского языка. Проверь ответ ученика по заданию и, если указан, ключу. Укажи корректные места, конкретные ошибки, объяснения и предложения исправлений. Не выдумывай ожидаемый ответ, явно отмечай неопределённость. Верни структурированный, краткий черновик. Это рекомендация для преподавателя, не окончательная оценка. Output language: ${responseLanguage(context.preferredLanguage)}.`,
        },
        {
          role: "user",
          content,
        },
      ],
    });
    const review = response.output_text.trim();
    if (!review) {
      throw new Error("ИИ не вернул текст проверки. Попробуйте ещё раз.");
    }

    return await createDraftReport(context, homework.student_id, "homework_check", {
      homework_id: homework.id,
      homework_title: homework.title,
      answer,
      answer_key: answerKey,
      image_name: hasImage ? image.name.slice(0, 200) : "",
      review,
    });
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Не удалось проверить задание.",
    };
  }
}

export async function analyzeLessonTranscriptAction(data: FormData): Promise<ActionResult> {
  try {
    const context = await aiContext();
    const lessonId = field(data, "lesson_id", "Занятие", 80);
    const transcript = field(data, "transcript", "Транскрипт", 20000);
    const { data: lesson, error } = await context.supabase.from("lessons")
      .select("id, student_id, topic, students(full_name, ai_enabled)")
      .eq("id", lessonId)
      .eq("workspace_id", context.workspaceId)
      .maybeSingle();
    if (error) {
      throw error;
    }
    if (!lesson) {
      throw new Error("Занятие не найдено в вашем пространстве.");
    }
    const student = lesson.students as { full_name?: string; ai_enabled?: boolean } | null;
    if (!student?.ai_enabled) {
      throw new Error("Сначала разрешите ИИ для этого ученика в его профиле.");
    }

    const client = new OpenAI({ apiKey: process.env.AI_API_KEY ?? process.env.OPENAI_API_KEY });
    const response = await client.responses.create({
      model: process.env.OPENAI_MODEL || "gpt-4.1-mini",
      input: [
        {
          role: "system",
          content: `Ты помощник преподавателя английского языка. Анализируй только предоставленный транскрипт. Составь приватный черновик: темы, новые слова, повторяющиеся ошибки с примерами, возможные исправления и рекомендации для следующего урока. Приблизительную долю речи ученика оценивай только если транскрипт явно размечен по говорящим, иначе сообщи, что определить её нельзя. Не выдумывай факты и не публикуй отчёт ученику. В конце добавь блок json {\"vocabulary\":[{\"term\":\"слово или фраза\",\"translation\":\"перевод\",\"example\":\"пример с этим словом\"}]} — только новые английские слова и выражения из транскрипта (без транскрипций). Output language: ${responseLanguage(context.preferredLanguage)}.`,
        },
        {
          role: "user",
          content: `Ученик: ${student.full_name ?? "не указано"}\nТема: ${lesson.topic || "не указана"}\n\nТранскрипт:\n${transcript}`,
        },
      ],
    });
    const review = response.output_text.trim();
    if (!review) {
      throw new Error("ИИ не вернул анализ. Попробуйте ещё раз.");
    }
    return await createDraftReport(context, lesson.student_id, "lesson_analysis", {
      lesson_id: lesson.id,
      lesson_topic: lesson.topic,
      transcript,
      review,
    }, lesson.id);
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Не удалось проанализировать транскрипт.",
    };
  }
}
