import { wipe } from "./bytes";
import { MAX_VAULT_BYTES } from "./crypto";

/** File.text() replaces malformed byte sequences silently. Never alter a CSV password that way. */
export async function readImportFile(file: Pick<File, "size" | "arrayBuffer">): Promise<string> {
  if (file.size > MAX_VAULT_BYTES) throw new Error("Максимальный размер файла — 64 МиБ");
  let bytes: Uint8Array;
  try { bytes = new Uint8Array(await file.arrayBuffer()); }
  catch { throw new Error("Не удалось прочитать файл. Проверьте доступ к нему"); }
  try {
    if (bytes.byteLength !== file.size) throw new Error("Размер файла изменился. Выберите его заново");
    const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
    try { return new TextDecoder(encoding, { fatal: true }).decode(bytes); }
    catch { throw new Error("Не удалось определить текст без потери символов. Сохраните файл в UTF-8"); }
  } finally { wipe(bytes); }
}
