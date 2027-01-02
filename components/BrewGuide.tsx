"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import BrewLog from "./BrewLog";
import BrewTimer, { unlockTimerAudio } from "./BrewTimer";
import LangToggle from "./LangToggle";
import PeakStatus from "./PeakStatus";
import { useBackTarget } from "./BackToHome";
import { lastMethod, rememberMethod } from "@/lib/lastMethod";
import StickerScaler from "./StickerScaler";
import SaveImageSheet, { noCallout, useLongPress } from "./SaveImageSheet";
import StickerViewer from "./StickerViewer";
import { makeT, useLang } from "@/lib/i18n";
import * as store from "@/lib/store";
import { exactFor } from "@/lib/saveImage";
import { useOrigin } from "@/lib/useOrigin";
import {
  type BrewMethod,
  type CoffeeLabel,
  type Palette,
  paletteFor,
  dialLabel,
  grinderOf,
  formatDoseYield,
  formatTime,
  pourLabel,
  labelSize,
  labelTitle,
  ratioOf,
  scaleBrew,
  stepTimeLabel,
} from "@/lib/types";

export default function BrewGuide({
  id,
  initialBrew,
  from,
  startTimer,
}: {
  id: string;
  initialBrew: string | null;
  from: string | null;
  startTimer: boolean;
}) {
  // Opened from the library, the label is already in hand: draw it now.
  const [label, setLabel] = useState<CoffeeLabel | null>(() => store.cachedLabel(id));
  const [state, setState] = useState<"ready" | "loading" | "missing">(() =>
    store.cachedLabel(id) ? "ready" : "loading",
  );
  /**
   * The method on screen, by id, so it survives a round trip to the editor.
   * Without one in the URL it is whichever was picked here last, because a bag
   * is usually brewed the same way twice.
   */
  const [activeId, setActiveId] = useState<string | null>(
    () => initialBrew ?? lastMethod(id),
  );
  const [picked, setPicked] = useState<BrewMethod | null>(null);
  /** The library can ask for the timer up front; closing it has to stick. */
  const [autoClosed, setAutoClosed] = useState(false);
  const [factor, setFactor] = useState(1);
  const lang = useLang();
  const tr = makeT(lang);
  const origin = useOrigin();

  /** the sticker being saved as a picture, while its sheet is open */
  const stickerRef = useRef<HTMLDivElement>(null);
  const [saving, setSaving] = useState<HTMLElement | null>(null);
  const [zooming, setZooming] = useState(false);
  const hold = useLongPress(() => {
    const node = stickerRef.current?.querySelector<HTMLElement>(".cl-frame");
    if (node) setSaving(node);
  });

  /**
   * Opened from the editor, Back returns there rather than to the library —
   * the button used to open a new tab, which kept the editor for you.
   */
  const fromEditor = from === "editor";
  const backHref = fromEditor ? `/editor/${id}?view=brews` : "/";
  useBackTarget(fromEditor ? backHref : null);

  // Always refresh from the server: the cached copy may be minutes old.
  useEffect(() => {
    void store.getLabel(id).then((l) => {
      if (l) {
        setLabel(l);
        setState("ready");
      } else {
        // A failed refresh keeps showing what was already on screen.
        setState((s) => (s === "ready" ? s : "missing"));
      }
    });
  }, [id]);

  if (state === "loading") {
    return <p className="px-5 py-10 text-sm text-muted">{tr("loading")}</p>;
  }

  if (state === "missing" || !label) {
    return (
      <div className="mx-auto max-w-md px-5 py-24 text-center">
        <h1 className="font-serif text-2xl font-semibold">{tr("guideNotFound")}</h1>
        <p className="mt-2 text-sm text-muted">{tr("guideNotFoundBody")}</p>
        <Link href="/" className="btn btn-primary mt-5">
          {tr("goToLibrary")}
        </Link>
      </div>
    );
  }

  // Unified Espresso · Cocoa · Stone · Almond · Ivory editorial theme for the page chrome
  const uiTheme: Palette = {
    ...paletteFor(label),
    paper: "#F8F4EE",
    ink: "#2C1B0E",
    accent: "#2C1B0E",
    muted: "#685543",
    rule: "#DFD5C8",
    bean: "#4D3221",
  };
  const brews = label.brews.filter((b) => b.name || b.steps.some((s) => s.text));
  // Nothing picked yet, or the pick no longer exists: the first method.
  const active = Math.max(
    0,
    brews.findIndex((b) => b.id === activeId),
  );
  const rawBrew = brews[active];
  // Scaling is presentational — the stored recipe is never touched.
  const brew = rawBrew ? scaleBrew(rawBrew, factor) : rawBrew;
  /**
   * Started from the library, the timer is already up when the page arrives.
   * Derived rather than set from an effect, so closing it simply sticks.
   */
  const timing =
    picked ??
    (startTimer && !autoClosed && brew?.steps.some((s) => s.text.trim())
      ? brew
      : null);

  /** Write a dialled-in recipe back over the stored one, by id. */
  async function applyBrew(next: BrewMethod) {
    const updated = {
      ...label!,
      brews: label!.brews.map((b) => (b.id === next.id ? next : b)),
    };
    setLabel(updated);
    await store.saveLabel(updated);
  }

  function openTimer(next: BrewMethod) {
    unlockTimerAudio();
    setPicked(next);
  }

  return (
    <div className="flex-1 bg-paper text-ink">
      {/* Matching Espresso editorial header */}
      <header className="sticky top-0 z-20 border-b border-cocoa/60 bg-ink text-paper">
        <div className="mx-auto grid max-w-2xl grid-cols-[1fr_auto_1fr] items-center px-5 py-3.5">
          <div className="flex items-center">
            <Link
              href={backHref}
              prefetch={false}
              aria-label={fromEditor ? tr("editorWord") : tr("library")}
              className="flex h-9 w-9 items-center justify-center rounded-full text-paper transition hover:bg-cocoa"
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M15 18l-6-6 6-6" />
              </svg>
            </Link>
          </div>

          <div className="flex flex-col items-center text-center">
            <span className="font-serif text-[1.35rem] leading-none font-medium tracking-[0.22em] text-paper">
              BEAN LABEL
            </span>
            <span className="mt-1 text-[0.55rem] font-medium uppercase tracking-[0.28em] text-almond">
              {tr("brewGuide")}
            </span>
          </div>

          <div className="flex items-center justify-end">
            <LangToggle dark />
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-2xl px-5 py-6 pb-12">
        {/* Framed sticker pedestal */}
        <section className="rounded-2xl border border-almond/20 bg-surface/85 p-3.5 sm:p-4">
          {/* Press and hold to save the sticker as a picture. */}
          <div
            ref={stickerRef}
            {...hold}
            style={noCallout}
            title={tr("holdSticker")}
            className="overflow-hidden rounded-xl"
          >
            <StickerScaler
              label={label}
              variant="beans"
              maxScale={Infinity}
              qrUrl={origin ? `${origin}/b/${label.id}` : undefined}
            />
          </div>

          <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setZooming(true)}
                title={tr("viewSticker")}
                aria-label={`${tr("viewSticker")}: ${labelTitle(label)}`}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-almond/35 bg-paper text-muted transition hover:border-ink hover:text-ink"
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="10.5" cy="10.5" r="6.5" />
                  <path d="M15.5 15.5 20.5 20.5" />
                  <path d="M10.5 8v5M8 10.5h5" />
                </svg>
              </button>
              <Link
                href={`/print/${label.id}`}
                prefetch={false}
                className="inline-flex h-9 items-center rounded-full border border-almond/35 bg-paper px-4 text-xs font-semibold text-ink transition hover:border-ink"
              >
                {tr("printStickers")}
              </Link>
              <Link
                href={`/editor/${label.id}?from=guide`}
                prefetch={false}
                className="inline-flex h-9 items-center rounded-full border border-almond/35 bg-paper px-4 text-xs font-semibold text-ink transition hover:border-ink"
              >
                {tr("edit")}
              </Link>
            </div>
            <PeakStatus label={label} className="text-xs font-medium" />
          </div>
        </section>

        {brews.length === 0 && (
          <div className="mt-6 flex flex-col items-center gap-3.5 rounded-2xl border border-dashed border-almond/45 bg-surface/60 p-8 text-center">
            <p className="text-sm text-muted">{tr("noRecipesYet")}</p>
            <Link
              href={`/editor/${label.id}?view=brews&from=guide`}
              prefetch={false}
              className="inline-flex items-center rounded-full bg-ink px-5 py-2.5 text-xs font-semibold uppercase tracking-[0.12em] text-paper transition hover:bg-cocoa"
            >
              {tr("addFirstRecipe")}
            </Link>
          </div>
        )}

        {brews.length > 0 && brew && (
          <>
            <div className="mt-6 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-2">
                {brews.map((b, i) => (
                  <button
                    key={b.id}
                    onClick={() => {
                      setActiveId(b.id);
                      rememberMethod(label.id, b.id);
                    }}
                    className={`rounded-full px-4 py-1.5 text-xs font-semibold tracking-[0.06em] transition ${
                      i === active
                        ? "bg-ink text-paper"
                        : "bg-surface text-muted hover:text-ink"
                    }`}
                  >
                    {b.name || `Method ${i + 1}`}
                  </button>
                ))}
              </div>
              <Link
                href={`/editor/${label.id}?view=brews&from=guide${rawBrew ? `&brew=${rawBrew.id}` : ""}`}
                prefetch={false}
                className="text-xs font-semibold text-muted underline underline-offset-4 transition hover:text-ink"
              >
                {tr("editMethods")}
              </Link>
            </div>

            <div className="mt-3.5 rounded-2xl border border-almond/20 bg-surface/85 p-5">
              {/* Batch multiplier pills */}
              <div className="mb-4 flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-[0.62rem] font-semibold uppercase tracking-[0.16em] text-muted">
                  {tr("batch")}
                </span>
                {[0.5, 1, 1.5, 2, 3].map((f) => (
                  <button
                    key={f}
                    onClick={() => setFactor(f)}
                    aria-pressed={factor === f}
                    className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                      factor === f
                        ? "bg-ink text-paper"
                        : "bg-paper text-muted hover:text-ink"
                    }`}
                  >
                    {f}×
                  </button>
                ))}
                {factor !== 1 && (
                  <span className="ml-1 text-xs text-muted">{tr("batchNote")}</span>
                )}
              </div>

              {/* Clean 4-tile stat grid */}
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <Stat label={tr("water")} value={brew.waterTempC ? `${brew.waterTempC}°C` : "—"} />
                <Stat
                  label={tr("doseYield")}
                  value={formatDoseYield(brew.doseG, brew.yieldG) || "—"}
                />
                <Stat label={tr("ratio")} value={ratioOf(brew) || "—"} />
                <Stat label={tr("time")} value={formatTime(brew.totalTime) || "—"} />
              </div>

              {(() => {
                const g = grinderOf(brew);
                const dial = dialLabel(brew);
                if (!g.name && !dial) return null;
                return (
                  <div className="mt-3 flex items-center gap-2 rounded-xl bg-paper px-3.5 py-2.5 text-xs text-muted">
                    <span className="font-semibold uppercase tracking-[0.12em] text-almond">
                      {tr("grind")}
                    </span>
                    <span className="font-semibold text-ink">
                      {[g.name, dial].filter(Boolean).join(" · ")}
                    </span>
                  </div>
                );
              })()}

              {brew.steps.some((s) => s.text.trim()) && (
                <button
                  onClick={() => openTimer(brew)}
                  className="mt-4 w-full rounded-full bg-ink px-5 py-3 text-xs font-semibold uppercase tracking-[0.16em] text-paper transition hover:bg-cocoa"
                >
                  {tr("startTimer")}
                </button>
              )}

              {brew.steps.some((s) => s.text.trim()) && (
                <ol className="mt-5 divide-y divide-almond/20">
                  {brew.steps
                    .filter((s) => s.text.trim())
                    .map((step, i) => (
                      <li key={step.id} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-ink text-[0.68rem] font-semibold text-paper">
                          {i + 1}
                        </span>
                        <span className="min-w-0 flex-1 pt-0.5 text-sm leading-snug text-ink">
                          {step.text}
                        </span>
                        {(pourLabel(brew.steps, i) || stepTimeLabel(step)) && (
                          <div className="flex shrink-0 flex-col items-end gap-0.5 font-mono text-xs">
                            {pourLabel(brew.steps, i) && (
                              <span className="font-semibold text-ink">
                                {pourLabel(brew.steps, i)}
                              </span>
                            )}
                            {stepTimeLabel(step) && (
                              <span className="text-muted">{stepTimeLabel(step)}</span>
                            )}
                          </div>
                        )}
                      </li>
                    ))}
                </ol>
              )}
            </div>
          </>
        )}

        {rawBrew && (
          <BrewLog
            labelId={label.id}
            brew={rawBrew}
            theme={uiTheme}
            onStart={openTimer}
            onApply={applyBrew}
          />
        )}
      </div>

      {timing && (
        <BrewTimer
          brew={timing}
          theme={uiTheme}
          onClose={() => {
            setPicked(null);
            setAutoClosed(true);
          }}
        />
      )}
      {zooming && label && (
        <StickerViewer
          label={label}
          qrUrl={origin ? `${origin}/b/${label.id}` : undefined}
          brewGuideLink={false}
          onClose={() => setZooming(false)}
        />
      )}
      {saving && label && (
        <SaveImageSheet
          node={saving}
          name={labelTitle(label)}
          exact={exactFor(label, labelSize(label, "beans"))}
          onClose={() => setSaving(null)}
        />
      )}
    </div>
  );
}

function Stat({
  label,
  value,
}: {
  label: string;
  value: string;
}) {
  return (
    <div className="rounded-xl bg-paper px-3 py-2.5">
      <div className="text-[0.6rem] font-semibold uppercase tracking-[0.14em] text-muted">
        {label}
      </div>
      <div className="mt-1 font-mono text-base font-semibold text-ink sm:text-lg">
        {value}
      </div>
    </div>
  );
}
