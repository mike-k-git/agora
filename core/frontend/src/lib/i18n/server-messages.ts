import { dictionaryFor } from "@/lib/i18n/dictionaries";
import { DEFAULT_LOCALE, type Locale } from "@/lib/i18n/locales";

type Translated = Exclude<Locale, "en">;

/**
 * Sentences that reach a person from outside the dictionary: Core answers in English,
 * and so do the BFF's own refusals. Keyed by the English, because that is all Core
 * sends. One Core has not been matched to stays English, which beats saying nothing.
 */
const SENTENCES = new Map<string, Record<Translated, string>>(
  Object.entries({
    // Core
    "Email or password is incorrect.": {
      de: "E-Mail oder Passwort ist falsch.",
      ru: "Неверная эл. почта или пароль.",
    },
    "An account with this email already exists.": {
      de: "Mit dieser E-Mail besteht bereits ein Konto.",
      ru: "Аккаунт с этой эл. почтой уже существует.",
    },
    "You already have a pending organization request.": {
      de: "Sie haben bereits einen offenen Antrag auf ein Gebäude.",
      ru: "У вас уже есть запрос на здание, ожидающий решения.",
    },
    "The organization cannot be deleted because a motion went past draft, or it has memberships, proposals or clauses.": {
      de: "Das Gebäude kann nicht gelöscht werden: Ein Antrag ist über den Entwurf hinaus, oder es hat Mitgliedschaften, Vorschläge oder Satzungsklauseln.",
      ru: "Здание нельзя удалить: голосование вышло из черновика, или в нём есть участники, предложения или пункты устава.",
    },
    "A unit with this number already exists in the organization.": {
      de: "In diesem Gebäude gibt es bereits eine Einheit mit dieser Nummer.",
      ru: "В этом здании уже есть помещение с таким номером.",
    },
    "A pending invite already exists for this email in the organization.": {
      de: "Für diese E-Mail gibt es in diesem Gebäude bereits eine offene Einladung.",
      ru: "Для этой эл. почты в этом здании уже есть ожидающее приглашение.",
    },
    "You already hold an active membership for this unit.": {
      de: "Sie haben für diese Einheit bereits eine aktive Mitgliedschaft.",
      ru: "У вас уже есть действующее членство в этом помещении.",
    },
    "The claim token is invalid.": {
      de: "Dieser Einladungscode ist ungültig.",
      ru: "Этот код приглашения недействителен.",
    },
    "The invite is no longer claimable.": {
      de: "Diese Einladung kann nicht mehr angenommen werden.",
      ru: "Это приглашение больше нельзя принять.",
    },
    "The invite was not found.": {
      de: "Die Einladung wurde nicht gefunden.",
      ru: "Приглашение не найдено.",
    },
    "A claimed invite cannot be revoked.": {
      de: "Eine angenommene Einladung kann nicht zurückgezogen werden.",
      ru: "Принятое приглашение нельзя отозвать.",
    },
    "The membership was not found.": {
      de: "Die Mitgliedschaft wurde nicht gefunden.",
      ru: "Членство не найдено.",
    },
    "The unit was not found.": {
      de: "Die Einheit wurde nicht gefunden.",
      ru: "Помещение не найдено.",
    },
    "The unit cannot be deleted because it is referenced by memberships or invites.": {
      de: "Die Einheit kann nicht gelöscht werden, weil noch Mitgliedschaften oder Einladungen auf sie verweisen.",
      ru: "Помещение нельзя удалить: на него ссылаются членства или приглашения.",
    },
    "The user was not found.": {
      de: "Das Konto wurde nicht gefunden.",
      ru: "Аккаунт не найден.",
    },
    "The organization was not found.": {
      de: "Das Gebäude wurde nicht gefunden.",
      ru: "Здание не найдено.",
    },
    "The organization request has already been reviewed.": {
      de: "Dieser Antrag wurde bereits geprüft.",
      ru: "Этот запрос уже рассмотрен.",
    },
    "The organization request was not found.": {
      de: "Der Antrag wurde nicht gefunden.",
      ru: "Запрос не найден.",
    },
    "The organization requester is no longer active.": {
      de: "Das Konto, das den Antrag gestellt hat, ist nicht mehr aktiv.",
      ru: "Аккаунт, отправивший запрос, больше не активен.",
    },
    "The motion cannot be edited as an ordinary draft.": {
      de: "Dieser Antrag kann nicht als normaler Entwurf bearbeitet werden.",
      ru: "Это голосование нельзя редактировать как обычный черновик.",
    },
    "The motion cannot be published in its current state.": {
      de: "Dieser Antrag kann in seinem aktuellen Zustand nicht veröffentlicht werden.",
      ru: "Это голосование нельзя опубликовать в текущем состоянии.",
    },
    "The motion was not found.": {
      de: "Der Antrag wurde nicht gefunden.",
      ru: "Голосование не найдено.",
    },
    "The request contains invalid input.": {
      de: "Die Anfrage enthält ungültige Angaben.",
      ru: "В запросе есть недопустимые данные.",
    },
    "The request could not be completed. Please retry.": {
      de: "Die Anfrage konnte nicht abgeschlossen werden. Bitte versuchen Sie es erneut.",
      ru: "Не удалось выполнить запрос. Попробуйте ещё раз.",
    },
    "The request could not be processed.": {
      de: "Die Anfrage konnte nicht verarbeitet werden.",
      ru: "Не удалось обработать запрос.",
    },
    "The requested route does not exist.": {
      de: "Diese Adresse gibt es nicht.",
      ru: "Такого адреса не существует.",
    },
    "An unexpected error occurred.": {
      de: "Ein unerwarteter Fehler ist aufgetreten.",
      ru: "Произошла непредвиденная ошибка.",
    },
    "Not authenticated.": {
      de: "Nicht angemeldet.",
      ru: "Вы не вошли в систему.",
    },
    "A rejection reason is required when rejecting a request.": {
      de: "Für eine Ablehnung ist eine Begründung nötig.",
      ru: "Чтобы отклонить запрос, укажите причину.",
    },
    "Superuser permissions are required.": {
      de: "Dafür sind Superuser-Rechte erforderlich.",
      ru: "Для этого нужны права суперпользователя.",
    },
    "The notification was not found.": {
      de: "Die Benachrichtigung wurde nicht gefunden.",
      ru: "Уведомление не найдено.",
    },
    "The account export is temporarily unavailable. Please retry.": {
      de: "Der Datenexport ist gerade nicht verfügbar. Bitte versuchen Sie es erneut.",
      ru: "Экспорт данных сейчас недоступен. Попробуйте ещё раз.",
    },
    "Account erasure could not be authorized.": {
      de: "Die Löschung des Kontos konnte nicht autorisiert werden.",
      ru: "Не удалось подтвердить удаление аккаунта.",
    },
    "Refresh credential is invalid.": {
      de: "Ihre Sitzung ist nicht mehr gültig. Melden Sie sich erneut an.",
      ru: "Ваш сеанс больше не действителен. Войдите снова.",
    },
    "The database is unavailable.": {
      de: "Die Datenbank ist nicht verfügbar.",
      ru: "База данных недоступна.",
    },

    // The BFF
    "Your session has expired. Sign in again.": {
      de: "Ihre Sitzung ist abgelaufen. Melden Sie sich erneut an.",
      ru: "Ваш сеанс истёк. Войдите снова.",
    },
    "Your session has expired.": {
      de: "Ihre Sitzung ist abgelaufen.",
      ru: "Ваш сеанс истёк.",
    },
    "Enter a valid email address and password.": {
      de: "Geben Sie eine gültige E-Mail-Adresse und Ihr Passwort ein.",
      ru: "Введите действительный адрес эл. почты и пароль.",
    },
    "Check the form and try again.": {
      de: "Prüfen Sie das Formular und versuchen Sie es erneut.",
      ru: "Проверьте форму и попробуйте ещё раз.",
    },
    "Enter your current password.": {
      de: "Geben Sie Ihr aktuelles Passwort ein.",
      ru: "Введите текущий пароль.",
    },
    "That does not look like an invitation code.": {
      de: "Das sieht nicht wie ein Einladungscode aus.",
      ru: "Это не похоже на код приглашения.",
    },
    "A cancellation reason of at least 10 characters is required.": {
      de: "Es ist eine Begründung von mindestens 10 Zeichen erforderlich.",
      ru: "Нужна причина длиной не менее 10 символов.",
    },
    "Check the building's name and address.": {
      de: "Prüfen Sie den Namen und die Adresse des Gebäudes.",
      ru: "Проверьте название и адрес здания.",
    },
    "Could not re-read your access.": {
      de: "Ihr Zugang konnte nicht neu geladen werden.",
      ru: "Не удалось заново прочитать ваш доступ.",
    },
    "Something went wrong on our side. Nothing you did caused it — try again in a moment.": {
      de: "Bei uns ist etwas schiefgelaufen. Es liegt nicht an Ihnen. Versuchen Sie es gleich noch einmal.",
      ru: "У нас что-то пошло не так. Вы тут ни при чём, попробуйте ещё раз чуть позже.",
    },
    "Request body must be valid JSON.": {
      de: "Die Anfrage muss gültiges JSON enthalten.",
      ru: "Запрос должен содержать корректный JSON.",
    },
    "Invalid request body.": {
      de: "Die Anfrage ist ungültig.",
      ru: "Недопустимый запрос.",
    },
    "You are not allowed to do that.": {
      de: "Das dürfen Sie nicht.",
      ru: "У вас нет на это прав.",
    },
    "That conflicts with something that already exists.": {
      de: "Das steht im Widerspruch zu etwas, das bereits existiert.",
      ru: "Это конфликтует с тем, что уже существует.",
    },
    "Too many requests. Wait a moment and try again.": {
      de: "Zu viele Anfragen. Warten Sie einen Moment und versuchen Sie es erneut.",
      ru: "Слишком много запросов. Подождите немного и попробуйте ещё раз.",
    },
    "The backend failed while handling that request. Try again in a moment.": {
      de: "Das Backend ist bei dieser Anfrage ausgefallen. Versuchen Sie es gleich noch einmal.",
      ru: "Сервер не справился с этим запросом. Попробуйте ещё раз чуть позже.",
    },
    "That request could not be completed.": {
      de: "Diese Anfrage konnte nicht abgeschlossen werden.",
      ru: "Не удалось выполнить этот запрос.",
    },
    "Agora is not set up to reach its backend. Nothing you did caused this — it needs an administrator.": {
      de: "Agora ist nicht für die Verbindung zum Backend eingerichtet. Es liegt nicht an Ihnen, das muss ein Administrator beheben.",
      ru: "Agora не настроена для связи со своим сервером. Вы тут ни при чём, это должен исправить администратор.",
    },
    "Agora cannot reach its backend right now. This is usually temporary — try again in a moment.": {
      de: "Agora erreicht das Backend gerade nicht. Das ist meist vorübergehend. Versuchen Sie es gleich noch einmal.",
      ru: "Agora сейчас не может связаться со своим сервером. Обычно это ненадолго, попробуйте ещё раз чуть позже.",
    },
    "This part of Agora is not available yet. The service is running, but this feature has not been built on it.": {
      de: "Dieser Teil von Agora ist noch nicht verfügbar. Der Dienst läuft, aber diese Funktion ist dort noch nicht gebaut.",
      ru: "Эта часть Agora пока недоступна. Сервис работает, но эта функция в нём ещё не реализована.",
    },
    "Accounts cannot be created in the demo. Sign in with one of the accounts listed on the sign-in page.": {
      de: "In der Demo können keine Konten erstellt werden. Melden Sie sich mit einem der Konten auf der Anmeldeseite an.",
      ru: "В демо нельзя создавать аккаунты. Войдите с одним из аккаунтов, указанных на странице входа.",
    },
    "Core did not confirm the erasure.": {
      de: "Core hat die Löschung nicht bestätigt.",
      ru: "Core не подтвердил удаление.",
    },
    "This account does not belong to any building yet.": {
      de: "Dieses Konto gehört noch zu keinem Gebäude.",
      ru: "Этот аккаунт пока не состоит ни в одном здании.",
    },
    "That building is not available in this panel.": {
      de: "Dieses Gebäude ist in dieser Ansicht nicht verfügbar.",
      ru: "Это здание недоступно в этом режиме.",
    },
    "You do not administer any building.": {
      de: "Sie verwalten kein Gebäude.",
      ru: "Вы не управляете ни одним зданием.",
    },
    "You are not assigned to a unit in any building.": {
      de: "Ihnen ist in keinem Gebäude eine Einheit zugewiesen.",
      ru: "Вам не назначено помещение ни в одном здании.",
    },
    "That unit is not one you hold here.": {
      de: "Diese Einheit gehört hier nicht zu Ihren.",
      ru: "Это помещение здесь вам не принадлежит.",
    },
    "Select a building before opening this page.": {
      de: "Wählen Sie ein Gebäude aus, bevor Sie diese Seite öffnen.",
      ru: "Выберите здание, прежде чем открывать эту страницу.",
    },
    "Unit not found.": {
      de: "Einheit nicht gefunden.",
      ru: "Помещение не найдено.",
    },
    "Membership not found.": {
      de: "Mitgliedschaft nicht gefunden.",
      ru: "Членство не найдено.",
    },
    "Invitation not found.": {
      de: "Einladung nicht gefunden.",
      ru: "Приглашение не найдено.",
    },

    // What a role may do (`lib/auth/permissions.ts`)
    "You cannot view motions in this building.": {
      de: "Sie können die Anträge dieses Gebäudes nicht ansehen.",
      ru: "Вы не можете просматривать голосования этого здания.",
    },
    "Only an administrator can create a motion.": {
      de: "Nur die Verwaltung kann einen Antrag erstellen.",
      ru: "Создать голосование может только администратор.",
    },
    "Only an administrator can cancel a motion.": {
      de: "Nur die Verwaltung kann einen Antrag abbrechen.",
      ru: "Отменить голосование может только администратор.",
    },
    "Only an administrator can seal a motion.": {
      de: "Nur die Verwaltung kann einen Antrag versiegeln.",
      ru: "Зафиксировать голосование может только администратор.",
    },
    "Ballots are cast from the resident panel. Switch panels to vote with your unit.": {
      de: "Stimmen werden in der Bewohneransicht abgegeben. Wechseln Sie die Ansicht, um mit Ihrer Einheit abzustimmen.",
      ru: "Голоса подаются в режиме жильца. Переключите режим, чтобы проголосовать за своё помещение.",
    },
    "You cannot view proposals in this building.": {
      de: "Sie können die Vorschläge dieses Gebäudes nicht ansehen.",
      ru: "Вы не можете просматривать предложения этого здания.",
    },
    "Proposals come from residents. Switch to the resident panel to submit one.": {
      de: "Vorschläge kommen von den Bewohnern. Wechseln Sie zur Bewohneransicht, um einen einzureichen.",
      ru: "Предложения исходят от жильцов. Перейдите в режим жильца, чтобы отправить предложение.",
    },
    "Reactions come from residents. Switch to the resident panel to react.": {
      de: "Reaktionen kommen von den Bewohnern. Wechseln Sie zur Bewohneransicht, um zu reagieren.",
      ru: "Реакции исходят от жильцов. Перейдите в режим жильца, чтобы отреагировать.",
    },
    "Only an administrator can archive a proposal.": {
      de: "Nur die Verwaltung kann einen Vorschlag archivieren.",
      ru: "Архивировать предложение может только администратор.",
    },
    "You cannot view the bylaws of this building.": {
      de: "Sie können die Satzung dieses Gebäudes nicht ansehen.",
      ru: "Вы не можете просматривать устав этого здания.",
    },
    "Only an administrator can propose a change to the bylaws.": {
      de: "Nur die Verwaltung kann eine Änderung der Satzung vorschlagen.",
      ru: "Предложить изменение устава может только администратор.",
    },
    "Only an administrator can add a unit to a building.": {
      de: "Nur die Verwaltung kann einem Gebäude eine Einheit hinzufügen.",
      ru: "Добавить помещение в здание может только администратор.",
    },
    "Only an administrator can remove a unit from a building.": {
      de: "Nur die Verwaltung kann eine Einheit aus einem Gebäude entfernen.",
      ru: "Удалить помещение из здания может только администратор.",
    },
    "Only an administrator can view the resident directory.": {
      de: "Nur die Verwaltung kann das Bewohnerverzeichnis ansehen.",
      ru: "Просматривать список жильцов может только администратор.",
    },
    "Only an administrator can assign a resident to a unit.": {
      de: "Nur die Verwaltung kann einer Einheit einen Bewohner zuweisen.",
      ru: "Назначить жильца в помещение может только администратор.",
    },
    "Only an administrator can remove a resident from a unit.": {
      de: "Nur die Verwaltung kann einen Bewohner aus einer Einheit entfernen.",
      ru: "Удалить жильца из помещения может только администратор.",
    },
    "Administrator access required.": {
      de: "Dafür ist Verwaltungszugriff erforderlich.",
      ru: "Нужен доступ администратора.",
    },
    "Only an administrator of this building can change its details.": {
      de: "Nur die Verwaltung dieses Gebäudes kann seine Angaben ändern.",
      ru: "Изменить сведения о здании может только его администратор.",
    },
    "Only an administrator of this building can ask to delete it.": {
      de: "Nur die Verwaltung dieses Gebäudes kann seine Löschung beantragen.",
      ru: "Запросить удаление здания может только его администратор.",
    },
  } satisfies Record<string, Record<Translated, string>>),
);

/**
 * Core's sentences say what happened, not why or what to do, and some name things the
 * way Core does ("claimable", "ordinary draft"). For those, the reader gets an
 * explanation instead, in every language, English included. Keyed by Core's English.
 * The rest keep their plain translation above.
 */
const EXPLAINED = new Map<string, Record<Locale, string>>(
  Object.entries({
    "The motion cannot be published in its current state.": {
      en: "The motion was not published, because its state does not allow it. The page now shows the motion as it is. If it is still a draft, check it and try again.",
      de: "Der Antrag wurde nicht veröffentlicht, weil sein Zustand das nicht zulässt. Die Seite zeigt ihn jetzt so, wie er ist. Ist er noch ein Entwurf, prüfen Sie ihn und versuchen Sie es erneut.",
      ru: "Голосование не опубликовано: в текущем состоянии его нельзя опубликовать. Страница теперь показывает его таким, какое оно есть. Если это всё ещё черновик, проверьте его и попробуйте ещё раз.",
    },
    "The motion cannot be edited as an ordinary draft.": {
      en: "This motion is no longer a draft, so it cannot be edited. Reload the page to see where it stands.",
      de: "Dieser Antrag ist kein Entwurf mehr und kann nicht mehr bearbeitet werden. Laden Sie die Seite neu, um seinen Stand zu sehen.",
      ru: "Это голосование больше не черновик, и его нельзя редактировать. Обновите страницу, чтобы увидеть, на каком оно этапе.",
    },
    "The request contains invalid input.": {
      en: "Something you entered was not accepted. Check the fields and try again.",
      de: "Eine Angabe wurde nicht angenommen. Prüfen Sie die Felder und versuchen Sie es erneut.",
      ru: "Что-то из введённого не принято. Проверьте поля и попробуйте ещё раз.",
    },
    "A claimed invite cannot be revoked.": {
      en: "This invitation has already been accepted, so it cannot be withdrawn. To end the resident's access, remove them from the unit.",
      de: "Diese Einladung wurde bereits angenommen und kann nicht mehr zurückgezogen werden. Um den Zugang zu beenden, entfernen Sie die Person aus der Einheit.",
      ru: "Это приглашение уже принято, и отозвать его нельзя. Чтобы закрыть доступ, удалите жильца из помещения.",
    },
    "The invite is no longer claimable.": {
      en: "This invitation cannot be used with this account. If it was sent to another email address, sign in with that address. Otherwise it was accepted, withdrawn, or it expired: ask the building's administrator for a new one.",
      de: "Diese Einladung kann mit diesem Konto nicht verwendet werden. Wurde sie an eine andere E-Mail-Adresse geschickt, melden Sie sich mit dieser Adresse an. Sonst wurde sie angenommen, zurückgezogen oder ist abgelaufen: Bitten Sie die Verwaltung des Gebäudes um eine neue.",
      ru: "Это приглашение нельзя использовать с этим аккаунтом. Если его отправили на другой email, войдите с этого адреса. Иначе его уже приняли, отозвали или у него истёк срок: попросите у администратора дома новое.",
    },
    "The claim token is invalid.": {
      en: "This invitation code is not valid. Check that it was copied whole, or ask the building's administrator for a new one.",
      de: "Dieser Einladungscode ist ungültig. Prüfen Sie, ob er vollständig kopiert wurde, oder bitten Sie die Verwaltung des Gebäudes um einen neuen.",
      ru: "Этот код приглашения недействителен. Проверьте, что он скопирован целиком, или попросите у администратора дома новый.",
    },
    "You already hold an active membership for this unit.": {
      en: "This account already holds this unit, so there is nothing to add.",
      de: "Dieses Konto hat diese Einheit bereits, es gibt nichts hinzuzufügen.",
      ru: "Этот аккаунт уже числится в этом помещении, добавлять нечего.",
    },
    "A pending invite already exists for this email in the organization.": {
      en: "This address already has an open invitation to this building. Withdraw that one first, or pass on the link it came with.",
      de: "Für diese Adresse gibt es in diesem Gebäude bereits eine offene Einladung. Ziehen Sie sie zuerst zurück, oder geben Sie den Link weiter, der damals erstellt wurde.",
      ru: "На этот адрес уже есть открытое приглашение в этот дом. Сначала отзовите его или передайте ссылку, созданную тогда.",
    },
    "A unit with this number already exists in the organization.": {
      en: "This building already has a unit with this number. Choose another one.",
      de: "In diesem Gebäude gibt es bereits eine Einheit mit dieser Nummer. Wählen Sie eine andere.",
      ru: "В этом доме уже есть помещение с таким номером. Выберите другой.",
    },
    "The organization request has already been reviewed.": {
      en: "This request has already been decided. Reload the page to see the result.",
      de: "Über diesen Antrag wurde bereits entschieden. Laden Sie die Seite neu, um das Ergebnis zu sehen.",
      ru: "По этому запросу уже принято решение. Обновите страницу, чтобы увидеть результат.",
    },
    "Not authenticated.": {
      en: "Your session has ended. Sign in again.",
      de: "Ihre Sitzung ist abgelaufen. Melden Sie sich erneut an.",
      ru: "Сеанс завершён. Войдите снова.",
    },
  } satisfies Record<string, Record<Locale, string>>),
);

/** Every sentence of a dictionary by its path, for finding the same key in another. */
function sentencesOf(node: unknown, path: string, into: Map<string, string>): void {
  if (typeof node === "string") {
    into.set(path, node);
  } else if (typeof node === "object" && node !== null) {
    for (const [key, value] of Object.entries(node)) {
      sentencesOf(value, `${path}.${key}`, into);
    }
  }
}

function flatten(locale: Locale): Map<string, string> {
  const sentences = new Map<string, string>();
  sentencesOf(dictionaryFor(locale), "", sentences);
  return sentences;
}

const PATH_OF_ENGLISH = new Map<string, string>();
for (const [path, sentence] of flatten(DEFAULT_LOCALE)) {
  // The first key wins: two keys with the same English are the same sentence here.
  if (!PATH_OF_ENGLISH.has(sentence)) PATH_OF_ENGLISH.set(sentence, path);
}

const FLAT: Record<Translated, Map<string, string>> = { de: flatten("de"), ru: flatten("ru") };

/**
 * ` (HTTP 409)` and the route appended in development come after the sentence. Only the
 * sentence is looked up, and what followed it stays, in whichever language it was.
 */
const AFTER_THE_SENTENCE = /^([\s\S]+?)( \([\s\S]*\))$/;

function lookUp(sentence: string, locale: Translated): string | undefined {
  const path = PATH_OF_ENGLISH.get(sentence);
  return (
    SENTENCES.get(sentence)?.[locale] ??
    (path === undefined ? undefined : FLAT[locale].get(path))
  );
}

/** An explanation first, then a plain translation; English has only explanations. */
function render(sentence: string, locale: Locale): string | undefined {
  const explained = EXPLAINED.get(sentence)?.[locale];
  if (explained !== undefined) return explained;
  return locale === "en" ? undefined : lookUp(sentence, locale);
}

/** The sentence in `locale`, or unchanged when nothing is known about it. */
export function translateServerMessage(message: string, locale: Locale): string {
  const whole = render(message, locale);
  if (whole !== undefined) return whole;

  const parts = AFTER_THE_SENTENCE.exec(message);
  const sentence = parts ? render(parts[1], locale) : undefined;
  return parts && sentence !== undefined ? `${sentence}${parts[2]}` : message;
}

/** The sentences this table holds, for the test that keeps it honest. */
export const KNOWN_SENTENCES: ReadonlyMap<string, Record<Translated, string>> = SENTENCES;

/** The sentences explained in every language, for the same test. */
export const EXPLAINED_SENTENCES: ReadonlyMap<string, Record<Locale, string>> = EXPLAINED;
