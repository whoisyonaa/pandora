import { Delete } from "lucide-react";
import { useRef } from "react";
import { IconButton, TextField } from "../primitives";

type Props = {
  label: string;
  value: string;
  onChange: (pin: string) => void;
  hint?: string;
  error?: string | null;
  disabled?: boolean;
  autoFocus?: boolean;
};

/** Keep a separate erase action visible at 4 and 12 digits. Physical editing stays native. */
export function PinInput({ value, onChange, ...rest }: Props) {
  const field = useRef<HTMLInputElement>(null);
  return <TextField ref={field} {...rest} type="password" inputMode="numeric" autoComplete="off" maxLength={12}
    value={value} onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 12))}
    trailing={<IconButton label={"Стереть последнюю цифру: " + rest.label} disabled={rest.disabled || !value}
      onClick={() => { onChange(value.slice(0, -1)); field.current?.focus(); }}><Delete size={19}/></IconButton>} />;
}
