/**
 * Builds data/matan.json (32 compact tickets) from ../Матанализ/bilety_matan.md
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
  { id: 6, name: "6. Теоремы о среднем, Тейлор, исследование функции (Б. 24–32)", short: "Дифф. исчисление" }
];

function moduleOf(n) {
  if (n <= 2) return 1;
  if (n <= 9) return 2;
  if (n <= 14) return 3;
  if (n <= 18) return 4;
  if (n <= 23) return 5;
  return 6;
}

const raw = fs.readFileSync(src, "utf8").replace(/\r\n/g, "\n");
const sections = raw.split(/\n(?=## Билет \d+\.)/g).filter(s => /^## Билет \d+\./.test(s.trim()));

const items = sections.map(sec => {
  const lines = sec.trim().split("\n");
  const m = lines[0].replace(/^##\s+/, "").match(/^Билет\s+(\d+)\.\s*(.+)$/);
  const num = Number(m[1]);
  const title = m[2].trim();
  const body = lines.slice(1).join("\n").trim().replace(/\n---+\s*$/, "").trim();

  const h3s = [...body.matchAll(/^###\s+(.+)$/gm)].map(x => x[1].replace(/^\d+\.\s*/, "").trim());
  const proofHeads = [...body.matchAll(/^#{3,4}\s+((?:Доказательство|Вывод)[^\n]*)$/gmi)].map(x => x[1].trim());
  const criteria = h3s.map(h => `Раскрыт пункт: ${h}`);
  if (proofHeads.length) criteria.push(`Воспроизведены доказательства / выводы (${proofHeads.length} шт.)`);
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

const out = { id: "matan", mode: "tickets", modules, items, fixes: [] };
fs.writeFileSync(path.join(HUB_DIR, "data", "matan.json"), JSON.stringify(out, null, 2), "utf8");
console.log(`Built data/matan.json: ${items.length} tickets`);
