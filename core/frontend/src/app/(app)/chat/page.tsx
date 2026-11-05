"use client";

import { useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { Send, Sparkles } from "lucide-react";

import { PageContainer, PageHeader } from "@/components/page-header";
import { ErrorState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api/client";
import { useT } from "@/lib/i18n/provider";

type Turn = { id: string; question: string; answer: string | null };

/**
 * The RAG index lives on the backend and is not wired yet, so every answer is
 * the honest "not implemented" response from `/api/chat`. The transcript shape
 * is real, which is what the future implementation plugs into.
 */
export default function ChatPage() {
  const t = useT();
  const [draft, setDraft] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);

  const ask = useMutation({
    mutationFn: (question: string) => api.ask(question),
    onSuccess: (response, question) => {
      setTurns((previous) => [
        ...previous,
        { id: `${previous.length}-${question}`, question, answer: response.answer },
      ]);
      setDraft("");
    },
  });

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const question = draft.trim();
    if (!question || ask.isPending) return;
    ask.mutate(question);
  }

  return (
    <PageContainer className="max-w-3xl">
      <PageHeader
        title={t.chat.title}
        description={t.chat.subtitle}
        actions={<Badge variant="outline">{t.chat.notImplementedBadge}</Badge>}
      />

      <div className="mt-6 flex flex-col gap-4">
        {turns.length === 0 ? (
          <Card variant="dashed" className="p-5">
            <p className="flex items-center gap-2 text-sm font-medium">
              <Sparkles className="size-4 text-primary" aria-hidden />
              {t.chat.examplesTitle}
            </p>
            <ul className="mt-3 flex flex-wrap gap-2">
              {t.chat.examples.map((example) => (
                <li key={example}>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setDraft(example)}
                    disabled={ask.isPending}
                  >
                    {example}
                  </Button>
                </li>
              ))}
            </ul>
          </Card>
        ) : (
          <ol aria-live="polite" className="flex flex-col gap-4">
            {turns.map((turn) => (
              <li key={turn.id} className="flex flex-col gap-2">
                <p className="ml-auto max-w-[85%] rounded-xl rounded-br-sm bg-primary px-3.5 py-2.5 text-sm text-primary-foreground">
                  {turn.question}
                </p>
                <p className="max-w-[85%] rounded-xl rounded-bl-sm border border-border bg-card px-3.5 py-2.5 text-sm text-pretty">
                  {turn.answer}
                </p>
              </li>
            ))}
          </ol>
        )}

        {ask.isError ? <ErrorState error={ask.error} /> : null}

        <form onSubmit={onSubmit} className="flex gap-2">
          <Input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={t.chat.placeholder}
            aria-label={t.chat.title}
            className="h-9"
          />
          <Button type="submit" size="lg" disabled={!draft.trim()} loading={ask.isPending}>
            <Send aria-hidden />
            {ask.isPending ? t.chat.sending : t.chat.send}
          </Button>
        </form>

        <p className="text-xs text-muted-foreground text-pretty">{t.chat.disclaimer}</p>
      </div>
    </PageContainer>
  );
}
