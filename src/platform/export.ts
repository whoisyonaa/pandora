import type { ExportResult } from "./types";

export type Destination = {
  chooseExport(name: string): Promise<{ ticket?: string }>;
  finishExport(ticket: string, text: string | null): Promise<void>;
};

/**
 * Only a suggested filename crosses the boundary while the OS picker is open.
 * The vault can lock or change in the meantime. Never hand over CSV before the
 * caller has checked the live session again. Tickets are local and single-use.
 */
export async function writeToChosenFile(target: Destination, name: string, prepare: () => Promise<string>): Promise<ExportResult> {
  const { ticket } = await target.chooseExport(name);
  if (!ticket) return "cancelled";
  let text: string;
  try {
    text = await prepare();
  } catch (error) {
    await target.finishExport(ticket, null).catch(() => undefined);
    throw error;
  }
  await target.finishExport(ticket, text);
  return "saved";
}
