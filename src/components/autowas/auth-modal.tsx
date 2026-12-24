import type { ReactNode } from "react";

import { useAuthModal, type OpenAuthModalOptions } from "@/components/autowas/use-auth-modal";

/** A button that opens the sign-in modal (see use-auth-modal.ts). */
export function AuthModalButton({
  mode = "sign-in",
  returnPath,
  className,
  children,
  testId,
}: OpenAuthModalOptions & { className?: string; children: ReactNode; testId?: string }) {
  const open = useAuthModal();
  return (
    <button
      type="button"
      className={className}
      aria-haspopup="dialog"
      data-testid={testId}
      onClick={() => open({ mode, returnPath })}
    >
      {children}
    </button>
  );
}
