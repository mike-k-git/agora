import { mergeProps } from "@base-ui/react/merge-props"
import { useRender } from "@base-ui/react/use-render"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

/**
 * The panel every screen is built out of.
 *
 * It replaced twenty-six hand-written `<div>`s that carried the same four
 * utility classes and had already drifted apart — three paddings, two dashed
 * backgrounds, two ideas of what a focusable card looks like. The variants
 * below are those differences, named.
 *
 * `render` is what lets one component be a `<div>`, a `<ul>`, a `<dl>` and a
 * `<p>`: a panel holding rows must be a list, and a panel holding one sentence
 * must be a paragraph. Forcing them all into `<div>` would trade a real
 * accessibility signal for a smaller API.
 */
const cardVariants = cva("rounded-xl border", {
  variants: {
    variant: {
      default: "border-border bg-card",
      /** A quieter block inside content: a cancellation reason, an archive note. */
      subtle: "border-border bg-muted/50",
      /** Archived, repealed, inactive: present, but no longer in play. */
      muted: "border-border bg-card/50",
      /** Unread, or otherwise asking for the viewer's attention. */
      accent: "border-primary/30 bg-accent/40",
      /** Something failed, or is about to be destroyed. */
      destructive: "border-destructive/30 bg-destructive/5",
      /** Nothing here yet, or an action offered rather than a record shown. */
      dashed: "border-dashed border-border bg-card/40",
    },
    padding: {
      /**
       * The card's children reach its edges — rows, list items, definition
       * lists. They bring their own padding, and the corners have to clip them
       * or the first row squares off the top of the card.
       */
      none: "overflow-hidden",
      sm: "p-3",
      default: "p-4",
      lg: "p-4 sm:p-5",
    },
    interactive: {
      true: "transition-colors hover:border-primary/40 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none",
      false: "",
    },
  },
  defaultVariants: {
    variant: "default",
    padding: "default",
    interactive: false,
  },
})

function Card({
  className,
  variant,
  padding,
  interactive,
  render,
  ...props
}: useRender.ComponentProps<"div"> & VariantProps<typeof cardVariants>) {
  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      {
        className: cn(cardVariants({ variant, padding, interactive }), className),
      },
      props
    ),
    render,
    state: { slot: "card" },
  })
}

/**
 * A titled strip at the top of a card, separated from the body.
 *
 * Most panels in this app take their heading from `Section` instead, which sits
 * outside the card and groups several of them. Use this only when the heading
 * belongs to one panel and has to travel with it.
 */
function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-header"
      className={cn(
        "flex items-start justify-between gap-3 border-b border-border pb-3",
        className
      )}
      {...props}
    />
  )
}

function CardTitle({ className, ...props }: React.ComponentProps<"h3">) {
  return (
    <h3
      data-slot="card-title"
      className={cn("font-heading text-sm font-medium", className)}
      {...props}
    />
  )
}

function CardDescription({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="card-description"
      className={cn("text-sm text-muted-foreground text-pretty", className)}
      {...props}
    />
  )
}

function CardFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-footer"
      className={cn(
        "flex flex-wrap items-center gap-3 border-t border-border pt-3",
        className
      )}
      {...props}
    />
  )
}

export { Card, CardHeader, CardTitle, CardDescription, CardFooter, cardVariants }
