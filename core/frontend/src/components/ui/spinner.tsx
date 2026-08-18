import { Loader2 } from "lucide-react"

import { cn } from "@/lib/utils"

/**
 * The one spinning thing in the product.
 *
 * It carries no size of its own. Inside a `Button` the size rule in
 * `buttonVariants` already scales icons to the button, so a hard-coded size
 * here would make the spinner the one icon that ignores it. Standalone callers
 * pass the size they want.
 *
 * It is `aria-hidden` because it never appears alone: whatever contains it —
 * a button with `loading`, a region with `aria-busy` — is what announces that
 * something is happening. Pass `label` when that is not true.
 */
function LoadingSpinner({
  className,
  label,
}: {
  className?: string
  label?: string
}) {
  const icon = (
    <Loader2 className={cn("animate-spin", className)} aria-hidden />
  )

  if (!label) {
    return icon
  }

  return (
    <span role="status" className="inline-flex items-center">
      {icon}
      <span className="sr-only">{label}</span>
    </span>
  )
}

export { LoadingSpinner }
