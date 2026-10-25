"use client";

import { useActionState } from "react";
import { masuk, type LoginState } from "./actions";

export function LoginForm() {
  const [state, formAction, pending] = useActionState<LoginState, FormData>(masuk, {});

  return (
    <form action={formAction} className="flex flex-col gap-4">
      <label className="flex flex-col gap-1.5">
        <span className="text-sm text-muted">Email pembelian</span>
        <input
          name="email"
          type="email"
          required
          autoComplete="email"
          defaultValue={state.email}
          placeholder="nama@email.com"
          className="input"
        />
      </label>
      <label className="flex flex-col gap-1.5">
        <span className="text-sm text-muted">License key</span>
        <input
          name="license_key"
          required
          defaultValue={state.licenseKey}
          autoComplete="off"
          spellCheck={false}
          placeholder="TN-XXXX-XXXX-XXXX-XXXX"
          className="input font-mono uppercase tracking-wider"
        />
      </label>

      {state.error && (
        <p role="alert" className="rounded-lg border border-loss/30 bg-loss/10 px-3 py-2 text-sm text-loss">
          {state.error}
        </p>
      )}

      <button type="submit" disabled={pending} className="btn-primary mt-1">
        {pending ? "Memeriksa lisensi…" : "Masuk"}
      </button>
    </form>
  );
}
