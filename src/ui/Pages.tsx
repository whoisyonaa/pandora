import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "./primitives";

export const PAGE = 40;

export function Pages({ count, page, set }: { count: number; page: number; set: (page: number) => void }) {
  if (count <= PAGE) return null;
  return <div className="reader-pages">
    <Button type="button" aria-label="Назад по списку" icon={<ChevronLeft size={16} />} disabled={!page} onClick={() => set(page - 1)} />
    <span className="meta-label" aria-live="polite">{page + 1} / {Math.ceil(count / PAGE)}</span>
    <Button type="button" aria-label="Дальше по списку" icon={<ChevronRight size={16} />} disabled={(page + 1) * PAGE >= count} onClick={() => set(page + 1)} />
  </div>;
}
