import { useCallback, useEffect, useRef, useState } from "react";

import { useSiteAuth } from "@/components/autowas/admin-access";
import {
  requestFormToken,
  submitPublicForm,
  type FormName,
  type SubmitResult,
} from "@/lib/public-api";

/**
 * One public form's submission (F4.5): fetches the signed start token when the form appears,
 * blocks double submits, keeps the Idempotency-Key while the same payload is retried and renews it
 * (and the token) after a stored request or a changed payload.
 */
export type SubmissionState =
  { status: "idle" } | { status: "submitting" } | { status: "done"; result: SubmitResult };

/** A v4 UUID for the Idempotency-Key (randomUUID needs a secure context; fall back to random bytes). */
function newKey(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function useFormSubmission(form: FormName) {
  const { apiOrigin, sessionToken } = useSiteAuth();
  const [state, setState] = useState<SubmissionState>({ status: "idle" });
  const busy = useRef(false);
  const token = useRef<Promise<string | null> | null>(null);
  const attempt = useRef<{ key: string; payload: string } | null>(null);

  const refreshToken = useCallback(() => {
    token.current = requestFormToken(apiOrigin, form);
  }, [apiOrigin, form]);

  // The token's age is what proves the minimum fill time: fetch it as soon as the form shows.
  useEffect(() => {
    refreshToken();
  }, [refreshToken]);

  const submit = useCallback(
    async (body: Record<string, unknown>): Promise<SubmitResult | null> => {
      if (busy.current) return null;
      busy.current = true;
      setState({ status: "submitting" });
      try {
        const payload = JSON.stringify(body);
        if (!attempt.current || attempt.current.payload !== payload) {
          attempt.current = { key: newKey(), payload };
        }
        if (!token.current) refreshToken();
        const formToken = await token.current;
        const key = attempt.current.key;
        const send = (session: string | null) =>
          submitPublicForm(apiOrigin, form, body, {
            idempotencyKey: key,
            formToken,
            sessionToken: session,
          });
        // Signed in (F4.7): the session token links the request to the customer; a guest sends none.
        const session = sessionToken ? await sessionToken(false) : null;
        let result = await send(session);
        // A cached Clerk token may just have expired: retry once with a fresh one, same key.
        if (result.kind === "session-expired" && session && sessionToken)
          result = await send(await sessionToken(true));
        if (result.kind === "stored" || result.kind === "key-conflict") attempt.current = null;
        if (result.kind === "stored" || result.kind === "form-check" || !formToken) refreshToken();
        setState({ status: "done", result });
        return result;
      } finally {
        busy.current = false;
      }
    },
    [apiOrigin, form, refreshToken, sessionToken],
  );

  const reset = useCallback(() => setState({ status: "idle" }), []);
  const result = state.status === "done" ? state.result : null;
  return { state, result, submitting: state.status === "submitting", submit, reset };
}

/**
 * Honeypot: hidden from people and screen readers, left empty by them; bots that fill every field
 * get a "success" without anything being stored. The API reads the field `website`.
 */
export function Honeypot() {
  return (
    <div className="aw-hp" aria-hidden="true">
      <label>
        Website
        <input type="text" name="website" tabIndex={-1} autoComplete="off" defaultValue="" />
      </label>
    </div>
  );
}

/** Server field errors ("customer.email") → the form's field names ("email"). */
export function serverFieldErrors(fields: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [path, message] of Object.entries(fields)) {
    const name = path.split(".").at(-1) ?? path;
    if (!out[name]) out[name] = message;
  }
  return out;
}
