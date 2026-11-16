"use client";

import { useEffect, useRef } from "react";
import {
  useForm,
  type FieldValues,
  type Path,
  type UseFormProps,
  type UseFormReturn,
} from "react-hook-form";

import { useLocale } from "@/lib/i18n/provider";

/**
 * `useForm`, with its messages following a change of language. A message is text from
 * the moment its field was checked, so a field that shows one is checked again in the
 * new language. What was typed stays.
 */
export function useLocalizedForm<
  TFieldValues extends FieldValues = FieldValues,
  TContext = unknown,
  TTransformedValues = TFieldValues,
>(
  props?: UseFormProps<TFieldValues, TContext, TTransformedValues>,
): UseFormReturn<TFieldValues, TContext, TTransformedValues> {
  const form = useForm(props);
  const locale = useLocale();
  const checkedIn = useRef(locale);

  useEffect(() => {
    if (checkedIn.current === locale) return;
    checkedIn.current = locale;
    // `root` is the form's own error, set by hand, not a field to check.
    const fields = Object.keys(form.formState.errors).filter(
      (name) => name !== "root",
    ) as Path<TFieldValues>[];
    if (fields.length > 0) void form.trigger(fields);
  }, [locale, form]);

  return form;
}
