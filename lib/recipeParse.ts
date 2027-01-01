import { GRINDER_BRANDS, METHOD_PRESETS, emptyStep, grinderModels } from "./types";
import type { BrewStep } from "./types";

/**
 * Reads a brew recipe written as prose — the shape an AI or a roaster's page
 * hands you — into the fields this app stores.
 *
 * It is deliberately a plain parser rather than a model call: it costs nothing,
 * works offline, and the text never leaves the device. It is also happy to find
 * nothing: whatever it cannot read is left blank for the person to fill in,
 * which is why the editor shows what was understood before anything is applied.
 */

export type ParsedRecipe = {
  name: string;
  waterTempC: string;
  doseG: string;
  yieldG: string;
  grinderBrand: string;
  grinderModel: string;
  grind: string;
  totalTime: string;
  steps: BrewStep[];
  /** Field keys that were actually recognised, for the preview. */
  found: string[];
};

const NUM = String.raw`\d+(?:[.,]\d+)?`;
const CLOCK = /\b(\d{1,2}:\d{2})\b/g;

function num(value: string | undefined): string {
  return (value ?? "").replace(",", ".").replace(/\.0+$/, "");
}

/** Lines that open a step: "1.", "2)", "Step 3", "ขั้นที่ 4", "-", "•". */
const STEP_LINE = /^\s*(?:(?:step|ขั้น(?:ที่)?)\s*)?(\d{1,2})\s*[.)］:]\s*|^\s*[-•*]\s*/i;

/** Top-level metadata headers that should not be absorbed into a preceding step. */
const META_HEADER =
  /^\s*(?:method|brew\s*method|dose|yield|water|temp(?:erature)?|grind(?:er|size)?|ratio|total\s*time|อุณหภูมิ|ผง|กาแฟ|น้ำรวม|เครื่องบด|เบอร์บด|เวลารวม)\s*[:：]/i;

type StepBlock = { head: string; extra: string[] };

/**
 * Split the recipe into top-level metadata lines and multi-line step blocks.
 * A step starts on `STEP_LINE` and absorbs immediately following non-blank
 * continuation lines (like `   0:40 - 1:10 | 85 g (130)`) until a blank line,
 * another step, or an explicit metadata header.
 */
function partitionLines(allLines: string[]): { metaLines: string[]; blocks: StepBlock[] } {
  const metaLines: string[] = [];
  const blocks: StepBlock[] = [];
  let current: StepBlock | null = null;

  for (const line of allLines) {
    if (!line.trim()) {
      current = null;
      continue;
    }
    if (STEP_LINE.test(line)) {
      current = { head: line, extra: [] };
      blocks.push(current);
      continue;
    }
    if (current && !META_HEADER.test(line)) {
      current.extra.push(line);
      continue;
    }
    current = null;
    metaLines.push(line);
  }
  return { metaLines, blocks };
}

export function parseRecipe(raw: string): ParsedRecipe {
  const text = raw.replace(/\r/g, "");
  const allLines = text.split("\n");
  const { metaLines, blocks } = partitionLines(allLines);
  /**
   * Every line that is not part of a step (neither the step line nor its
   * continuation lines like `0:00 - 0:40 | 45 g`). Keeps step numbers out of
   * top-level dose/yield/name detection.
   */
  const meta = metaLines.join("\n");
  const found: string[] = [];
  const mark = (key: string) => {
    if (!found.includes(key)) found.push(key);
  };

  /* ---- temperature first: it owns a number that water totals would steal ---- */
  let waterTempC = "";
  const temp =
    meta.match(new RegExp(String.raw`(${NUM})\s*(?:°\s*c\b|℃|องศา|degrees?\b|deg\b)`, "i")) ??
    meta.match(
      new RegExp(String.raw`(?:อุณหภูมิ|temp\w*|water)\D{0,10}(${NUM})\s*(?:c\b|°|องศา)?`, "i"),
    );
  if (temp) {
    const n = parseFloat(num(temp[1]));
    // Anything outside this is a weight or a time, not a brew temperature.
    if (n >= 60 && n <= 100) {
      waterTempC = num(temp[1]);
      mark("waterTempC");
    }
  }
  // Take it out of the way so weights cannot match it.
  const body = waterTempC
    ? meta.replace(
        new RegExp(String.raw`${waterTempC}\s*(?:°\s*c|℃|องศา|degrees?|deg|c\b)`, "i"),
        " ",
      )
    : meta;

  /* ---- dose and yield ---- */
  const grams = String.raw`\s*(?:g\b|gr\b|grams?\b|กรัม|ก\.)`;
  let doseG = "";
  let yieldG = "";

  const dose =
    body.match(new RegExp(String.raw`(?:dose|ผง|กาแฟ|coffee)\D{0,10}(${NUM})`, "i")) ??
    body.match(new RegExp(String.raw`(${NUM})${grams}\s*(?:of\s*)?(?:coffee|ผง|กาแฟ)`, "i")) ??
    body.match(new RegExp(String.raw`(${NUM})${grams}\s*in\b`, "i"));
  if (dose) {
    doseG = num(dose[1]);
    mark("doseG");
  }

  const yieldMatch =
    body.match(
      new RegExp(String.raw`(?:yield|น้ำรวม|total\s*water|น้ำทั้งหมด)\D{0,10}(${NUM})`, "i"),
    ) ??
    body.match(new RegExp(String.raw`(${NUM})${grams}\s*out\b`, "i")) ??
    body.match(new RegExp(String.raw`(${NUM})${grams}\s*(?:of\s*)?(?:water|น้ำ)`, "i"));
  if (yieldMatch) {
    yieldG = num(yieldMatch[1]);
    mark("yieldG");
  }

  // "1:16" fills in whichever side is missing.
  const ratio = body.match(new RegExp(String.raw`\b1\s*:\s*(${NUM})\b`));
  if (ratio) {
    const r = parseFloat(num(ratio[1]));
    if (r > 1 && r < 30) {
      if (doseG && !yieldG) {
        yieldG = String(Math.round(parseFloat(doseG) * r));
        mark("yieldG");
      } else if (yieldG && !doseG) {
        doseG = (parseFloat(yieldG) / r).toFixed(1).replace(/\.0$/, "");
        mark("doseG");
      }
    }
  }

  /* ---- grinder ---- */
  let grinderBrand = "";
  let grinderModel = "";
  for (const b of GRINDER_BRANDS) {
    if (new RegExp(String.raw`\b${b.brand.replace(/[-/\^$*+?.()|[\]{}]/g, "\$&")}\b`, "i").test(body)) {
      grinderBrand = b.brand;
      mark("grinderBrand");
      for (const m of grinderModels(b.brand)) {
        if (new RegExp(m.name.replace(/[-/\^$*+?.()|[\]{}]/g, "\$&"), "i").test(body)) {
          grinderModel = m.name;
          mark("grinderModel");
          break;
        }
      }
      break;
    }
  }

  let grind = "";
  const clicks =
    body.match(new RegExp(String.raw`(${NUM})\s*(?:clicks?|คลิก)`, "i")) ??
    // \bgrind\b so "Grinder: 1Zpresso" cannot donate its 1.
    body.match(
      new RegExp(String.raw`\b(?:setting|grind(?:\s*size)?|เบอร์(?:บด)?|ตั้ง)\b\W{0,4}(${NUM})`, "i"),
    );
  if (clicks) {
    grind = num(clicks[1]);
    mark("grind");
  }

  /* ---- steps ---- */
  const steps: BrewStep[] = [];
  const explicitAddedFlags: boolean[] = [];

  const addedWithTotalRe = new RegExp(
    String.raw`\+?\s*(${NUM})${grams}\s*[(\[（]\s*(?:total\s*|รวม\s*)?(${NUM})(?:${grams})?\s*[)\]）]`,
    "i",
  );
  const pipeWaterRe = new RegExp(String.raw`\|\s*\+?\s*(${NUM})${grams}`, "i");
  const anyWaterRe = new RegExp(String.raw`(${NUM})${grams}`, "i");

  const stripTimingAndPipeWater = (s: string) =>
    s
      .replace(new RegExp(String.raw`\|\s*\+?\s*${NUM}${grams}(?:\s*[(\[（][^)\]）]*[)\]）])?`, "gi"), " ")
      .replace(addedWithTotalRe, " ")
      .replace(/\b\d{1,2}:\d{2}\s*[–\-—~]\s*\d{1,2}:\d{2}\b/g, " ")
      .replace(/\b\d{1,2}:\d{2}\b/g, " ")
      .replace(/[(（]\s*[)）]/g, " ")
      .replace(/\s*\|\s*/g, " ")
      .replace(/\s{2,}/g, " ")
      .trim()
      // "…cap and flip at", "…จบที่" — the clock they pointed to has moved out.
      .replace(/[\s,;·|—–-]*(?:\b(?:at|by|until)\b|จบที่|ที่|เมื่อ|ตอน)\s*$/i, "")
      .replace(/^[\s,;·|—–-]+|[\s,;·|—–-]+$/g, "")
      .trim();

  for (const block of blocks) {
    const headRaw = block.head.replace(STEP_LINE, "").trim();
    const extraRaw = block.extra.map((l) => l.trim()).filter(Boolean).join(" ");
    const combined = extraRaw ? `${headRaw} ${extraRaw}` : headRaw;
    if (!combined) continue;

    // Prefer clocks on continuation lines (e.g. `0:40 - 1:10 | 85 g (130)`),
    // falling back to clocks inline on the step heading.
    const extraClocks = [...extraRaw.matchAll(CLOCK)].map((m) => m[1]);
    const clocks = extraClocks.length
      ? extraClocks
      : [...headRaw.matchAll(CLOCK)].map((m) => m[1]);
    let startAt = "";
    let endAt = "";
    if (clocks.length >= 2) {
      [startAt, endAt] = clocks;
    } else if (clocks.length === 1) {
      // One time is the end of the step, the way the app's own labels read.
      endAt = clocks[0];
    }

    // Water extraction priority:
    // 1. Explicit added + cumulative total: "85 g (130)" → added is 85, never split again.
    // 2. Pipe-separated figure on the timing line: "0:00 - 0:40 | 45 g" → 45.
    // 3. Any gram figure in continuation lines, then in the heading line.
    let waterG = "";
    let explicitAdded = false;
    const addedWithTotal = extraRaw.match(addedWithTotalRe) ?? headRaw.match(addedWithTotalRe);
    if (addedWithTotal) {
      waterG = num(addedWithTotal[1]);
      explicitAdded = true;
    } else {
      const piped = extraRaw.match(pipeWaterRe) ?? headRaw.match(pipeWaterRe);
      if (piped) {
        waterG = num(piped[1]);
      } else {
        const plain = extraRaw.match(anyWaterRe) ?? headRaw.match(anyWaterRe);
        if (plain) waterG = num(plain[1]);
      }
    }

    // Clean the step description: keep the heading prose, plus any non-metadata
    // prose from continuation lines, and tidy `(Bloom):` → `Bloom:`.
    const cleanHead = stripTimingAndPipeWater(headRaw).replace(
      /^\(([^()]{1,24})\)\s*:/,
      "$1:",
    );
    const cleanExtra = stripTimingAndPipeWater(extraRaw);
    const rest = [cleanHead, cleanExtra].filter(Boolean).join(" ").trim();
    if (!rest && !startAt && !endAt && !waterG) continue;

    steps.push({ ...emptyStep(), text: rest, startAt, endAt, waterG });
    explicitAddedFlags.push(explicitAdded);
  }
  if (steps.length) mark("steps");

  /* ---- water figures: what each step pours is what we store ---- */
  const figures = steps.map((s) => parseFloat(s.waterG)).filter((n) => Number.isFinite(n));
  const rising = figures.every((n, i) => i === 0 || n >= figures[i - 1]);
  const hasExplicitAdded = explicitAddedFlags.some(Boolean);
  /**
   * Rising figures are not proof of running totals — "add 50, add 70, add 90"
   * rises too — so the wording decides it. When any step already gave an
   * explicit pour + running total like `85 g (130)`, the figures are already
   * per-step pours and must not be split a second time.
   */
  const stepWords = steps.map((s) => s.text).join(" ");
  const saysAdd = /\b(?:add|another|more)\b|เพิ่ม|อีก/i.test(stepWords);
  const saysUpTo = /\b(?:to|until)\b|ถึง|รวม/i.test(stepWords);
  if (!hasExplicitAdded && figures.length > 1 && rising && saysUpTo && !saysAdd) {
    // Written as running totals — keep what each step actually pours.
    let prev = 0;
    for (const step of steps) {
      const n = parseFloat(step.waterG);
      if (!Number.isFinite(n)) continue;
      const added = Math.round((n - prev) * 10) / 10;
      prev = n;
      step.waterG = added > 0 ? String(added) : "";
    }
    mark("totalsSplit");
  }

  /* ---- total time ---- */
  let totalTime = "";
  const declared = meta.match(
    /(?:total|รวม|จบ(?:ที่)?|finish(?:es)?(?:\s*at)?|ends?\s*at)\D{0,10}(\d{1,2}:\d{2})/i,
  );
  if (declared) {
    totalTime = declared[1];
    mark("totalTime");
  } else {
    const lastEnd = steps.map((s) => s.endAt).filter(Boolean).pop();
    if (lastEnd) {
      totalTime = lastEnd;
      mark("totalTime");
    }
  }

  /* ---- name ---- */
  let name = "";
  const preset = METHOD_PRESETS.find((m) =>
    new RegExp(String.raw`\b${m.replace(/\s+/g, String.raw`\s*`)}\b`, "i").test(text),
  );
  if (preset) {
    name = preset;
    mark("name");
  } else {
    const first = metaLines.map((l) => l.trim()).find(Boolean) ?? "";
    if (first && first.length <= 40) {
      name = first;
      mark("name");
    }
  }

  if (!yieldG && figures.length) {
    const poured = steps
      .map((s) => parseFloat(s.waterG))
      .filter(Number.isFinite)
      .reduce((a, b) => a + b, 0);
    if (poured > 0) {
      yieldG = String(Math.round(poured * 10) / 10);
      mark("yieldG");
    }
  }

  return {
    name,
    waterTempC,
    doseG,
    yieldG,
    grinderBrand,
    grinderModel,
    grind,
    totalTime,
    steps,
    found,
  };
}
