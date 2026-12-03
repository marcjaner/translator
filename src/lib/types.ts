export type Lang = "zh" | "es" | "en";
/** The non-Chinese side of the pair. Chinese is always the other side. */
export type Pair = "es" | "en";
export type Mode = "live" | "written";

/** One turn of conversation context sent to the translator. */
export interface Turn {
  source: string;
  translation: string;
}

export interface Message {
  id: string;
  mode: Mode;
  source_lang: Lang;
  target_lang: Lang;
  source_text: string;
  translation: string;
  pinyin: string | null;
  created_at: string;
  status?: "pending" | "error";
  error?: string;
}

export const LANG_LABEL: Record<Lang, string> = { zh: "中文", es: "Español", en: "English" };
export const LANG_SHORT: Record<Lang, string> = { zh: "中文", es: "ES", en: "EN" };

export const hasCJK = (s: string) => /[㐀-鿿豈-﫿]/.test(s);
