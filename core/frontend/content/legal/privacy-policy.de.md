# Datenschutzerklärung

Version: 2026-11-30

Agora ist ein Studierendenprojekt von 42 Berlin: ein Prototyp für Abstimmungen in Wohngebäuden. Diese Fassung gilt für den Prototyp, wie er für das Team und für die Bewertung bei 42 läuft, mit Testkonten und Testdaten. Vor einer Öffnung für die Allgemeinheit wird sie neu geschrieben.

Teile von Agora werden noch gebaut. Alles, was mit „(noch nicht aktiv)“ markiert ist, beschreibt, wie es funktionieren wird, sobald es eingeschaltet ist; bis dahin geschieht es nicht.

## Wer verantwortlich ist

Das Agora-Team: Eduardo, Mikhail, Matthias und Oleksandr, Studierende an der 42 Berlin.

Kontakt für alles rund um Ihre Daten: contact@agora.example

## Nur erfundene Daten verwenden

Dieser Prototyp darf nur Testdaten enthalten. Verwenden Sie einen erfundenen Namen und eine erfundene E-Mail-Adresse (zum Beispiel `alice@agora.example`) und geben Sie keine echten personenbezogenen Daten ein, weder Ihre eigenen noch die anderer. Konten für echte Personen gibt es erst mit einer öffentlichen Version von Agora und einer neuen Fassung dieser Erklärung. Das Team kann alle Daten jederzeit und ohne Ankündigung löschen oder zurücksetzen.

## Was wir speichern und warum

| Was | Warum | Wie lange |
| --- | --- | --- |
| Ihre E-Mail-Adresse | Um Sie anzumelden. Agora schreibt Ihnen, nachdem Sie Ihre Daten heruntergeladen haben und nachdem Sie Ihr Konto gelöscht haben. Wir werden auch E-Mails zur Bestätigung, zur Passwort-Zurücksetzung und für Einladungen senden (noch nicht aktiv). Die Verwaltung Ihres Gebäudes sieht Ihre Adresse in der Liste der Einheiten und auf der Seite Ihrer Einheit. In diesem Prototyp geht jede E-Mail an ein Testpostfach des Teams und erreicht Sie nie | Bis Sie Ihr Konto löschen (siehe Einladungen). Das Testpostfach behält die letzten 200 E-Mails, bis das Team seinen Container ersetzt |
| Ihr Vor- und Nachname, falls Sie sie angeben | Um Ihnen Ihren Namen in Ihrem Konto zu zeigen. Andere Mitglieder und die Verwaltung Ihres Gebäudes sehen ihn nicht | Bis Sie Ihr Konto löschen oder die Angabe ändern |
| Ihr Passwort | Nur als gesalzener Hash gespeichert (Argon2id); niemand, auch nicht das Team, kann es lesen | Bis Sie Ihr Konto löschen oder das Passwort ändern |
| Ihr Geheimnis für den zweiten Faktor und Ihre Wiederherstellungscodes (noch nicht aktiv) | Für die Zwei-Faktor-Anmeldung; die Wiederherstellungscodes werden nur als Hashes gespeichert | Bis Sie Ihr Konto löschen |
| Ihre Sitzungen | Um Sie angemeldet zu halten | 60 Minuten ohne Aktivität im Browser; insgesamt höchstens 30 Tage |
| Ihre Mitgliedschaften: Gebäude, Einheit, Rolle (Eigentümer oder Mieter), Beginn und Ende | Um zu entscheiden, was Sie sehen dürfen und über welche Anträge Ihre Einheit abstimmen darf | Als Historie des Gebäudes aufbewahrt (siehe „Ihr Konto löschen“) |
| An Sie gesendete Einladungen: Ihre E-Mail, die Einheit und die Rolle | Damit Sie einem Gebäude beitreten können; eine Einladung ist 7 Tage gültig | Als Historie des Gebäudes aufbewahrt, markiert als verwendet oder zurückgezogen. Wenn Sie Ihr Konto löschen, werden die von Ihnen verwendeten Einladungen gelöscht; eine nie verwendete Einladung behält Ihre E-Mail-Adresse (schreiben Sie uns, um sie entfernen zu lassen, siehe „Ihre Rechte“). |
| Anträge auf Erstellung einer Organisation: Name und Adresse | Damit der Plattformbetreiber sie genehmigen kann | Als Historie der Organisation aufbewahrt, bis die antragstellende Person ihr Konto löscht |
| Anträge, ihr Statusverlauf und ihre Ergebnisse, mit den Kontonummern der Personen aus der Verwaltung, die einen Antrag erstellt und veröffentlicht haben | Die Aufzeichnung des Gebäudes darüber, was entschieden wurde | Als Historie des Gebäudes aufbewahrt |
| Die Stimmen Ihrer Einheit (siehe „Über Ihre Stimme“) | Um die Abstimmung auszuzählen und Ihrer Einheit einen Beleg zu geben | Als Historie des Gebäudes aufbewahrt |
| Wer bei einem Antrag für Ihre Einheit abstimmen darf: Ihre Kontonummer und Ihre Einheit | Um die Stimme Ihrer Einheit von Ihnen anzunehmen | Bei der Aufzeichnung des Antrags aufbewahrt. Die Abstimmungskomponente behält ihre eigene Kopie Ihrer Kontonummer. Sie entfernt die Kopie, nachdem Sie Ihr Konto gelöscht haben (noch nicht aktiv, siehe „Ihr Konto löschen“) |
| Benachrichtigungen über veröffentlichte Anträge, gesendet an jede Mitgliedschaft, die bei der Veröffentlichung abstimmen darf, und wann Sie sie geöffnet haben | Um Sie über eine neue Abstimmung zu informieren. Die Liste der Stimmberechtigten wird erst später festgelegt, wenn die Abstimmung beginnt, daher garantiert eine Benachrichtigung nicht, dass Sie abstimmen dürfen | Als Historie des Gebäudes aufbewahrt. Wenn Sie Ihr Konto löschen, werden die Zeitpunkte des Öffnens entfernt |
| Technische Protokolle von Anfragen: Zeit, IP-Adresse, URL, Antwort, Browser und verweisende Seite | Um den Dienst am Laufen und sicher zu halten | Bis zu 14 Tage im Protokollspeicher. Die Protokolldatei jedes Server-Containers behält sie, bis das Team den Container entfernt oder ersetzt |

Wir verkaufen Ihre Daten niemals, zeigen Ihnen keine Werbung und verwenden keine Analyse- oder Tracking-Werkzeuge.

## Über Ihre Stimme

- **Stimmen gehören Einheiten, nicht Personen.** Die Stimme einer Einheit enthält die Einheit, die Wahl, ihr Gewicht, einen Zufallswert und den Zeitpunkt der Abgabe; sie enthält nicht, welche Person der Einheit sie abgegeben hat. Wenn mehrere Personen für eine Einheit abstimmen dürfen, zählt die letzte Stimme.
- **Vor der Versiegelung sieht niemand einen Zwischenstand.** Ergebnisse erscheinen erst, nachdem der Antrag versiegelt ist, und dann für alle Mitglieder des Gebäudes.
- **Die Verwaltungsrolle zeigt nie, wie eine Einheit abgestimmt hat.** Wenn Sie zur Verwaltung gehören und zugleich Eigentümer oder Mieter sind, zeigt Ihre Eigentümer- oder Mieterrolle den Beleg Ihrer eigenen Einheit; Ihre Verwaltungsrolle zeigt niemandes Wahl.
- **Niemandem wird die Stimme einer anderen Einheit gezeigt.** Die Anwendung zeigt niemandem, ob oder wie eine andere Einheit abgestimmt hat, und vor der Versiegelung keine Summen. Nach der Versiegelung zeigt das Ergebnis die Summen, auch wie viele Einheiten abgestimmt haben. In einem kleinen Gebäude, oder wenn keine oder jede Einheit abgestimmt hat, können Mitglieder aus diesen Summen trotzdem ableiten, wer teilgenommen hat und manchmal auch wie.
- **Ihr Beleg** zeigt die letzte Stimme Ihrer Einheit und ermöglicht allen, die bei diesem Antrag für die Einheit abstimmen durften, zu prüfen, dass sie im Endergebnis gezählt wurde.
- **Was öffentlich und dauerhaft ist.** Wenn eine Abstimmung beginnt und wenn sie versiegelt wird, wird ein digitaler Fingerabdruck (ein Hash) der Liste der stimmberechtigten Einheiten, der Stimmen und des Ergebnisses in eine öffentliche Blockchain geschrieben (während der Entwicklung eine lokale Testkette, sonst das Testnetz Avalanche Fuji). Diese Fingerabdrücke enthalten keine Namen, E-Mails oder Wahlentscheidungen und können nicht entfernt werden. Mit ihnen kann später jeder prüfen, dass das aufgezeichnete Ergebnis nicht verändert wurde.
- **Was wir technisch sehen können.** Die Stimmen werden auf unserem Server gezählt, der die Wahl jeder Einheit speichert. Das Team, das den Server betreibt, könnte sie dort technisch lesen; nichts in der Anwendung zeigt sie jemandem außerhalb der Einheit. Die Blockchain beweist, dass das Ergebnis nach der Versiegelung nicht verändert wurde; sie beweist nicht, dass sich die Betreiber des Servers davor ehrlich verhalten haben.

## Ihr Konto löschen

Sie können Ihr Konto jederzeit in Ihren Einstellungen löschen, nachdem Sie Ihr Passwort bestätigt haben. Wir entfernen dann sofort Ihre E-Mail-Adresse, Ihren Namen, Ihr Passwort, Ihr Geheimnis für den zweiten Faktor, Ihre Sitzungen und Ihre Verwaltungsrechte, beenden Ihre Mitgliedschaften und löschen die von Ihnen verwendeten Einladungen und die von Ihnen gestellten Anträge auf Erstellung einer Organisation. Außerdem entfernen wir die Zeitpunkte, zu denen Sie Benachrichtigungen geöffnet haben, in Ihren aktuellen und Ihren beendeten Mitgliedschaften. Die Benachrichtigungen selbst bleiben. Eine nie verwendete Einladung behält Ihre E-Mail-Adresse (siehe Tabelle oben). Im selben Schritt erfassen wir eine Anfrage an die Abstimmungskomponente, ihre eigene Verbindung zu Ihrem Konto zu entfernen. Wir senden sie erst, wenn das Team die Zustellung einschaltet. In diesem Prototyp ist die Zustellung ausgeschaltet. Sobald sie eingeschaltet ist, läuft sie, wenn die Abstimmungskomponente erreichbar ist, sodass sie eine Weile dauern kann (noch nicht aktiv).

Was bleibt: eine interne Kontonummer, die Daten Ihrer Mitgliedschaften, die Benachrichtigungen, die Sie erhalten haben, die Anträge, über die Sie abstimmen durften, die Anträge, die Sie als Verwaltung erstellt oder veröffentlicht haben, und die Stimmen Ihrer Einheit, weil sie zur Einheit und zur Aufzeichnung des Gebäudes gehören. Diese nennen Sie nicht mehr, können Sie aber zusammen mit Ihrem Gebäude und Ihrer Einheit noch identifizieren, sodass sie personenbezogene Daten bleiben. Außerdem wird ein Vermerk aufbewahrt, dass Ihr Konto gelöscht wurde, damit eine verspätete oder wiederhergestellte Kopie der Daten Ihre Identität nicht zurückbringen kann. Die Löschung Ihres Kontos entfernt nicht, was bereits in technische Protokolle geschrieben wurde.

Sie können auch eine Kopie Ihrer Daten aus Ihren Einstellungen herunterladen.

## Ihre Rechte

Nach der DSGVO können Sie von uns verlangen, Ihnen Ihre Daten zu zeigen, sie zu berichtigen, zu löschen, ihre Verwendung einzuschränken oder ihr zu widersprechen oder sie Ihnen in einem lesbaren Format zu geben. Schreiben Sie an contact@agora.example. Sie können sich auch bei der Berliner Datenschutzbehörde beschweren (Berliner Beauftragte für Datenschutz und Informationsfreiheit).

Wir verarbeiten Ihre Daten, um den von Ihnen gewählten Dienst bereitzustellen (DSGVO Art. 6 Abs. 1 lit. b) und ihn sicher zu halten (unser berechtigtes Interesse, Art. 6 Abs. 1 lit. f). Wir treffen keine automatisierten Entscheidungen über Sie.

## Cookies und Browserspeicher

Wir verwenden drei Arten von Cookies. `session` hält Sie angemeldet. `locale` speichert die von Ihnen gewählte Sprache für ein Jahr und besteht nur, wenn Sie eine wählen. `ballot-pass` erlaubt einem geöffneten Stimmzettel, Ihre Stimme 10 Minuten lang zu senden. Jedes gehört zu einem Antrag, und Ihr Browser sendet es nur mit den Stimmen dieses Antrags. Ihr Browser kann eines für jeden geöffneten Stimmzettel halten. Keines davon kann von den Skripten der Seite gelesen werden, und alle werden nur an Agora gesendet. Ihr Browser speichert außerdem drei Dinge für Agora. Er speichert Ihre Wahl des hellen oder dunklen Designs. Er speichert die Benachrichtigungen, die Sie geöffnet haben, bis Agora sie annimmt oder ablehnt. Der geöffnete Tab speichert jede Stimme, die er abgegeben hat, mit ihrer Wahl, dem Zeitpunkt und einem Fingerabdruck der Stimme, bis Sie den Tab schließen, die Stimme zurückziehen, sich abmelden oder Ihr Konto löschen. Es gibt keine weiteren Cookies und nichts von Dritten.

## Wer Ihre Daten sonst sieht

Niemand außerhalb des Teams, abgesehen von den oben beschriebenen öffentlichen Fingerabdrücken in der Blockchain und einem Fall, den Sie selbst auslösen: Wenn Sie einen Beleg im Testnetz prüfen, unter `/verify` oder mit „Stimme prüfen“ bei einem versiegelten Antrag, fragt Ihr Browser einen öffentlichen Avalanche-Server nach dem Eintrag des Antrags im Agora-Vertrag und nach der Transaktion, die ihn geschrieben hat. Dieser Server sieht Ihre IP-Adresse, die Kennung des Antrags und den Hash der Transaktion. Die Belegdatei selbst bleibt in Ihrem Browser. Ansonsten liefert Agora die Schriften selbst aus, und die Seiten laden nichts von anderen Websites.

## Alter

Sie müssen mindestens 16 Jahre alt sein, um ein Konto zu erstellen.

## Änderungen

Wenn sich diese Erklärung ändert, wird die neue Fassung hier mit einem neuen Datum veröffentlicht.
