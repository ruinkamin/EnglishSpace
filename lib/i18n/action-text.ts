import { translate, type Locale, type TranslationKey } from "@/lib/i18n/messages";

const knownMessages: Record<string, TranslationKey> = {
  "Сначала настройте подключение к Supabase.": "action.auth.setupRequired",
  "Аккаунт создан. Сейчас откроется ваше пространство.": "action.auth.accountCreated",
  "Аккаунт создан. Подтвердите электронную почту по ссылке из письма.": "action.auth.confirmEmail",
  "Аккаунт ученика создан.": "action.auth.studentCreated",
  "Если адрес зарегистрирован, письмо для сброса пароля отправлено.": "action.auth.resetSent",
  "Пароль обновлён.": "action.auth.passwordUpdated",
  "Профиль ученика создан.": "action.student.created",
  "Приглашение действительно 14 дней.": "action.student.invite",
  "Профиль восстановлен.": "action.student.restored",
  "Статус профиля обновлён.": "action.student.statusUpdated",
  "ИИ разрешён для этого ученика.": "action.student.aiEnabled",
  "ИИ отключён для этого ученика.": "action.student.aiDisabled",
  "Профиль и связанные данные удалены.": "action.student.deleted",
  "Занятие добавлено в календарь.": "action.lesson.created",
  "Запрос отправлен преподавателю.": "action.booking.sent",
  "Заявка не найдена или уже обработана.": "error.bookingNotFound",
  "Подтверждённое занятие не найдено.": "error.confirmedLessonMissing",
  "Ученик не найден в вашем пространстве.": "error.studentWorkspaceMissing",
  "Запрос на отмену не найден или уже обработан.": "error.cancellationRequestNotFound",
  "Занятие подтверждено и добавлено в календарь.": "action.booking.approved",
  "Заявка отклонена.": "action.booking.rejected",
  "Занятие отменено.": "action.lesson.cancelled",
  "Запрос на отмену отправлен преподавателю.": "action.lesson.cancelRequested",
  "Занятие перенесено.": "action.lesson.rescheduled",
  "Запрос на отмену отклонён.": "action.cancellation.rejected",
  "Посещаемость сохранена.": "action.attendance.saved",
  "Домашнее задание назначено.": "action.homework.assigned",
  "Ответ отправлен преподавателю.": "action.homework.submitted",
  "Ответ проверен, комментарий сохранён.": "action.homework.reviewed",
  "Слово добавлено в словарь ученика.": "action.vocabulary.added",
  "Слово отмечено как изученное.": "action.vocabulary.learned",
  "Слово возвращено на повторение.": "action.vocabulary.review",
  "Платёж добавлен.": "action.payment.added",
  "Информация об оплате отправлена преподавателю.": "action.payment.submitted",
  "Оплата подтверждена.": "action.payment.confirmed",
  "Подтверждение оплаты отклонено.": "action.payment.rejected",
  "Материал загружен в закрытую библиотеку.": "action.library.uploaded",
  "Материал назначен ученику.": "action.library.assigned",
  "Черновик отчёта сохранён.": "action.report.saved",
  "Отчёт опубликован ученику.": "action.report.published",
  "Сообщение отправлено в кабинет получателя.": "action.message.sent",
  "Настройки сохранены.": "action.settings.saved",
  "Рабочее время сохранено.": "action.availability.saved",
  "Период недоступности добавлен.": "action.block.added",
  "Личная заметка сохранена и видна только преподавателю.": "action.note.saved",
  "Уведомление отмечено прочитанным.": "action.notification.read",
  "Черновик ИИ сохранён только для преподавателя.": "action.ai.saved",
  "Слишком длинное значение.": "error.tooLongGeneric",
  "Выберите файл для загрузки.": "error.fileRequired",
  "Поддерживаются PDF, DOCX, изображения и аудиофайлы.": "error.fileFormat",
  "Максимальный размер файла — 20 МБ.": "error.fileSize",
  "Выберите месяц для отчёта.": "error.reportMonth",
  "У получателя ещё нет аккаунта в English Space.": "error.recipientNoAccount",
  "Длительность занятия должна быть от 15 до 240 минут.": "error.lessonDuration",
  "Проверьте стоимость и код валюты.": "error.settingsInvalid",
  "Проверьте день недели, время и длительность занятия.": "error.availabilityInvalid",
  "Не удалось создать защищённую ссылку на файл.": "error.secureFileUrl",
  "Окончание должно быть позже начала.": "error.timeOrder",
  "Оплата отклонена.": "action.payment.rejected",
  "Не удалось выполнить запрос.": "error.authFailed",
  "Не удалось выполнить действие.": "error.actionFailed",
  "Не удалось проверить задание.": "error.actionFailed",
  "Не удалось проанализировать транскрипт.": "error.actionFailed",
  "Проверьте адрес электронной почты.": "error.emailInvalid",
  "Пароль должен содержать не менее 8 символов.": "error.passwordLength",
  "Выберите корректный уровень английского.": "error.levelInvalid",
  "Ученик не найден или уже создал аккаунт.": "error.studentNotFound",
  "Время окончания должно быть позже времени начала.": "error.timeOrder",
  "Запросить занятие может только ученик.": "error.onlyStudentBooking",
  "Профиль ученика не найден.": "error.studentProfileMissing",
  "Недопустимое решение по заявке.": "error.bookingDecision",
  "Неизвестное решение по заявке.": "error.bookingDecision",
  "Недопустимое решение.": "error.invalidDecision",
  "Отправить ответ может только ученик.": "error.onlyStudentHomework",
  "Изменить статус слов может только ученик.": "error.onlyStudentVocabulary",
  "Подтвердить оплату может только ученик.": "error.onlyStudentPayment",
  "Сначала включите ИИ в настройках пространства.": "error.aiDisabled",
  "ИИ не настроен: добавьте OPENAI_API_KEY в серверное окружение.": "error.aiNotConfigured",
  "Сначала разрешите ИИ для этого ученика в его профиле.": "error.aiStudentDisabled",
  "Добавьте текстовый ответ или фотографию задания.": "error.aiNoAnswer",
  "Выберите JPG, PNG, WEBP или GIF размером не более 10 МБ.": "error.aiImageTypeSize",
  "Задание не найдено в вашем пространстве.": "error.assignmentNotFound",
  "ИИ не вернул текст проверки. Попробуйте ещё раз.": "error.aiNoResponse",
  "Занятие не найдено в вашем пространстве.": "error.aiRecordMissing",
  "ИИ не вернул анализ. Попробуйте ещё раз.": "error.aiNoAnalysis",
  "Сессия истекла. Войдите в аккаунт снова.": "error.sessionExpired",
  "Сессия истекла. Войдите снова.": "error.sessionExpired",
  "Your session has expired. Sign in again.": "error.sessionExpired",
  "Google OAuth client credentials are not configured.": "settings.google.error.notConfigured",
  "Google Calendar token encryption is not configured.": "settings.google.error.notConfigured",
  "APP_ENCRYPTION_KEY must encode exactly 32 bytes.": "settings.google.error.notConfigured",
  "Google OAuth redirect URI must use HTTPS.": "settings.google.error.notConfigured",
  "Google authorization expired or was revoked. Reconnect your calendar.": "settings.google.error.reauthorize",
  "Google could not refresh calendar access. Try reconnecting the calendar.": "settings.google.error.reauthorize",
  "Google denied access to the selected calendar. Check its permissions.": "settings.google.error.readOnlyCalendar",
  "The selected Google Calendar or event could not be found.": "settings.google.error.calendarMissing",
  "Google could not read busy periods for the selected calendar.": "settings.google.error.busyRead",
  "This time conflicts with an event on your Google Calendar.": "settings.google.error.timeConflict",
  "This time conflicts with another event on your Google Calendar.": "settings.google.error.otherConflict",
  "No accessible Google Calendars were found.": "settings.google.error.noCalendars",
  "Google did not provide offline access. Revoke English Space in your Google Account and reconnect.": "settings.google.error.offlineAccess",
  "Reconnect Google Calendar to restore offline access.": "settings.google.error.offlineAccess",
  "Choose a valid Google Calendar.": "settings.google.error.chooseCalendar",
  "Connect Google Calendar before synchronizing.": "settings.google.error.notConnected",
  "This calendar is read-only. Choose a calendar with edit access to sync lessons.": "settings.google.error.readOnlySync",
  "Google Calendar is not connected.": "settings.google.error.notConnected",
  "Google Calendar synchronization failed.": "settings.google.error.generic",
  "Google Calendar did not return an event ID.": "settings.google.error.generic",
};

const fieldLabels: Record<string, TranslationKey> = {
  "Имя": "auth.name",
  "Имя ученика": "field.name",
  "Электронная почта": "field.email",
  "Пароль": "field.password",
  "Новый пароль": "auth.newPassword",
  "Название пространства": "auth.workspaceName",
  "Код приглашения": "auth.inviteCode",
  "Ученик": "field.student",
  "Уровень английского": "field.level",
  "Начало занятия": "field.start",
  "Окончание занятия": "field.end",
  "Дата и время": "field.dateTime",
  "Задание": "field.homework",
  "Занятие": "field.lesson",
  "Транскрипт": "field.transcript",
  "Заявка": "field.request",
  "Решение": "field.decision",
  "Статус посещаемости": "field.attendance",
  "Ответ": "field.answer",
  "Слово": "field.term",
  "Подтверждение оплаты": "field.paymentConfirmation",
  "Материал": "field.material",
  "Месяц отчёта": "field.reportMonth",
  "Содержание отчёта": "field.reportBody",
  "Заметка": "field.note",
  "Начало периода": "field.start",
  "Окончание периода": "field.end",
  "Начало рабочего времени": "field.startTime",
  "Окончание рабочего времени": "field.endTime",
  "Название задания": "field.assignmentTitle",
  "Валюта": "field.currency",
  "Сумма": "field.amount",
  "Название отчёта": "field.reportTitle",
  "Сообщение": "field.message",
};

export function translateActionText(locale: Locale, text: string): string {
  const known = knownMessages[text];
  if (known) {
    return translate(locale, known);
  }

  const partialSync = text.match(/^Google Calendar sync stopped after (\d+) items\. (.+)$/);
  if (partialSync) {
    return translate(locale, "settings.google.error.syncPartial", {
      count: partialSync[1],
      message: translateActionText(locale, partialSync[2]),
    });
  }
  const requestError = text.match(/^Google Calendar request failed \((\d+)\)\.$/);
  if (requestError) {
    return translate(locale, "settings.google.error.request", { status: requestError[1] });
  }
  const calendarListError = text.match(/^Google could not load your calendar list \((\d+)\)\.$/);
  if (calendarListError) {
    return translate(locale, "settings.google.error.request", { status: calendarListError[1] });
  }

  const required = text.match(/^Заполните поле «(.+)»\.?$/);
  if (required) {
    const field = translate(locale, fieldLabels[required[1]] ?? required[1]);
    return translate(locale, "error.required", { field });
  }

  const tooLong = text.match(/^Поле «(.+)» (?:слишком длинное|превышает допустимую длину)\.?$/);
  if (tooLong) {
    const field = translate(locale, fieldLabels[tooLong[1]] ?? tooLong[1]);
    return translate(locale, "error.tooLong", { field });
  }
  if (text === "Слишком длинное значение.") {
    return translate(locale, "error.tooLongGeneric");
  }

  const invalidValue = text.match(/^Укажите корректное значение для поля «(.+)»\.?$/);
  if (invalidValue) {
    const field = translate(locale, fieldLabels[invalidValue[1]] ?? invalidValue[1]);
    return translate(locale, "error.invalidValue", { field });
  }

  const invalidDate = text.match(/^Укажите корректную дату и время: «(.+)»\.?$/);
  if (invalidDate) {
    const field = translate(locale, fieldLabels[invalidDate[1]] ?? invalidDate[1]);
    return translate(locale, "error.invalidDate", { field });
  }

  return text;
}
