/**
 * Builds structured JSON datasets for Session Hub:
 *  - data/linal.json  (from Тренажер_Линал.html)
 *  - data/matan.json  (from Obsidian .md tickets in Билеты_матанализ/)
 *  - data/asd.json    (from Аисд/bilety_asd.md + diagrams in assets/img/asd/)
 *  - data/subject4.json (ready placeholder)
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
  const candidates = [
    path.join(ROOT_DIR, "Линал", "Тренажер_Линал.html"),
    path.join(ROOT_DIR, "Тренажер_Линал.html")
  ];
  const htmlPath = candidates.find(p => fs.existsSync(p));
  if (!htmlPath) {
    console.log("Skipping linal rebuild (source HTML moved, keeping existing data/linal.json)");
    return;
  }
  const html = fs.readFileSync(htmlPath, "utf8");
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

  const MODULES = eval(script.match(/const MODULES = (\[[\s\S]*?\n\]);/)[1]);
  const ITEMS = eval(script.match(/const ITEMS = (\[[\s\S]*?\n\]);/)[1]);
  const FIXES = eval(script.match(/const FIXES = (\[[\s\S]*?\n\]);/)[1]);

  const linalOutPath = path.join(DATA_DIR, "linal.json");
  if (fs.existsSync(linalOutPath)) {
    const existing = JSON.parse(fs.readFileSync(linalOutPath, "utf8"));
    if (existing.items && existing.items.length > ITEMS.length) {
      console.log(`Skipping linal rebuild (data/linal.json has ${existing.items.length} items > ${ITEMS.length} in legacy HTML)`);
      return;
    }
  }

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

    const m = file.match(/Билет\s+(\d+)\.\s*(.*)\.md$/i);
    const num = m ? Number(m[1]) : idx + 1;
    let cleanTitle = m ? m[2].trim() : file.replace(/\.md$/i, "");
    cleanTitle = cleanTitle.replace(/^(?:\d+\s*из\s*\d+|\d+)\s+/i, "").trim();

    const h2s = [...md.matchAll(/^##\s+(.+)$/gm)].map(x => x[1].trim());
    const proofHeads = [...md.matchAll(/^###\s+((?:Доказательство|Вывод)[^\n]*)$/gmi)].map(x => x[1].trim());
    const codeBlocks = (md.match(/```[a-zA-Z0-9_-]*\n[\s\S]*?```/g) || []).length;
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
      hasCode: codeBlocks > 0,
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
  if (fs.existsSync(path.join(ROOT_DIR, "Матанализ", "bilety_matan.md"))) {
    console.log("Matan: use `node scripts/build-matan32.js` (32 compact tickets); skipping legacy build");
    return;
  }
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

function getAsdModule(num) {
  if (num <= 4) return 1;
  if (num <= 9) return 2;
  if (num <= 15) return 3;
  return 4;
}

function stripInlineMarkup(str) {
  return String(str || "")
    .replace(/\\le\b/g, "≤")
    .replace(/\\ge\b/g, "≥")
    .replace(/\\cdot\b/g, "·")
    .replace(/\\log_2\b/g, "log2")
    .replace(/\\log\b/g, "log")
    .replace(/\\Theta\b/g, "Θ")
    .replace(/\\Omega\b/g, "Ω")
    .replace(/\$([^$]+)\$/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function buildAsd() {
  const asdPath = path.join(ROOT_DIR, "Аисд", "bilety_asd.md");
  if (!fs.existsSync(asdPath)) {
    console.warn("bilety_asd.md not found, skipping");
    return;
  }
  let raw = fs.readFileSync(asdPath, "utf8").replace(/\r\n/g, "\n");

  // Normalize any image paths (.../XX_name.png) -> web path assets/img/asd/XX_name.png
  raw = raw.replace(/!\[([^\]]*)\]\([^)]*?([0-9]{2}_[a-zA-Z0-9_]+\.png)\)/g, "![$1](assets/img/asd/$2)");

  // Split by "## Билет N." (1 block = 1 exam ticket)
  const sections = raw.split(/\n(?=## Билет \d+\.)/g)
    .filter(s => /^## Билет \d+\./.test(s.trim()));

  const items = sections.map((sec, idx) => {
    const lines = sec.trim().split("\n");
    const headerLine = lines[0].replace(/^##\s+/, "").trim();
    const body = lines.slice(1).join("\n").trim().replace(/\n---+\s*$/, "").trim();

    const bm = headerLine.match(/^Билет\s+(\d+)\.\s*(.+)$/i);
    const num = bm ? Number(bm[1]) : idx + 1;
    const cleanTitle = bm ? bm[2].trim() : headerLine;

    const h3s = [...body.matchAll(/^###\s+(.+)$/gm)]
      .map(x => stripInlineMarkup(x[1].replace(/^\d+\.\d+\.?\s*/, "")));
    const proofHeads = [...body.matchAll(/^#{3,4}\s+((?:Доказательство|Вывод формул|Вывод\b|Проверка\b|Обоснование)[^\n]*)$/gmi)]
      .map(x => stripInlineMarkup(x[1]));
    const codeBlocks = (body.match(/```[a-zA-Z0-9_-]*\n[\s\S]*?```/g) || []).length;
    const hasProofs = proofHeads.length > 0;

    const criteria = [];
    if (h3s.length) {
      h3s.forEach(h => criteria.push(`Раскрыт пункт: ${h}`));
    } else {
      criteria.push(`Объяснена идея и устройство (${cleanTitle})`);
    }
    criteria.push("Названа точная асимптотика по времени и по памяти (лучший / средний / худший случаи)");
    criteria.push("Разобран свой конкретный пример (на числах, строках или дереве)");
    if (hasProofs) {
      criteria.push(`Обоснованы доказательства / оценки сложности (${proofHeads.length} шт.)`);
    }
    if ((num >= 10 && num <= 15) || num === 20) {
      criteria.push("Умею выполнить все операции, повороты, split/merge руками на числах");
    } else if (codeBlocks > 0) {
      criteria.push("Написан рабочий код без граничных ошибок");
    }

    const hintParts = [];
    if (h3s.length) hintParts.push("План ответа: " + h3s.join(" • "));
    else hintParts.push("Идея, асимптотика по времени и памяти, крайние случаи" + (codeBlocks ? ", реализация в коде" : ""));

    return {
      id: `asd_b${num}`,
      module: getAsdModule(num),
      type: "ticket",
      badge: `Билет ${num}`,
      title: `Билет ${num}. ${cleanTitle}`,
      prompt: `Билет ${num}: ${cleanTitle}`,
      hints: hintParts.join(" | "),
      answerFormat: "markdown",
      answerMd: body,
      hasProofs,
      hasCode: codeBlocks > 0,
      criteria
    };
  });

  const modules = [
    { id: 1, name: "1. Стеки, очереди и персистентность (Б. 1–4)", short: "Стеки и очереди" },
    { id: 2, name: "2. Сортировки и кучи (Б. 5–9)", short: "Сортировки и кучи" },
    { id: 3, name: "3. Деревья поиска: АВЛ, КЧ, Декартово (Б. 10–15)", short: "Деревья поиска" },
    { id: 4, name: "4. Запросы на отрезках, техники и ДП (Б. 16–20)", short: "Отрезки и ДП" }
  ];

  // Parse exam problems from Аисд/zadachi_asd.md if present
  const problemsPath = path.join(ROOT_DIR, "Аисд", "zadachi_asd.md");
  let problems = [];
  if (fs.existsSync(problemsPath)) {
    const pRaw = fs.readFileSync(problemsPath, "utf8").replace(/\r\n/g, "\n");
    const pSecs = pRaw.split(/\n(?=## Задача \d+\.)/g)
      .filter(s => /^## Задача \d+\./.test(s.trim()));

    problems = pSecs.map((sec, idx) => {
      const lines = sec.trim().split("\n");
      const header = lines[0].replace(/^##\s+/, "").trim();
      const body = lines.slice(1).join("\n").trim().replace(/\n---+\s*$/, "").trim();

      const pm = header.match(/^Задача\s+(\d+)\.\s*(.+)$/i);
      const num = pm ? Number(pm[1]) : idx + 1;
      const cleanTitle = pm ? pm[2].trim() : header;

      const firstH3Idx = body.search(/^###\s+/m);
      const metaPart = firstH3Idx >= 0 ? body.slice(0, firstH3Idx).trim() : body;
      const solutionMd = firstH3Idx >= 0 ? body.slice(firstH3Idx).trim() : "";

      const extractField = (re) => {
        const m = metaPart.match(re);
        return m ? m[1].trim() : "";
      };

      const topic = stripInlineMarkup(extractField(/^-\s*\*\*Тема:\*\*\s*(.+)$/mi));
      const timeMd = extractField(/^-\s*\*\*Время:\*\*\s*(.+)$/mi);
      const spaceMd = extractField(/^-\s*\*\*(?:Доп\.\s*)?память:\*\*\s*(.+)$/mi);
      const statementMd = extractField(/^-\s*\*\*Условие:\*\*\s*(.+)$/mi);

      return {
        id: `asd_p${num}`,
        num,
        badge: `Задача ${num}`,
        title: `Задача ${num}. ${cleanTitle}`,
        topic,
        timeMd,
        spaceMd,
        statementMd,
        solutionMd,
        hasCode: /```[a-zA-Z0-9_-]*\n[\s\S]*?```/.test(solutionMd)
      };
    });
  }

  // Parse concise talking-point summary from Аисд/summary_asd.md if present
  const summaryPath = path.join(ROOT_DIR, "Аисд", "summary_asd.md");
  let summary = [];
  if (fs.existsSync(summaryPath)) {
    const sRaw = fs.readFileSync(summaryPath, "utf8").replace(/\r\n/g, "\n");
    const sSecs = sRaw.split(/\n(?=## Билет \d+\.)/g)
      .filter(s => /^## Билет \d+\./.test(s.trim()));

    summary = sSecs.map((sec, idx) => {
      const lines = sec.trim().split("\n");
      const header = lines[0].replace(/^##\s+/, "").trim();
      const bodyMd = lines.slice(1).join("\n").trim().replace(/\n---+\s*$/, "").trim();
      const bm = header.match(/^Билет\s+(\d+)\.\s*(.+)$/i);
      const num = bm ? Number(bm[1]) : idx + 1;
      const cleanTitle = bm ? bm[2].trim() : header;
      return {
        id: `asd_b${num}`,
        num,
        module: getAsdModule(num),
        badge: `Билет ${num}`,
        title: `Билет ${num}. ${cleanTitle}`,
        bodyMd
      };
    });
  }

  // Parse self-check Q&A questions from Аисд/questions_asd.md if present
  const questionsPath = path.join(ROOT_DIR, "Аисд", "questions_asd.md");
  let questions = [];
  if (fs.existsSync(questionsPath)) {
    const qRaw = fs.readFileSync(questionsPath, "utf8").replace(/\r\n/g, "\n");
    const qSecs = qRaw.split(/\n(?=## Билет \d+\.)/g)
      .filter(s => /^## Билет \d+\./.test(s.trim()));

    questions = qSecs.map((sec, idx) => {
      const lines = sec.trim().split("\n");
      const header = lines[0].replace(/^##\s+/, "").trim();
      const bm = header.match(/^Билет\s+(\d+)\.\s*(.+)$/i);
      const num = bm ? Number(bm[1]) : idx + 1;
      const cleanTitle = bm ? bm[2].trim() : header;

      const qa = [];
      let curQ = null;
      for (const rawLine of lines.slice(1)) {
        const line = rawLine.trim();
        const mq = line.match(/^-\s*\*\*Q:\*\*\s*(.+)$/);
        const ma = line.match(/^-\s*\*\*A:\*\*\s*(.+)$/);
        if (mq) {
          curQ = { q: mq[1].trim(), a: "" };
          qa.push(curQ);
        } else if (ma && curQ) {
          curQ.a = ma[1].trim();
        }
      }
      return {
        id: `asd_b${num}`,
        num,
        module: getAsdModule(num),
        badge: `Билет ${num}`,
        title: `Билет ${num}. ${cleanTitle}`,
        qa
      };
    });
  }

  const out = {
    id: "asd",
    mode: "tickets",
    modules,
    items,
    summary,
    questions,
    problems,
    fixes: []
  };

  fs.writeFileSync(path.join(DATA_DIR, "asd.json"), JSON.stringify(out, null, 2), "utf8");
  const totalQa = questions.reduce((acc, g) => acc + g.qa.length, 0);
  console.log(`Built data/asd.json: ${out.items.length} tickets, ${summary.length} summaries, ${totalQa} check Q&As, ${problems.length} problems`);
}

function buildPlaceholders() {
  ["subject4"].forEach(id => {
    const p = path.join(DATA_DIR, `${id}.json`);
    if (!fs.existsSync(p)) {
      fs.writeFileSync(p, JSON.stringify({ id, mode: "tickets", modules: [], items: [], fixes: [] }, null, 2), "utf8");
      console.log(`Created placeholder data/${id}.json`);
    }
  });
}

const args = process.argv.slice(2);
if (args[0] === "--import" && args[1] && args[2]) {
  const folder = path.resolve(args[1]);
  const outFile = path.resolve(args[2]);
  const subjId = path.basename(outFile, ".json");
  const out = parseMdFolderToJson(folder, subjId, [{ id: 1, name: "Все билеты", short: "Билеты" }], () => 1);
  fs.writeFileSync(outFile, JSON.stringify(out, null, 2), "utf8");
  console.log(`Imported ${out.items.length} tickets into ${outFile}`);
} else if (args[0] === "--only" && args[1]) {
  const target = args[1].toLowerCase();
  if (target === "linal") buildLinal();
  else if (target === "matan") buildMatan();
  else if (target === "asd") buildAsd();
  else console.error(`Unknown subject: ${target}`);
} else {
  buildLinal();
  buildMatan();
  buildAsd();
  buildPlaceholders();
}
