import { reviewedCopy } from "../content/reviewedCopy";
export type Strength = {
  score: 0 | 1 | 2 | 3 | 4;
  bits: number;
  label: string;
  hint: string | null;
};

const COMMON = new Set(
  "123456 123456789 12345678 password qwerty 111111 12345 1234567 1234567890 123123 000000 abc123 password1 iloveyou 1q2w3e4r qwerty123 qwertyuiop 654321 555555 666666 777777 888888 121212 7777777 1qaz2wsx admin admin123 letmein welcome monkey dragon football baseball sunshine princess master shadow superman michael qazwsx trustno1 passw0rd zaq12wsx 1q2w3e 123qwe 159753 asdfgh asdfghjkl zxcvbnm йцукен пароль любовь солнышко наташа 1111 0000 1234 4321 9999"
    .split(" "),
);
const KEYBOARD_ROWS = ["qwertyuiop", "asdfghjkl", "zxcvbnm", "йцукенгшщзхъ", "фывапролджэ", "ячсмитьбю", "1234567890"];

const KEYBOARD_RUNS = KEYBOARD_ROWS.flatMap((row) => Array.from({ length: row.length - 3 }, (_, i) => row.slice(i, i + 4)));

function poolSize(pw: string): number {
  let size = 0;
  if (/[a-z]/.test(pw)) size += 26;
  if (/[A-Z]/.test(pw)) size += 26;
  if (/[0-9]/.test(pw)) size += 10;
  if (/[а-яё]/.test(pw)) size += 33;
  if (/[А-ЯЁ]/.test(pw)) size += 33;
  if (/[^a-zA-Z0-9а-яёА-ЯЁ]/.test(pw)) size += 33;
  return Math.max(size, 10);
}

function penalties(pw: string): { factor: number; hint: string | null } {
  const lower = pw.toLocaleLowerCase();
  if (COMMON.has(lower) || COMMON.has(lower.replace(/[!.@#$]+$/, ""))) return { factor: 0.05, hint: "Это один из самых распространённых паролей" };
  let factor = 1;
  let hint: string | null = null;
  if (/(.)\1{2,}/.test(pw)) {
    factor *= 0.7;
    hint = "Повторяющиеся символы";
  }
  if (KEYBOARD_RUNS.some((run) => lower.includes(run))) {
    factor *= 0.6;
    hint = "Ряд клавиш на клавиатуре";
  }
  if (/(19|20)\d{2}/.test(pw) && pw.length < 14) {
    factor *= 0.8;
    hint ??= "Похоже на год";
  }
  if (/^[A-Za-zА-Яа-яЁё]+\d{1,4}[!.?]?$/.test(pw)) {
    factor *= 0.7;
    hint ??= "Слово и цифры в конце легко подобрать";
  }
  return { factor, hint };
}

const LABELS = ["Очень слабый", "Слабый", "Средний", "Надёжный", reviewedCopy.veryHighStrength] as const;

export function estimateStrength(pw: string): Strength {
  if (!pw) return { score: 0, bits: 0, label: "Нет пароля", hint: null };
  const unique = new Set(pw).size;
  const effectiveLength = Math.min(pw.length, unique * 2);
  const raw = effectiveLength * Math.log2(poolSize(pw));
  const { factor, hint } = penalties(pw);
  const bits = Math.round(raw * factor);
  const score = (bits < 28 ? 0 : bits < 40 ? 1 : bits < 60 ? 2 : bits < 80 ? 3 : 4) as Strength["score"];
  return { score, bits, label: LABELS[score], hint: hint ?? (pw.length < 12 && score < 3 ? "Сделайте длиннее, от 12 символов" : null) };
}
