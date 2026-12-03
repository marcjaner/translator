/** Pinyin with tone marks, generated on the device (no model call). Loaded lazily: the dictionary is large. */
let lib: Promise<typeof import("pinyin-pro")> | null = null;

export async function toPinyin(text: string): Promise<string> {
  lib ??= import("pinyin-pro");
  const { pinyin } = await lib;
  return pinyin(text, { nonZh: "consecutive", type: "string" })
    .replace(/\s+([，。！？、；：,.!?;:])/g, "$1")
    .replace(/([，。！？；：])/g, (p) => ({ "，": ", ", "。": ". ", "！": "! ", "？": "? ", "；": "; ", "：": ": " })[p] ?? p)
    .replace(/\s+/g, " ")
    .trim();
}
