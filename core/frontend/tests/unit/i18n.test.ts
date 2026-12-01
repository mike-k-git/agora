import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { setLanguage } from "@/lib/auth/actions";
import { de } from "@/lib/i18n/de";
import { en, type Dictionary } from "@/lib/i18n/en";
import { fill } from "@/lib/i18n";
import {
  matchAcceptLanguage,
  resolveLocale,
  SUPPORTED_LOCALES,
  type Locale,
} from "@/lib/i18n/locales";
import { ru } from "@/lib/i18n/ru";
import { EXPLAINED_SENTENCES, KNOWN_SENTENCES, translateServerMessage } from "@/lib/i18n/server-messages";
import { readLegalDocument } from "@/lib/legal";

describe("matchAcceptLanguage", () => {
  test("takes the highest weight we have, and a region counts as its language", () => {
    assert.equal(matchAcceptLanguage("de-AT,de;q=0.9,en;q=0.8"), "de");
    assert.equal(matchAcceptLanguage("en;q=0.5,ru;q=0.9"), "ru");
  });

  test("skips what we do not have", () => {
    assert.equal(matchAcceptLanguage("fr-FR,fr;q=0.9,de;q=0.5"), "de");
    assert.equal(matchAcceptLanguage("fr,es"), null);
  });

  test("survives nothing at all, and a broken header", () => {
    assert.equal(matchAcceptLanguage(null), null);
    assert.equal(matchAcceptLanguage(""), null);
    assert.equal(matchAcceptLanguage(";;;,q=,,"), null);
  });
});

describe("resolveLocale", () => {
  test("the saved choice goes first, then the browser, then English", () => {
    assert.equal(resolveLocale({ saved: "ru", acceptLanguage: "de" }), "ru");
    assert.equal(resolveLocale({ saved: undefined, acceptLanguage: "de" }), "de");
    assert.equal(resolveLocale({ saved: undefined, acceptLanguage: "fr" }), "en");
  });

  test("a saved value we do not have falls through, because the cookie is only input", () => {
    assert.equal(resolveLocale({ saved: "fr", acceptLanguage: "de" }), "de");
    assert.equal(resolveLocale({ saved: "constructor", acceptLanguage: null }), "en");
  });
});

/** Every sentence of a dictionary, by its path. */
function flatten(node: unknown, path = ""): Map<string, string> {
  if (typeof node === "string") return new Map([[path, node]]);
  const flat = new Map<string, string>();
  for (const [key, value] of Object.entries(node as object)) {
    for (const [inner, text] of flatten(value, `${path}.${key}`)) flat.set(inner, text);
  }
  return flat;
}

const placeholders = (sentence: string) =>
  [...sentence.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();

const TRANSLATIONS: [string, Dictionary][] = [
  ["de", de],
  ["ru", ru],
];

for (const [name, dictionary] of TRANSLATIONS) {
  describe(`the ${name} dictionary`, () => {
    const english = flatten(en);
    const translated = flatten(dictionary);

    test("has every key, and no other", () => {
      assert.deepEqual([...translated.keys()].sort(), [...english.keys()].sort());
    });

    test("uses the same placeholders in each sentence", () => {
      for (const [path, sentence] of english) {
        assert.deepEqual(placeholders(translated.get(path) ?? ""), placeholders(sentence), path);
      }
    });

    test("leaves nothing empty but what English leaves empty", () => {
      for (const [path, sentence] of translated) {
        // English is the original, so only a translation carries the notice.
        if (path === ".legal.translationNotice") assert.ok(sentence.length > 0, path);
        else assert.equal(sentence.length > 0, (english.get(path) ?? "").length > 0, path);
      }
    });
  });
}

describe("setLanguage", () => {
  test("saves a language we have, and forgets on null", async () => {
    assert.deepEqual(await setLanguage("de"), { ok: true });
    assert.deepEqual(await setLanguage(null), { ok: true });
  });

  test("refuses anything else, because the browser can send what it likes", async () => {
    const result = await setLanguage("fr" as Locale);
    assert.equal(result.ok, false);
  });
});

describe("fill", () => {
  test("a translated sentence takes the same values", () => {
    assert.equal(fill(de.ballots.unitOption, { unit: "3B" }), "Einheit 3B");
    assert.equal(fill(ru.ballots.unitOption, { unit: "3B" }), "Помещение 3B");
  });
});

describe("translateServerMessage", () => {
  test("English stays as it came", () => {
    assert.equal(translateServerMessage("The unit was not found.", "en"), "The unit was not found.");
  });

  test("translates a sentence from Core, keeping the status it arrived with", () => {
    assert.equal(
      translateServerMessage("The unit was not found. (HTTP 404)", "de"),
      "Die Einheit wurde nicht gefunden. (HTTP 404)",
    );
    assert.equal(
      translateServerMessage("The unit was not found. (HTTP 404)", "ru"),
      "Помещение не найдено. (HTTP 404)",
    );
  });

  test("translates Core's refusal to delete a building (#389)", () => {
    const refusal =
      "The organization cannot be deleted because a motion went past draft, or it has memberships, proposals or clauses. (HTTP 409)";
    assert.match(translateServerMessage(refusal, "ru"), /^Здание нельзя удалить: .* \(HTTP 409\)$/);
    assert.match(translateServerMessage(refusal, "de"), /^Das Gebäude kann nicht gelöscht werden: .* \(HTTP 409\)$/);
  });

  test("keeps the route appended in development", () => {
    assert.equal(
      translateServerMessage("The motion was not found. (from GET /x)", "de"),
      "Der Antrag wurde nicht gefunden. (from GET /x)",
    );
  });

  test("a sentence that names no reason gets one, in English too, keeping the status", () => {
    const refusal = "The motion cannot be published in its current state. (HTTP 409)";
    // The same 409 covers timing, a motion that moved on and a draft Core cannot
    // publish, so the explanation names none of them.
    assert.match(translateServerMessage(refusal, "en"), /^The motion was not published, because its state does not allow it\. .* \(HTTP 409\)$/);
    assert.doesNotMatch(translateServerMessage(refusal, "en"), /30 minutes/);
    assert.match(translateServerMessage(refusal, "de"), /^Der Antrag wurde nicht veröffentlicht, .* \(HTTP 409\)$/);
    assert.match(translateServerMessage(refusal, "ru"), /^Голосование не опубликовано: .* \(HTTP 409\)$/);
    assert.equal(
      translateServerMessage("The invite is no longer claimable.", "en"),
      "This invitation cannot be used with this account. If it was sent to another email address, sign in with that address. Otherwise it was accepted, withdrawn, or it expired: ask the building's administrator for a new one.",
    );
  });

  test("every explained sentence reads in all three languages, and says more than Core", () => {
    assert.ok(EXPLAINED_SENTENCES.size >= 10);
    for (const [sentence, explained] of EXPLAINED_SENTENCES) {
      for (const locale of ["en", "de", "ru"] as const) {
        assert.ok(explained[locale].length > 0, `${sentence} ${locale}`);
      }
      assert.notEqual(explained.en, sentence);
    }
  });

  test("translates a sentence the dictionary already holds", () => {
    assert.equal(translateServerMessage(en.motions.notFound, "de"), de.motions.notFound);
    assert.equal(translateServerMessage(en.settings.deleteRefused, "ru"), ru.settings.deleteRefused);
  });

  test("an unknown sentence stays English rather than disappearing", () => {
    assert.equal(translateServerMessage("Something new from Core.", "de"), "Something new from Core.");
    assert.equal(translateServerMessage("constructor", "ru"), "constructor");
  });

  test("every sentence in the table is translated into both languages", () => {
    assert.ok(KNOWN_SENTENCES.size > 50);
    for (const [sentence, translations] of KNOWN_SENTENCES) {
      assert.ok(translations.de.length > 0 && translations.ru.length > 0, sentence);
    }
  });
});

describe("the legal texts", () => {
  const headings = (text: string) => text.match(/^#{1,3} /gm)?.length;
  const version = (text: string) => /\d{4}-\d{2}-\d{2}/.exec(text)?.[0];

  for (const document of ["privacy-policy", "terms-of-service"] as const) {
    test(`${document} exists in each language, at the version of the English`, async () => {
      const english = await readLegalDocument(document);
      for (const locale of SUPPORTED_LOCALES) {
        const text = await readLegalDocument(document, locale);
        assert.equal(version(text), version(english), locale);
        assert.equal(headings(text), headings(english), locale);
      }
    });
  }

  test("the privacy policy names all three cookies in each language", async () => {
    for (const locale of SUPPORTED_LOCALES) {
      const text = await readLegalDocument("privacy-policy", locale);
      assert.match(text, /`session`/, locale);
      assert.match(text, /`locale`/, locale);
      assert.match(text, /`ballot-pass`/, locale);
    }
  });
});
