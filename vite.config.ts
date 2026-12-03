import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";

// Strict Content Security Policy for production builds only (Vite's dev server
// injects inline scripts for hot reload, which a strict policy would block).
function csp(supabaseUrl: string): Plugin {
  const supabase = supabaseUrl ? new URL(supabaseUrl).origin : "";
  const policy = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    `connect-src 'self' ${supabase} https://api.openai.com wss://api.openai.com`,
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
  ].join("; ");
  return {
    name: "csp",
    apply: "build",
    transformIndexHtml: (html) =>
      html.replace("<head>", `<head>\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`),
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ".", "VITE_");
  return {
    plugins: [react(), csp(env.VITE_SUPABASE_URL ?? "")],
    server: { host: true },
  };
});
