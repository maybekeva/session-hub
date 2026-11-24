/**
 * Builds structured JSON datasets for Session Hub:
 *  - data/linal.json  (from existing verified Тренажер_Линал.html)
 *  - data/matan.json  (from Obsidian .md tickets in Билеты_матанализ/)
 *  - data/subject3.json, data/subject4.json (ready placeholders)
 *
 * Also supports importing any new folder of .md tickets:
 *   node scripts/build-data.js --import <folder> <output.json>
 */
const fs = require("fs");
const path = require("path");

const HUB_DIR = path.resolve(__dirname, "..");
const ROOT_DIR = path.resolve(HUB_DIR, "..");
const DATA_DIR = path.join(HUB_DIR, "data");

function buildLinal() {
  const htmlPath = path.join(ROOT_DIR, "Тренажер_Линал.html");
  const html = fs.readFileSync(htmlPath, "utf8");
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

  const MODULES = eval(script.match(/const MODULES = (\[[\s\S]*?\n\]);/)[1]);
  const ITEMS = eval(script.match(/const ITEMS = (\[[\s\S]*?\n\]);/)[1]);
  const FIXES = eval(script.match(/const FIXES = (\[[\s\S]*?\n\]);/)[1]);

  const out = {
    id: "linal",
    mode: "quiz",
    modules: MODULES.map(m => ({
      id: m.id,
      name: m.name,
      short: m.name.split(" (")[0]
    })),
    items: ITEMS.map(it => ({
      id: it.id,
      module: it.module,
      type: it.type,
      badge: it.pages,
      title: it.title,
      prompt: it.prompt,
      hints: it.hints,
      answerFormat: "html",
      answerHtml: it.answer.trim(),
      criteria: it.criteria,
      examNote: it.examNote || ""
    })),
    fixes: FIXES
  };

  fs.writeFileSync(path.join(DATA_DIR, "linal.json"), JSON.stringify(out, null, 2), "utf8");
  console.log(`Built data/linal.json: ${out.items.length} items, ${out.fixes.length} fixes`);
}

function cleanMarkdown(raw) {
  let s = raw.replace(/\r\n/g, "\n").trim();
  // Remove stray leading "+" or leading "---" separators from Obsidian notes
  s = s.replace(/^\+\s*\n+/, "");
  s = s.replace(/^---+\s*\n+/, "");
  return s.trim();
}

function getMatanModule(num) {
  if (num <= 2) return 1;
  if (num <= 9) return 2;
  if (num <= 14) return 3;
  if (num <= 18) return 4;
  return 5;
}

function parseMdFolderToJson(folderPath, subjectId, modulesList, moduleMapper) {
  const files = fs.readdirSync(folderPath).filter(f => f.endsWith(".md"));
  const items = files.map((file, idx) => {
    const raw = fs.readFileSync(path.join(folderPath, file), "utf8");
    const md = cleanMarkdown(raw);

    // Parse ticket number & clean title (strip personal score prefixes like "8из10 " or "7 ")
    const m = file.match(/Билет\s+(\d+)\.\s*(.*)\.md$/i);
    const num = m ? Number(m[1]) : idx + 1;
    let cleanTitle = m ? m[2].trim() : file.replace(/\.md$/i, "");
    cleanTitle = cleanTitle.replace(/^(?:\d+\s*из\s*\d+|\d+)\s+/i, "").trim();

    // Extract H2 sections for hints & self-check criteria
    const h2s = [...md.matchAll(/^##\s+(.+)$/gm)].map(x => x[1].trim());
    const proofHeads = [...md.matchAll(/^###\s+((?:Доказательство|Вывод)[^\n]*)$/gmi)].map(x => x[1].trim());
    const theoremCalls = [...md.matchAll(/^>\s*\[!(?:theorem|important)\]\s*(.*)$/gmi)]
      .map(x => x[1].trim())
      .filter(Boolean);

    const criteria = [];
    h2s.forEach(h => criteria.push(`Раскрыт пункт: ${h.replace(/^\d+\.\s*/, "")}`));
    if (proofHeads.length) {
      criteria.push(`Воспроизведены доказательства / выводы (${proofHeads.length} шт.) без пропусков логики`);
    }
    if (!criteria.length) {
      criteria.push("Сформулированы все определения и теоремы билета", "Приведены необходимые доказательства и примеры");
    }

    const hintParts = [];
    if (h2s.length) hintParts.push("План билета: " + h2s.join(" • "));
    if (theoremCalls.length) hintParts.push("Ключевые блоки: " + theoremCalls.slice(0, 4).join(", "));

    return {
      _sort: num,
      id: `${subjectId}_b${num}`,
      module: moduleMapper ? moduleMapper(num) : 1,
      type: "ticket",
      badge: `Билет ${num}`,
      title: `Билет ${num}. ${cleanTitle}`,
      prompt: `Билет ${num}: ${cleanTitle}`,
      hints: hintParts.join(" | "),
      answerFormat: "markdown",
      answerMd: md,
      hasProofs: proofHeads.length > 0,
      criteria
    };
  }).sort((a, b) => a._sort - b._sort).map(({ _sort, ...rest }) => rest);

  return {
    id: subjectId,
    mode: "tickets",
    modules: modulesList,
    items,
    fixes: []
  };
}

function buildMatan() {
  const matanDir = path.join(ROOT_DIR, "Билеты_матанализ");
  const modules = [
    { id: 1, name: "1. Действительные числа, множества и функции (Б. 1–2)", short: "Числа и функции" },
    { id: 2, name: "2. Предел числовой последовательности (Б. 3–9)", short: "Последовательности" },
    { id: 3, name: "3. Предел функции и сравнение б.м. (Б. 10–14)", short: "Предел функции" },
    { id: 4, name: "4. Непрерывность и асимптоты (Б. 15–18)", short: "Непрерывность" },
    { id: 5, name: "5. Производная и дифференцирование (Б. 19–20)", short: "Производная" }
  ];
  const out = parseMdFolderToJson(matanDir, "matan", modules, getMatanModule);
  fs.writeFileSync(path.join(DATA_DIR, "matan.json"), JSON.stringify(out, null, 2), "utf8");
  console.log(`Built data/matan.json: ${out.items.length} tickets`);
}

function buildPlaceholders() {
  ["subject3", "subject4"].forEach(id => {
    const p = path.join(DATA_DIR, `${id}.json`);
    if (!fs.existsSync(p)) {
      fs.writeFileSync(p, JSON.stringify({ id, mode: "tickets", modules: [], items: [], fixes: [] }, null, 2), "utf8");
      console.log(`Created placeholder data/${id}.json`);
    }
  });
}

// CLI entry
const args = process.argv.slice(2);
if (args[0] === "--import" && args[1] && args[2]) {
  const folder = path.resolve(args[1]);
  const outFile = path.resolve(args[2]);
  const subjId = path.basename(outFile, ".json");
  const out = parseMdFolderToJson(folder, subjId, [{ id: 1, name: "Все билеты", short: "Билеты" }], () => 1);
  fs.writeFileSync(outFile, JSON.stringify(out, null, 2), "utf8");
  console.log(`Imported ${out.items.length} tickets into ${outFile}`);
} else {
  buildLinal();
  buildMatan();
  buildPlaceholders();
}
