"use client";

import { useId, type ComponentProps, type ReactNode } from "react";
import { AlertCircle } from "lucide-react";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

/**
 * A labelled control, its hint and its error, wired together.
 *
 * The wiring is the point. Written by hand across seventeen fields it had
 * already drifted: eleven set `aria-invalid`, seven set `aria-describedby`, and
 * the fields in between rendered an error that no screen reader announced.
 * Generating the id here removes the opportunity for that gap rather than
 * fixing the instances of it.
 *
 * `label` is required and takes no default. A control without one is a control
 * only sighted users can identify, and making it optional invites exactly that.
 */
type FieldProps = {
  label: ReactNode;
  /** Pass `errors.field?.message` straight in. Absent means valid. */
  error?: string;
  /** A hint under the control. Hidden while an error is showing. */
  description?: ReactNode;
  /** Class for the wrapper. The control is styled by the system, not here. */
  className?: string;
};

/** What `FormField` hands down to the control it wraps. */
export type ControlProps = {
  id: string;
  "aria-invalid": boolean;
  "aria-describedby": string | undefined;
};

/**
 * The shell, for controls that are not a plain input, select or textarea —
 * `BuildingSelect`, say. The three components below are this with the control
 * filled in, and are what call sites should reach for first.
 */
export function FormField({
  label,
  error,
  description,
  className,
  children,
}: FieldProps & { children: (control: ControlProps) => ReactNode }) {
  const id = useId();
  const errorId = `${id}-error`;
  const descriptionId = `${id}-description`;

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <Label htmlFor={id}>{label}</Label>

      {children({
        id,
        "aria-invalid": Boolean(error),
        // An error replaces the hint, so only ever one of them is pointed at.
        "aria-describedby": error
          ? errorId
          : description
            ? descriptionId
            : undefined,
      })}

      {error ? (
        <p id={errorId} role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : description ? (
        <p id={descriptionId} className="text-xs text-muted-foreground">
          {description}
        </p>
      ) : null}
    </div>
  );
}

export function FormInput({
  label,
  error,
  description,
  className,
  ...props
}: FieldProps & Omit<ComponentProps<typeof Input>, "id" | "className">) {
  return (
    <FormField
      label={label}
      error={error}
      description={description}
      className={className}
    >
      {/* The generated wiring is spread last so a stray `id` at a call site
          cannot silently detach the label from its control. */}
      {(control) => <Input {...props} {...control} />}
    </FormField>
  );
}

export function FormTextarea({
  label,
  error,
  description,
  className,
  ...props
}: FieldProps & Omit<ComponentProps<typeof Textarea>, "id" | "className">) {
  return (
    <FormField
      label={label}
      error={error}
      description={description}
      className={className}
    >
      {(control) => <Textarea {...props} {...control} />}
    </FormField>
  );
}

/**
 * Native `<select>` rather than a listbox built out of divs.
 *
 * Every select in this app is a short list with no search and no multi-select,
 * which is exactly the case the platform control already handles — including
 * on touch, where a custom one is reliably worse. The styling lives here so
 * there is one answer to what a select looks like.
 */
export const selectClassName =
  "h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none dark:bg-input/30";

export type SelectOption = { value: string; label: string };

export function FormSelect({
  label,
  error,
  description,
  className,
  options,
  ...props
}: FieldProps &
  Omit<ComponentProps<"select">, "id" | "children" | "className"> & {
    options: readonly SelectOption[];
  }) {
  return (
    <FormField
      label={label}
      error={error}
      description={description}
      className={className}
    >
      {(control) => (
        <select {...props} {...control} className={selectClassName}>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      )}
    </FormField>
  );
}

/**
 * A native checkbox with its label beside it rather than above.
 *
 * Not built on `FormField`: that shell puts the label over the control, and a
 * checkbox reads as a sentence the box answers. The wiring is the same — one
 * generated id, `aria-invalid`, and one `aria-describedby` target at a time.
 */
export function FormCheckbox({
  label,
  error,
  description,
  className,
  ...props
}: FieldProps & Omit<ComponentProps<"input">, "id" | "type" | "className">) {
  const id = useId();
  const errorId = `${id}-error`;
  const descriptionId = `${id}-description`;

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <div className="flex items-start gap-2">
        <input
          {...props}
          type="checkbox"
          id={id}
          aria-invalid={Boolean(error)}
          aria-describedby={
            error ? errorId : description ? descriptionId : undefined
          }
          className="mt-0.5 size-4 shrink-0 accent-primary aria-invalid:outline-2 aria-invalid:outline-destructive"
        />
        <label htmlFor={id} className="text-sm text-pretty">
          {label}
        </label>
      </div>

      {error ? (
        <p id={errorId} role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : description ? (
        <p id={descriptionId} className="text-xs text-muted-foreground">
          {description}
        </p>
      ) : null}
    </div>
  );
}

/**
 * "What you just tried did not work."
 *
 * There were three of these: a bordered strip with an icon, a plain line with
 * an icon, and a plain line without one — the difference being which file the
 * author happened to copy from. This is the one shape.
 *
 * The icon is not decoration. Red text on its own encodes the failure in colour
 * alone, which is exactly what a viewer who cannot separate red from grey does
 * not receive.
 *
 * For a whole view that failed to load, use `ErrorState` — it offers a retry
 * and owns the space. This is a line about one action.
 */
export function FormError({
  children,
  className,
}: {
  children?: ReactNode;
  className?: string;
}) {
  if (!children) {
    return null;
  }

  return (
    <p
      role="alert"
      className={cn(
        "flex items-start gap-2 text-sm text-destructive text-pretty",
        className,
      )}
    >
      <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
      {children}
    </p>
  );
}
