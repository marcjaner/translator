import { useState } from "react";
import { supabase } from "../lib/supabase";
import { KeyForm } from "./Onboarding";

interface Props {
  last4: string;
  email: string | undefined;
  onKeyChanged: (last4: string | null) => void;
  onClose: () => void;
}

export function Settings({ last4, email, onKeyChanged, onClose }: Props) {
  const [replacing, setReplacing] = useState(false);

  const remove = async () => {
    if (!confirm("Remove your OpenAI key from this account?")) return;
    await supabase.rpc("delete_openai_key");
    onKeyChanged(null);
  };

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Settings">
        <div className="sheet-grip" />
        <div className="row">
          <div>
            <div className="row-label">OpenAI key</div>
            <div className="row-value mono">sk-…{last4}</div>
          </div>
          {!replacing && (
            <div className="row-actions">
              <button className="link" onClick={() => setReplacing(true)}>
                Replace
              </button>
              <button className="link danger" onClick={remove}>
                Remove
              </button>
            </div>
          )}
        </div>
        {replacing && (
          <KeyForm
            onSaved={(l4) => {
              setReplacing(false);
              onKeyChanged(l4);
            }}
            onCancel={() => setReplacing(false)}
          />
        )}
        <div className="row">
          <div>
            <div className="row-label">Signed in</div>
            <div className="row-value">{email}</div>
          </div>
          <button className="link" onClick={() => supabase.auth.signOut()}>
            Sign out
          </button>
        </div>
        <p className="muted small">Conversations are not saved. They stay on this screen until you clear them or close the app.</p>
      </div>
    </div>
  );
}
