"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import BrewEditor from "./BrewEditor";
import { forgetMethod, recallBrew, useRememberedNames } from "@/lib/methodMemory";
import { useBackTarget } from "./BackToHome";
import { learnFromSave } from "@/lib/scanMemory";
import MethodPicker from "./MethodPicker";
import LangToggle from "./LangToggle";
import { type MsgKey, makeT, useLang } from "@/lib/i18n";
import * as store from "@/lib/store";
import {
  type BrewMethod,
  type CoffeeLabel,
  type LabelGroup,
  type RoastLevel,
  FLAVOR_FAMILIES,
  MAX_BREWS,
  MAX_PROCESSES,
  METHOD_PRESETS,
  PROCESS_GROUPS,
  ROAST_LEVELS,
  ROAST_PALETTES,
  emptyBrew,
  flavorColor,
  isInStockGroup,
  labelTitle,
  pourLabel,
  restWindow,
  stepTimeLabel,
} from "@/lib/types";
import { brewFromTemplate } from "@/lib/brewTemplates";
import { type ParsedRecipe, parseRecipe } from "@/lib/recipeParse";
import { makeBagPhoto } from "@/lib/scan";

type SaveState = "idle" | "saving" | "saved" | "error";

export default function LabelEditor({ id }: { id: string }) {
  // Opened from the library, the label is already in hand: draw it now.
  const [label, setLabel] = useState<CoffeeLabel | null>(() => store.cachedLabel(id));
  const [missing, setMissing] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [noteDraft, setNoteDraft] = useState("");
  const [groups, setGroups] = useState<LabelGroup[]>([]);
  const [customProcess, setCustomProcess] = useState(false);
  const [processDraft, setProcessDraft] = useState("");
  const photoInputRef = useRef<HTMLInputElement>(null);
  /** Paste recipe panel, anchored next to Add method. */
  const [paste, setPaste] = useState<string | null>(null);
  const [parsed, setParsed] = useState<ParsedRecipe | null>(null);
  /**
   * The brew methods are long enough to deserve their own screen. `?view=brews`
   * opens straight on them, which is what the brew guide links to, and
   * `&brew=<id>` opens the method that was on screen there.
   */
  const params = useSearchParams();
  /** The one brew method open for editing, by id; the rest sit as tabs. */
  const [pickedBrew, setPickedBrew] = useState<string | null>(params.get("brew"));
  const remembered = useRememberedNames();
  /**
   * The methods you have saved yourself. One that shares a built-in name is
   * already reached through the starter, which recalls your version first.
   */
  const savedMethods = useMemo(() => {
    const builtIn = new Set(METHOD_PRESETS.map((n) => n.toLowerCase()));
    return remembered.filter((n) => !builtIn.has(n.toLowerCase()));
  }, [remembered]);

  const [view, setView] = useState<"details" | "brews">(
    params.get("view") === "brews" ? "brews" : "details",
  );

  /**
   * Opened from a brew guide, "back" returns to it rather than the library,
   * showing whichever method is open here now.
   */
  const fromGuide = params.get("from") === "guide";
  const backHref = fromGuide
    ? `/b/${id}${pickedBrew ? `?brew=${pickedBrew}` : ""}`
    : "/";
  useBackTarget(fromGuide ? backHref : null);
  const tr = makeT(useLang());

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirty = useRef(false);

  useEffect(() => {
    void store.getLabel(id).then((l) => {
      if (!l) setMissing(true);
      // The server's copy replaces the cached one only while nothing has been
      // typed over it, or a quick first edit would be thrown away.
      else if (!dirty.current) setLabel(l);
    });
    void store.listGroups().then(setGroups);
  }, [id]);

  const persist = useCallback(async (next: CoffeeLabel) => {
    setSaveState("saving");
    try {
      await store.saveLabel(next);
      // Scanned labels learn from what you fixed afterwards.
      learnFromSave(next);
      dirty.current = false;
      setSaveState("saved");
    } catch {
      setSaveState("error");
    }
  }, []);

  /** Debounced autosave on every edit. */
  const update = useCallback(
    (patch: Partial<CoffeeLabel>) => {
      setLabel((prev) => {
        if (!prev) return prev;
        const next = { ...prev, ...patch };
        dirty.current = true;
        setSaveState("saving");
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => void persist(next), 700);
        return next;
      });
    },
    [persist],
  );

  // Flush pending edits when leaving the page.
  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty.current) e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  if (missing) {
    return (
      <div className="mx-auto max-w-md px-5 py-24 text-center">
        <h1 className="font-serif text-2xl font-semibold">{tr("labelNotFound")}</h1>
        <p className="mt-2 text-sm text-muted">
          {tr("labelNotFoundBody")}
        </p>
        <Link href="/" className="btn btn-primary mt-5">
          {tr("backToLibrary")}
        </Link>
      </div>
    );
  }

  if (!label) return <p className="px-5 py-10 text-sm text-muted">{tr("loading")}</p>;

  const setBrew = (i: number, next: BrewMethod) =>
    update({ brews: label.brews.map((b, j) => (j === i ? next : b)) });

  const addBrew = () => {
    if (label.brews.length >= MAX_BREWS) return;
    const next = emptyBrew();
    update({ brews: [...label.brews, next] });
    setPickedBrew(next.id);
  };

  const addTemplatedBrew = (name: string) => {
    if (label.brews.length >= MAX_BREWS) return;
    const next = recallBrew(name) ?? brewFromTemplate(name);
    update({ brews: [...label.brews, next] });
    setPickedBrew(next.id);
  };

  const removeBrew = (i: number) => {
    const rest = label.brews.filter((_, j) => j !== i);
    update({ brews: rest });
    // Whatever slides into its place is what stays open.
    setPickedBrew((rest[i] ?? rest[i - 1])?.id ?? null);
  };

  const moveBrew = (i: number, dir: -1 | 1) => {
    const next = [...label.brews];
    const j = i + dir;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j], next[i]];
    update({ brews: next });
  };

  // Nothing picked yet, or the pick was removed: open the first method.
  const activeIndex = Math.max(
    0,
    label.brews.findIndex((b) => b.id === pickedBrew),
  );
  const activeBrew = label.brews[activeIndex];

  const rest = restWindow(label);
  /** A stage is added once; the picker hides what is already on the label. */
  const addProcess = (name: string) => {
    const value = name.trim();
    if (!value || label.processes.length >= MAX_PROCESSES) return;
    if (label.processes.some((p) => p.toLowerCase() === value.toLowerCase())) return;
    update({ processes: [...label.processes, value] });
  };

  /**
   * Takes one note or a whole list at once — "jasmine, peach, black tea" is how
   * roasters write them on the bag, so pasting that in should just work.
   */
  const addNote = () => {
    const added = noteDraft
      .split(/[,;\n]+/)
      .map((n) => n.trim())
      .filter(Boolean);
    if (added.length === 0) return;
    const next = [...label.tastingNotes];
    for (const note of added) {
      // case-insensitive, so "Peach" typed twice does not become two chips
      if (!next.some((n) => n.toLowerCase() === note.toLowerCase())) next.push(note);
    }
    if (next.length > label.tastingNotes.length) update({ tastingNotes: next });
    setNoteDraft("");
  };


  return (
    <div className="flex-1">
      <header className="sticky top-0 z-20 border-b border-line bg-card/95 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-2 px-5 py-3">
          <Link href={backHref} prefetch className="btn btn-ghost">
            ← {fromGuide ? tr("brewGuide") : tr("library")}
          </Link>
          <h1 className="mr-auto truncate font-serif text-lg font-semibold">
            {labelTitle(label)}
          </h1>
          <LangToggle />
          <SaveIndicator state={saveState} tr={tr} />
          {/* Same tab, not a new one. `from=editor` sends Back here rather
              than to the library, which a new tab used to take care of. */}
          <Link href={`/b/${label.id}?from=editor`} prefetch className="btn">
            {tr("brewGuide")}
          </Link>
          <select
            className="select w-auto"
            value={label.groupId || groups.find(isInStockGroup)?.id || ""}
            onChange={(e) => update({ groupId: e.target.value })}
            aria-label={tr("fGroup")}
            title={groups.length ? tr("filterByThis") : tr("createGroupsHint")}
          >
            {!groups.some(isInStockGroup) && <option value="">{tr("noGroup")}</option>}
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
          <button
            className={view === "brews" ? "btn btn-primary" : "btn"}
            aria-pressed={view === "brews"}
            onClick={() => setView(view === "brews" ? "details" : "brews")}
          >
            {tr("secBrews")} ({label.brews.length}/{MAX_BREWS})
          </button>
          <Link href={`/print/${label.id}`} prefetch className="btn btn-primary">
            {tr("printStickers")}
          </Link>
        </div>
      </header>

      <div className="mx-auto max-w-4xl px-5 py-6">
        {/* Sticker appearance and preview live on the print page. */}
        <div className="flex flex-col gap-5">
          {view === "details" && (
            <>
          <section className="panel p-4">
            <h2 className="section-title mb-3">{tr("secCoffee")}</h2>

            {/* Optional coffee bag photo shown on the library list card */}
            <div className="mb-4 flex items-center gap-4 rounded-xl bg-surface/70 p-3">
              <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-line bg-paper">
                {label.photo ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={label.photo}
                    alt={labelTitle(label)}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <svg width="28" height="28" viewBox="0 0 24 24" aria-hidden="true">
                    <g transform="rotate(-32 12 12)">
                      <ellipse cx="12" cy="12" rx="6.6" ry="9.8" fill="none" stroke="#9E8975" strokeWidth="1.5" />
                      <path d="M12 3.2c-3 4.2-3 13.4 0 17.6" fill="none" stroke="#9E8975" strokeWidth="1.4" strokeLinecap="round" />
                    </g>
                  </svg>
                )}
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold uppercase tracking-[0.1em] text-muted">
                  {tr("fBagPhoto")}
                </p>
                <p className="mt-0.5 text-xs text-muted/85">{tr("bagPhotoHint")}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <input
                    ref={photoInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      e.target.value = "";
                      if (!f) return;
                      try {
                        const dataUrl = await makeBagPhoto(f);
                        update({ photo: dataUrl });
                      } catch {
                        // ignore unreadable image
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn text-xs"
                    onClick={() => photoInputRef.current?.click()}
                  >
                    {label.photo ? tr("changePhoto") : tr("uploadPhoto")}
                  </button>
                  {label.photo && (
                    <button
                      type="button"
                      className="btn btn-ghost text-xs"
                      onClick={() => update({ photo: "" })}
                    >
                      {tr("removePhoto")}
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Restocking checkbox (shows moving delivery truck badge on library card) */}
            <label className="mb-4 flex cursor-pointer items-center gap-3 rounded-xl border border-line bg-paper/70 px-3.5 py-2.5 transition hover:border-almond">
              <input
                type="checkbox"
                checked={label.restocking}
                onChange={(e) => update({ restocking: e.target.checked })}
                className="h-4 w-4 accent-ink"
              />
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="shrink-0 text-cocoa"
                aria-hidden="true"
              >
                <path d="M1 7h3M2 11h2" />
                <path d="M5 6h10v9H5z" />
                <path d="M15 9h3.5l2.5 3v3h-6V9z" />
                <circle cx="8.5" cy="17" r="1.8" />
                <circle cx="17.5" cy="17" r="1.8" />
              </svg>
              <span className="min-w-0 flex-1">
                <span className="block text-xs font-semibold text-ink">
                  {tr("restocking")}
                </span>
                <span className="block text-[0.7rem] text-muted">
                  {tr("restockingHint")}
                </span>
              </span>
            </label>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="field">
                <span>{tr("fRoaster")}</span>
                <input
                  className="input"
                  placeholder="Roots Coffee Roasters"
                  value={label.roaster}
                  onChange={(e) => update({ roaster: e.target.value })}
                />
              </label>
              <label className="field">
                <span>{tr("fCoffeeName")}</span>
                <input
                  className="input"
                  placeholder="Ethiopia Guji Uraga"
                  value={label.coffeeName}
                  onChange={(e) => update({ coffeeName: e.target.value })}
                />
              </label>
              <label className="field">
                <span>{tr("fVariety")}</span>
                <input
                  className="input"
                  placeholder="Heirloom, Geisha, SL28…"
                  value={label.variety}
                  onChange={(e) => update({ variety: e.target.value })}
                />
              </label>
              <div className="field">
                <span>
                  {tr("fProcess")} ({label.processes.length}/{MAX_PROCESSES})
                </span>
                {label.processes.length > 0 && (
                  <div className="mb-2 flex flex-wrap gap-1.5">
                    {label.processes.map((name) => (
                      <span
                        key={name}
                        className="inline-flex items-center gap-1.5 rounded-full border border-line bg-brand-soft px-2.5 py-1 text-xs font-normal normal-case tracking-normal"
                      >
                        {name}
                        <button
                          className="text-muted hover:text-ink"
                          aria-label={`Remove ${name}`}
                          onClick={() =>
                            update({
                              processes: label.processes.filter((p) => p !== name),
                            })
                          }
                        >
                          ✕
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                {label.processes.length < MAX_PROCESSES && (
                  <select
                    className="select"
                    value=""
                    onChange={(e) => {
                      const v = e.target.value;
                      if (v === "__custom") {
                        setCustomProcess(true);
                      } else if (v) {
                        addProcess(v);
                        setCustomProcess(false);
                      }
                    }}
                  >
                    <option value="">{tr("addProcess")}</option>
                    {PROCESS_GROUPS.map((g) => (
                      <optgroup key={g.group} label={g.group}>
                        {g.items
                          .filter(
                            (p) =>
                              !label.processes.some(
                                (has) => has.toLowerCase() === p.name.toLowerCase(),
                              ),
                          )
                          .map((p) => (
                            <option key={p.name} value={p.name}>
                              {p.name}
                              {p.restBias !== 0
                                ? ` (${p.restBias > 0 ? "+" : ""}${p.restBias}${tr("dRest")})`
                                : ""}
                            </option>
                          ))}
                      </optgroup>
                    ))}
                    <option value="__custom">{tr("otherDots")}</option>
                  </select>
                )}
                {customProcess && label.processes.length < MAX_PROCESSES && (
                  <input
                    className="input mt-2"
                    placeholder={tr("typeProcess")}
                    value={processDraft}
                    onChange={(e) => setProcessDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key !== "Enter") return;
                      e.preventDefault();
                      addProcess(processDraft);
                      setProcessDraft("");
                      setCustomProcess(false);
                    }}
                  />
                )}
              </div>
              <label className="field">
                <span>{tr("fOrigin")}</span>
                <input
                  className="input"
                  placeholder="Guji, Ethiopia"
                  value={label.origin}
                  onChange={(e) => update({ origin: e.target.value })}
                />
              </label>
              <label className="field">
                <span>{tr("fAltitude")}</span>
                <input
                  className="input"
                  placeholder="2,050 masl"
                  value={label.altitude}
                  onChange={(e) => update({ altitude: e.target.value })}
                />
              </label>
            </div>
          </section>

          <section className="panel p-4">
            <h2 className="section-title mb-3">{tr("secRoast")}</h2>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <span className="mb-2 block text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-muted">
                  {tr("fRoastLevel")}
                </span>
                <div className="flex items-center gap-1">
                  {([1, 2, 3, 4, 5] as RoastLevel[]).map((n) => (
                    <button
                      key={n}
                      type="button"
                      title={ROAST_LEVELS[n].name}
                      aria-label={`${ROAST_LEVELS[n].name} roast`}
                      aria-pressed={label.roastLevel === n}
                      onClick={() => update({ roastLevel: n })}
                      className="rounded-md p-1 transition hover:bg-brand-soft"
                    >
                      <svg width="26" height="26" viewBox="0 0 24 24">
                        <g transform="rotate(-32 12 12)">
                          <ellipse
                            cx="12"
                            cy="12"
                            rx="6.6"
                            ry="9.8"
                            fill={
                              n <= label.roastLevel ? ROAST_PALETTES[n].bean : "none"
                            }
                            stroke={ROAST_PALETTES[n].bean}
                            strokeWidth="1.6"
                          />
                          <path
                            d="M12 3.2c-3 4.2-3 13.4 0 17.6"
                            fill="none"
                            stroke={
                              n <= label.roastLevel
                                ? ROAST_PALETTES[n].paper
                                : ROAST_PALETTES[n].bean
                            }
                            strokeWidth="1.5"
                            strokeLinecap="round"
                          />
                        </g>
                      </svg>
                    </button>
                  ))}
                </div>
                <p className="mt-1.5 text-xs text-muted">
                  <b className="text-ink">{ROAST_LEVELS[label.roastLevel].name}</b> —{" "}
                  {ROAST_LEVELS[label.roastLevel].blurb}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <label className="field">
                  <span>{tr("fRoastDate")}</span>
                  <input
                    type="date"
                    className="input"
                    value={label.roastDate}
                    onChange={(e) => update({ roastDate: e.target.value })}
                  />
                </label>
                <label className="field">
                  <span>{tr("fBestBeforeDays")}</span>
                  <input
                    type="number"
                    min={0}
                    className="input"
                    value={label.bestBeforeDays}
                    onChange={(e) =>
                      update({ bestBeforeDays: Number(e.target.value) || 0 })
                    }
                  />
                </label>
                <label className="field col-span-2">
                  <span>{tr("fNetWeight")}</span>
                  <input
                    className="input"
                    placeholder="250"
                    value={label.netWeight}
                    onChange={(e) => update({ netWeight: e.target.value })}
                  />
                  <span className="mt-1 block text-xs font-normal normal-case tracking-normal text-muted">
                    <b className="text-ink">g.</b> {tr("gAuto")}
                  </span>
                </label>
              </div>
            </div>

            <details className="mt-4 border-t border-line pt-3">
              <summary className="cursor-pointer select-none text-xs font-semibold text-muted hover:text-ink">
                {tr("moreOptions")}
              </summary>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <div className="field">
                  <span>{tr("fRestWindow")}</span>
                  <label className="flex h-[38px] items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={label.showRest}
                      onChange={(e) => update({ showRest: e.target.checked })}
                    />
                    <span className="font-normal normal-case tracking-normal text-ink">
                      {tr("showPeakBar")}
                    </span>
                  </label>
                </div>

                {label.showRest && (
                  <div className="sm:col-span-2 rounded-lg border border-line bg-paper/60 p-3">
                    <p className="text-xs text-muted">
                      <b className="text-ink">{rest.basis}</b> →{" "}
                      <b className="text-ink">
                        {tr("dayWord")} {rest.from}–{rest.to}
                      </b>{" "}
                      {tr("afterRoasting")}
                    </p>
                    <div className="mt-2 grid grid-cols-2 gap-3">
                      <label className="field">
                        <span>{tr("fRestFrom")}</span>
                        <input
                          type="number"
                          min={0}
                          className="input"
                          placeholder={tr("autoWord")}
                          value={label.restFrom || ""}
                          onChange={(e) => update({ restFrom: Number(e.target.value) || 0 })}
                        />
                      </label>
                      <label className="field">
                        <span>{tr("fRestTo")}</span>
                        <input
                          type="number"
                          min={0}
                          className="input"
                          placeholder={tr("autoWord")}
                          value={label.restTo || ""}
                          onChange={(e) => update({ restTo: Number(e.target.value) || 0 })}
                        />
                      </label>
                    </div>
                    <p className="mt-1 text-xs text-muted">
                      {tr("restHelp")}
                    </p>
                  </div>
                )}

                <div className="field sm:col-span-2">
                  <span>{tr("fDoseTracker")}</span>
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={label.showDoseBoxes}
                        onChange={(e) => update({ showDoseBoxes: e.target.checked })}
                      />
                      <span className="font-normal normal-case tracking-normal text-ink">
                        {tr("printTickBoxes")}
                      </span>
                    </label>
                    {label.showDoseBoxes && (
                      <label className="flex items-center gap-2 text-sm">
                        <span className="font-normal normal-case tracking-normal text-muted">
                          {tr("howMany")}
                        </span>
                        <input
                          type="number"
                          min={1}
                          max={12}
                          className="input w-20"
                          value={label.doseBoxes}
                          onChange={(e) =>
                            update({
                              doseBoxes: Math.min(12, Math.max(1, Number(e.target.value) || 1)),
                            })
                          }
                        />
                      </label>
                    )}
                  </div>
                </div>
              </div>
            </details>
          </section>

          <section className="panel p-4">
            <h2 className="section-title mb-3">
              {tr("secNotes")} ({label.tastingNotes.length})
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              {label.tastingNotes.map((note) => (
                <span
                  key={note}
                  className="inline-flex items-center gap-1.5 rounded-full border border-line bg-brand-soft px-3 py-1 text-sm"
                >
                  <span
                    className="h-2.5 w-2.5 rounded-full"
                    style={{ background: flavorColor(note) }}
                  />
                  {note}
                  <button
                    className="text-muted hover:text-ink"
                    aria-label={`Remove ${note}`}
                    onClick={() =>
                      update({
                        tastingNotes: label.tastingNotes.filter((n) => n !== note),
                      })
                    }
                  >
                    ✕
                  </button>
                </span>
              ))}
              <span className="flex items-center gap-1.5">
                  <input
                    className="input w-56"
                    placeholder="Jasmine, Peach, Black tea"
                    value={noteDraft}
                    onChange={(e) => setNoteDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        addNote();
                      }
                    }}
                  />
                  <button className="btn" onClick={addNote} disabled={!noteDraft.trim()}>
                    {tr("addWord")}
                  </button>
              </span>
            </div>

            <p className="mt-3 mb-1.5 text-xs text-muted">{tr("quickPick")}</p>
            <div className="flex flex-wrap gap-1.5">
              {FLAVOR_FAMILIES.filter(
                    (f) => !label.tastingNotes.includes(f.name),
                  ).map((f) => (
                    <button
                      key={f.id}
                      className="inline-flex items-center gap-1.5 rounded-full border border-line px-2.5 py-1 text-xs hover:border-brand"
                      onClick={() =>
                        update({ tastingNotes: [...label.tastingNotes, f.name] })
                      }
                    >
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ background: f.color }}
                      />
                      {f.name}
                    </button>
                  ))}
            </div>
          </section>
            </>
          )}

          {view === "brews" && (
          <section className="panel p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="section-title">
                {tr("secBrews")} ({label.brews.length}/{MAX_BREWS})
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="btn text-xs"
                  title={tr("pasteRecipeHint")}
                  onClick={() => {
                    setParsed(null);
                    setPaste(paste === null ? "" : null);
                  }}
                >
                  {tr("pasteRecipe")}
                </button>
                {/* Only your own methods carry a cross; a built-in one is reset
                    with Fill starter recipe instead. */}
                <MethodPicker
                  label={tr("addMethod")}
                  blankLabel={tr("blankMethod")}
                  starters={METHOD_PRESETS}
                  saved={savedMethods}
                  disabled={label.brews.length >= MAX_BREWS}
                  startersLabel={tr("startersGroup")}
                  savedLabel={tr("savedGroup")}
                  forgetLabel={tr("forgetMethod")}
                  onBlank={addBrew}
                  onPick={addTemplatedBrew}
                  onForget={(name) => {
                    if (confirm(`${tr("forgetMethodQ")} "${name}"`)) forgetMethod(name);
                  }}
                />
              </div>
            </div>
            {paste !== null && (
              <div className="mb-3 rounded-xl border border-line bg-paper/60 p-3">
                <p className="mb-2 text-xs text-muted">{tr("pasteRecipeHint")}</p>
                <textarea
                  className="input min-h-28 w-full font-mono text-xs leading-relaxed"
                  placeholder={tr("pasteRecipePlaceholder")}
                  value={paste}
                  autoFocus
                  onChange={(e) => {
                    setPaste(e.target.value);
                    setParsed(null);
                  }}
                />
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="btn text-xs"
                    disabled={!paste.trim()}
                    onClick={() => setParsed(parseRecipe(paste))}
                  >
                    {tr("readFromPaste")}
                  </button>
                  {parsed && parsed.found.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-primary text-xs"
                      onClick={() => {
                        const base = activeBrew ? { ...activeBrew } : emptyBrew();
                        if (parsed.name) base.name = parsed.name;
                        if (parsed.waterTempC) base.waterTempC = parsed.waterTempC;
                        if (parsed.doseG) base.doseG = parsed.doseG;
                        if (parsed.yieldG) base.yieldG = parsed.yieldG;
                        if (parsed.grinderBrand) base.grinderBrand = parsed.grinderBrand;
                        if (parsed.grinderModel) base.grinderModel = parsed.grinderModel;
                        if (parsed.grind) base.grind = parsed.grind;
                        if (parsed.totalTime) base.totalTime = parsed.totalTime;
                        if (parsed.steps.length) base.steps = parsed.steps;
                        if (activeBrew) {
                          setBrew(activeIndex, base);
                        } else {
                          update({ brews: [...label.brews, base] });
                          setPickedBrew(base.id);
                        }
                        setPaste(null);
                        setParsed(null);
                      }}
                    >
                      {tr("applyPaste")}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-ghost text-xs"
                    onClick={() => {
                      setPaste(null);
                      setParsed(null);
                    }}
                  >
                    {tr("cancel")}
                  </button>
                </div>

                {parsed && (
                  <div className="mt-3 border-t border-line pt-2 text-xs">
                    {parsed.found.length === 0 ? (
                      <p className="text-muted">{tr("pasteNothingFound")}</p>
                    ) : (
                      <>
                        <p className="mb-1 font-semibold uppercase tracking-[0.08em] text-muted">
                          {tr("pasteFoundLabel")}
                        </p>
                        <ul className="flex flex-wrap gap-x-4 gap-y-0.5 font-mono">
                          {parsed.name && (
                            <li>
                              {tr("method")}: {parsed.name}
                            </li>
                          )}
                          {parsed.waterTempC && <li>{tr("fWaterC")}: {parsed.waterTempC}</li>}
                          {parsed.doseG && <li>{tr("fDoseG")}: {parsed.doseG}</li>}
                          {parsed.yieldG && <li>{tr("fYieldG")}: {parsed.yieldG}</li>}
                          {(parsed.grinderBrand || parsed.grind) && (
                            <li>
                              {tr("grind")}:{" "}
                              {[parsed.grinderBrand, parsed.grinderModel, parsed.grind]
                                .filter(Boolean)
                                .join(" ")}
                            </li>
                          )}
                          {parsed.totalTime && <li>{tr("fTime")}: {parsed.totalTime}</li>}
                        </ul>
                        {parsed.steps.length > 0 && (
                          <ol className="mt-1.5 flex flex-col gap-0.5">
                            {parsed.steps.map((step, i) => (
                              <li key={step.id} className="flex gap-2">
                                <span className="font-mono text-muted">{i + 1}.</span>
                                <span className="flex-1">{step.text}</span>
                                <span className="font-mono text-muted">
                                  {[pourLabel(parsed.steps, i), stepTimeLabel(step)]
                                    .filter(Boolean)
                                    .join("  ")}
                                </span>
                              </li>
                            ))}
                          </ol>
                        )}
                        {parsed.found.includes("totalsSplit") && (
                          <p className="mt-1.5 text-muted">{tr("totalsSplitNote")}</p>
                        )}
                        {activeBrew && (
                          <p className="mt-1.5 text-muted">{tr("pasteOverwrites")}</p>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
            <p className="mb-3 text-xs text-muted">{tr("templateHint")}</p>
            {label.brews.length > 0 && (
              <div className="mb-3 flex flex-wrap gap-2" role="tablist">
                {label.brews.map((b, i) => {
                  const on = i === activeIndex;
                  return (
                    <button
                      key={b.id}
                      type="button"
                      role="tab"
                      aria-selected={on}
                      onClick={() => setPickedBrew(b.id)}
                      className={`max-w-full truncate rounded-full border px-4 py-1.5 text-sm font-semibold transition ${
                        on ? "text-white" : "border-line bg-card text-muted hover:text-ink"
                      }`}
                      style={on ? { background: "#2E6B4B", borderColor: "#2E6B4B" } : undefined}
                    >
                      {b.name.trim() || `${tr("methodWord")} ${i + 1}`}
                    </button>
                  );
                })}
              </div>
            )}
            <div className="flex flex-col gap-3">
              {activeBrew && (
                <BrewEditor
                  key={activeBrew.id}
                  brew={activeBrew}
                  index={activeIndex}
                  total={label.brews.length}
                  onChange={(next) => setBrew(activeIndex, next)}
                  onRemove={() => removeBrew(activeIndex)}
                  onMove={(dir) => moveBrew(activeIndex, dir)}
                />
              )}
              {label.brews.length === 0 && (
                <p className="text-sm text-muted">
                  {tr("noBrewsYet")} {MAX_BREWS}.
                </p>
              )}
            </div>
          </section>
          )}
        </div>

      </div>
    </div>
  );
}

function SaveIndicator({
  state,
  tr,
}: {
  state: SaveState;
  tr: (key: MsgKey) => string;
}) {
  const map: Record<SaveState, { text: string; color: string }> = {
    idle: { text: "", color: "" },
    saving: { text: tr("saving"), color: "var(--muted)" },
    saved: { text: tr("allSaved"), color: "#2E6B4B" },
    error: { text: tr("saveFailed"), color: "var(--danger)" },
  };
  const { text, color } = map[state];
  if (!text) return null;
  return (
    <span className="text-xs font-semibold" style={{ color }}>
      {text}
    </span>
  );
}
