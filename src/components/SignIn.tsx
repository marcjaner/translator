import { useState } from "react";
import { supabase } from "../lib/supabase";

/**
 * One form for both: signs in, or creates the account if the email is new.
 * (Email confirmations are off, so no email is ever sent.)
 */
export function SignIn() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const creds = { email: email.trim(), password };
    const signIn = await supabase.auth.signInWithPassword(creds);
    if (signIn.error) {
      if (signIn.error.code === "invalid_credentials") {
        const signUp = await supabase.auth.signUp(creds);
        if (signUp.error) {
          setError(signUp.error.code === "user_already_exists" ? "Wrong password." : signUp.error.message);
        }
      } else setError(signIn.error.message);
    }
    setBusy(false);
  };

  return (
    <main className="onboard">
      <h1>Translator</h1>
      <p className="muted">中文 ⇄ Español / English</p>
      <form onSubmit={submit}>
        <input
          type="email"
          inputMode="email"
          autoComplete="username"
          placeholder="Email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
          autoFocus
        />
        <input
          type="password"
          autoComplete="current-password"
          placeholder="Password (8+ characters)"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          minLength={8}
          required
        />
        <button className="primary" disabled={busy || !email.includes("@") || password.length < 8}>
          {busy ? "…" : "Continue"}
        </button>
      </form>
      <p className="muted small">New email? This creates your account.</p>
      {error && <p className="form-error">{error}</p>}
    </main>
  );
}
