/**
 * Builds data/matan.json (32 structured lecture-based tickets with step-by-step proofs + notebook fixes)
 * from ../Матанализ/bilety_matan.md
 *   node scripts/build-matan32.js
 */
const fs = require("fs");
const path = require("path");

const HUB_DIR = path.resolve(__dirname, "..");
const ROOT_DIR = path.resolve(HUB_DIR, "..");
const src = path.join(ROOT_DIR, "Матанализ", "bilety_matan.md");

const modules = [
  { id: 1, name: "1. Действительные числа, множества и функции (Б. 1–2)", short: "Числа и функции" },
  { id: 2, name: "2. Предел числовой последовательности (Б. 3–9)", short: "Последовательности" },
  { id: 3, name: "3. Предел функции и сравнение б.м. (Б. 10–14)", short: "Предел функции" },
  { id: 4, name: "4. Непрерывность и асимптоты (Б. 15–18)", short: "Непрерывность" },
  { id: 5, name: "5. Производная и дифференциал (Б. 19–23)", short: "Производная" },
  { id: 6, name: "6. Теоремы о среднем, Лопиталь и формула Тейлора (Б. 24–28)", short: "Средние и Тейлор" },
  { id: 7, name: "7. Исследование функций: монотонность, экстремумы, выпуклость (Б. 29–32)", short: "Исследование функций" }
];

function moduleOf(n) {
  if (n <= 2) return 1;
  if (n <= 9) return 2;
  if (n <= 14) return 3;
  if (n <= 18) return 4;
  if (n <= 23) return 5;
  if (n <= 28) return 6;
  return 7;
}

function stripInlineMarkup(str) {
  return String(str || "")
    .replace(/\*\(([^)]*)\)\*/g, "($1)")
    .replace(/\\left\[\\frac\{0\}\{0\}\\right\]/g, "[0/0]")
    .replace(/\\left\[\\frac\{\\infty\}\{\\infty\}\\right\]/g, "[∞/∞]")
    .replace(/\\left/g, "")
    .replace(/\\right/g, "")
    .replace(/\\alpha/g, "α")
    .replace(/\\beta/g, "β")
    .replace(/\\frac\{([^}]+)\}\{([^}]+)\}/g, "$1/$2")
    .replace(/\\dfrac\{([^}]+)\}\{([^}]+)\}/g, "$1/$2")
    .replace(/x_n/g, "xₙ")
    .replace(/\\mathbb\{R\}/g, "ℝ")
    .replace(/\\mathbb\{Q\}/g, "ℚ")
    .replace(/\\mathbb\{N\}/g, "ℕ")
    .replace(/\\infty/g, "∞")
    .replace(/\\to\b/g, "→")
    .replace(/\\implies\b/g, "⇒")
    .replace(/\\iff\b/g, "⇔")
    .replace(/\\le\b/g, "≤")
    .replace(/\\ge\b/g, "≥")
    .replace(/\\neq\b|\\ne\b/g, "≠")
    .replace(/x_0/g, "x₀")
    .replace(/\$([^$]+)\$/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

const fixes = [
  {
    page: "1.pdf, стр. 9",
    topic: "Билет 2 — Определение монотонности функции",
    bad: "Пропущено условие <b><i>x</i><sub>1</sub> &lt; <i>x</i><sub>2</sub></b>, а для неубывающей ошибочно написано <i>f</i>(<i>x</i><sub>1</sub>) &gt; <i>f</i>(<i>x</i><sub>2</sub>)",
    good: "Для любых <b><i>x</i><sub>1</sub> &lt; <i>x</i><sub>2</sub></b>: строго возрастает при <i>f</i>(<i>x</i><sub>1</sub>) &lt; <i>f</i>(<i>x</i><sub>2</sub>), не убывает при <b><i>f</i>(<i>x</i><sub>1</sub>) ≤ <i>f</i>(<i>x</i><sub>2</sub>)</b>"
  },
  {
    page: "3.pdf, стр. 5",
    topic: "Билет 10 — Пример под графиком sin(x)/x",
    bad: "Под графиком с выколотой точкой (0, 1) написано lim<sub><i>x</i>→∞</sub> sin(<i>x</i>)/<i>x</i> = 1",
    good: "<b>lim<sub><i>x</i>→0</sub> sin(<i>x</i>)/<i>x</i> = 1</b> (при <i>x</i> → ∞ этот предел равен 0, так как (1/<i>x</i>)·sin <i>x</i> — б.м. × ограниченная)"
  },
  {
    page: "3.pdf, стр. 11",
    topic: "Билет 14 — Обозначение o-малого",
    bad: "«<i>α</i> — б.м. более высокого порядка, чем <i>β</i> ⇒ <i>α</i> = <i>o</i>(<i>β</i>), <i>β</i> = <i>o</i>(<i>α</i>)»",
    good: "Только <b><i>α</i> = <i>o</i>(<i>β</i>)</b> (соотношение <i>o</i>-малого несимметрично, в отличие от одного порядка <i>O</i>)"
  },
  {
    page: "4.pdf, стр. 8",
    topic: "Билет 18 — Наклонная асимптота √(x³/(x−1)) на +∞",
    bad: "На +∞ записан ответ со знаком минус: <i>y</i> = −<i>x</i> + 1/2",
    good: "На <b>+∞</b> корень положителен (<i>k</i><sub>+</sub> = 1, <i>b</i><sub>+</sub> = 1/2), поэтому <b><i>y</i> = <i>x</i> + 1/2</b> (а на −∞: <i>y</i> = −<i>x</i> − 1/2)"
  },
  {
    page: "6.pdf, стр. 11",
    topic: "Билет 23 — Формулировка инвариантности первого дифференциала",
    bad: "«не зависит от того, является ли <i>x</i> <b>зависимая</b> переменная или функцией»",
    good: "«не зависит от того, является ли <i>x</i> <b>независимой</b> переменной или дифференцируемой функцией другой переменной»"
  },
  {
    page: "8.pdf, стр. 7",
    topic: "Билет 27 — Определение касания n-го порядка",
    bad: "Записано <i>f</i><sup>(<i>k</i>)</sup>(<i>x</i><sub>0</sub>) = <i>g</i><sup>(<i>k</i>)</sup>(<i>x</i><sub>0</sub>) для ∀<i>k</i> = 0..<b><i>n</i> − 1</b>",
    good: "Производные совпадают вплоть до <b><i>n</i>-го порядка включительно</b>: ∀<i>k</i> = 0, 1, …, <b><i>n</i></b>"
  },
  {
    page: "8.pdf, стр. 9",
    topic: "Билет 28 — Развёрнутая запись Маклорена для eˣ",
    bad: "Пропущено линейное слагаемое: <i>e<sup>x</sup></i> = 1 + <i>x</i>²/2! + <i>x</i>³/3! + …",
    good: "<b><i>e<sup>x</sup></i> = 1 + <i>x</i> + <i>x</i>²/2! + <i>x</i>³/3! + … + <i>x<sup>n</sup></i>/<i>n</i>! + <i>o</i>(<i>x<sup>n</sup></i>)</b>"
  },
  {
    page: "8.pdf, стр. 11",
    topic: "Билет 27 — Остаточный член в форме Коши",
    bad: "В аргументе производной пропущен индекс 0: <i>f</i><sup>(<i>n</i>+1)</sup>(<b><i>x</i></b> + <i>θ</i>(<i>x</i> − <i>x</i><sub>0</sub>))",
    good: "Точка лежит между <i>x</i><sub>0</sub> и <i>x</i>: <b><i>f</i><sup>(<i>n</i>+1)</sup>(<i>x</i><sub>0</sub> + <i>θ</i>(<i>x</i> − <i>x</i><sub>0</sub>))</b>, <i>θ</i> ∈ (0, 1)"
  },
  {
    page: "9.pdf, стр. 4",
    topic: "Билет 30 — 1-е достаточное условие экстремума",
    bad: "Пометка в тетради: «До-во: Не записал. Запиши ты нужное до-во»",
    good: "В Билете 30 добавлено полное пошаговое доказательство через теорему Лагранжа: <i>f</i>(<i>x</i>) − <i>f</i>(<i>x</i><sub>0</sub>) = <i>f</i>′(<i>c</i>)(<i>x</i> − <i>x</i><sub>0</sub>)"
  },
  {
    page: "9.pdf, стр. 5",
    topic: "Билет 31 — Формулировка 3-го достаточного условия экстремума",
    bad: "В цепочке нулевых производных написано <i>f</i>′(<i>x</i><sub>0</sub>) = <i>f</i>″(<i>x</i><sub>0</sub>) = <b><i>f</i>(<i>x</i><sub>0</sub>)</b> = 0",
    good: "<b><i>f</i>′(<i>x</i><sub>0</sub>) = <i>f</i>″(<i>x</i><sub>0</sub>) = … = <i>f</i><sup>(<i>m</i>−1)</sup>(<i>x</i><sub>0</sub>) = 0</b>, а <i>f</i><sup>(<i>m</i>)</sup>(<i>x</i><sub>0</sub>) ≠ 0 (само значение <i>f</i>(<i>x</i><sub>0</sub>) может быть любым)"
  }
];

const raw = fs.readFileSync(src, "utf8").replace(/\r\n/g, "\n");
const sections = raw.split(/\n(?=## Билет \d+\.)/g).filter(s => /^## Билет \d+\./.test(s.trim()));

const items = sections.map(sec => {
  const lines = sec.trim().split("\n");
  const m = lines[0].replace(/^##\s+/, "").match(/^Билет\s+(\d+)\.\s*(.+)$/);
  const num = Number(m[1]);
  const title = m[2].trim();
  const body = lines.slice(1).join("\n").trim().replace(/\n---+\s*$/, "").trim();

  const h3s = [...body.matchAll(/^###\s+(.+)$/gm)].map(x => stripInlineMarkup(x[1].replace(/^\d+\.\s*/, "")));
  const proofHeads = [...body.matchAll(/^#{3,4}\s+((?:Доказательство|Вывод)[^\n]*)$/gmi)].map(x => stripInlineMarkup(x[1]));
  const criteria = h3s.map(h => `Раскрыт пункт: ${h}`);
  if (proofHeads.length) criteria.push(`Понимаю и могу воспроизвести по шагам доказательства / выводы (${proofHeads.length} шт.)`);
  if (!criteria.length) criteria.push("Сформулированы определения и теоремы билета", "Приведены доказательства и примеры");

  return {
    id: `matan_b${num}`,
    module: moduleOf(num),
    type: "ticket",
    badge: `Билет ${num}`,
    title: `Билет ${num}. ${title}`,
    prompt: `Билет ${num}: ${title}`,
    hints: h3s.length ? "План билета: " + h3s.join(" • ") : "",
    answerFormat: "markdown",
    answerMd: body,
    hasProofs: proofHeads.length > 0,
    hasCode: false,
    criteria
  };
}).sort((a, b) => Number(a.id.slice(7)) - Number(b.id.slice(7)));

const out = { id: "matan", mode: "tickets", modules, items, fixes };
fs.writeFileSync(path.join(HUB_DIR, "data", "matan.json"), JSON.stringify(out, null, 2), "utf8");
console.log(`Built data/matan.json: ${items.length} tickets, ${fixes.length} notebook fixes`);
