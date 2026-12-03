# Translator

Chinese ⇄ Spanish / English translator for the phone. Web app (add to Home Screen), two modes:

- **Live**: phone flat on the table, one half per person. Hold to talk; speech is translated in real
  time (`gpt-realtime-translate`, one WebRTC session per direction). The translated audio is held
  while anyone is talking and plays from the start on release (`public/gate-worklet.js`), so it never
  talks over the speaker. The mic is only requested on the first press.
- **Written**: a conversation thread. Type, dictate (streaming transcript with a provisional
  translation while you speak) or draw Chinese characters. Tap ▶ to hear a translation.

Conversations are kept in memory only (v1 stores no history). The last 6 turns are sent as context
with each written translation.

## How it fits together

```
browser ──(sign-in, key metadata)──────────▶ Supabase Auth + Postgres
browser ──(translate / speech / handwriting)▶ Supabase Edge Function `api` ──▶ OpenAI
browser ──(get short-lived realtime token)──▶ Edge Function ──▶ OpenAI
browser ══(live audio + dictation, WebRTC)══▶ OpenAI Realtime (with the short-lived token)
```

- **Your own OpenAI key (BYOK).** Each user's key is stored encrypted in Supabase Vault
  (`set_openai_key` RPC). Only the Edge Function can read it (`get_openai_key` is granted to
  `service_role` only). The key never goes back to the browser.
- **Models** (override with function secrets, no code change):
  `MODEL_TEXT` (`gpt-6-luna`, reasoning `none`) for translation and handwriting,
  `MODEL_TTS` (`gpt-4o-mini-tts`, voice `marin`), `MODEL_DICTATION` (`gpt-live-transcribe`),
  `MODEL_REALTIME_TRANSLATE` (`gpt-realtime-translate`), `MODEL_LIVE_TRANSCRIBE` (`gpt-realtime-whisper`).
  Note: OpenAI deprecates `gpt-4o-mini-tts` on 2027-01-06 and lists no replacement for
  `/v1/audio/speech` yet.

## Sign-in

Email + password; the same form signs in or creates the account. Email confirmations are off, so
the app sends no email. (Supabase's free tier only allows custom email templates with your own
SMTP; once that's set up, `supabase/templates/code.html` is ready for 6-digit code sign-in.)

## China

v1 assumes the user has a VPN or roaming mobile data. OpenAI is blocked on Chinese networks; the
app shows "Turn on your VPN or use mobile data" when it can't reach the service.

## Develop

```bash
pnpm install
cp .env.example .env   # fill VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY
pnpm dev               # http://localhost:5173
```

`http://localhost:5173/?preview` (and `?preview&live`) renders the UI without signing in. Dev only.

Microphone access needs HTTPS (or localhost), so test on a phone through the deployed URL.

## Deploy

```bash
# Supabase (once)
supabase link --project-ref <ref>
supabase db push                 # schema + Vault functions
supabase config push             # auth settings (site URL, password sign-in, no confirmations)
supabase functions deploy api --no-verify-jwt

# Frontend (Vercel)
vercel env add VITE_SUPABASE_URL production
vercel env add VITE_SUPABASE_ANON_KEY production
vercel --prod
```

Deploy the function with `--no-verify-jwt`: it verifies the user's token itself (`getClaims`),
which works with the project's asymmetric JWT signing keys.

## License

MIT
