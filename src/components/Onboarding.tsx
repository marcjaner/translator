import { useState } from "react";
import { api, errorText } from "../lib/api";
import { supabase } from "../lib/supabase";

/** Saves the user's OpenAI key into Vault (server side), then checks OpenAI accepts it. */
export function KeyForm({ onSaved, onCancel }: { onSaved: (last4: string) => void; onCancel?: () => void }) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const { data: last4, error } = await supabase.rpc("set_openai_key", { p_key: key.trim() });
    if (error) {
      setBusy(false);
      setError(error.message.includes("invalid key") ? "That doesn't look like an OpenAI key (it starts with sk-)." : error.message);
      return;
    }
    try {
      await api.checkKey();
    } catch (err) {
      await supabase.rpc("delete_openai_key");
      setBusy(false);
      setError(errorText(err));
      return;
    }
    setBusy(false);
    setKey("");
    onSaved(last4 as string);
  };

  return (
    <form onSubmit={save}>
      <input
        type="password"
        autoComplete="off"
        spellCheck={false}
        placeholder="sk-…"
        value={key}
        onChange={(e) => setKey(e.target.value)}
        autoFocus
      />
      <button className="primary" disabled={busy || key.trim().length < 20}>
        {busy ? "Checking…" : "Save key"}
      </button>
      {onCancel && (
        <button type="button" className="link" onClick={onCancel}>
          Cancel
        </button>
      )}
      {error && <p className="form-error">{error}</p>}
    </form>
  );
}

export function KeySetup({ onSaved }: { onSaved: (last4: string) => void }) {
  return (
    <main className="onboard">
      <h1>Your OpenAI key</h1>
      <p className="muted">
        Translation runs on your own OpenAI account. The key is stored encrypted on the server and never sent back to
        this device.
      </p>
      <KeyForm onSaved={onSaved} />
      <p className="muted small">
        Create one at{" "}
        <a href="https://platform.openai.com/api-keys" target="_blank" rel="noreferrer">
          platform.openai.com/api-keys
        </a>
        . Set a monthly limit there to cap spending.
      </p>
      <button className="link" onClick={() => supabase.auth.signOut()}>
        Sign out
      </button>
    </main>
  );
}
