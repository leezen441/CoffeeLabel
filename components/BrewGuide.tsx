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

  const theme = paletteFor(label);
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
    <div className="flex-1" style={{ background: theme.paper, color: theme.ink }}>
      <div className="mx-auto max-w-xl px-5 py-8">
        {/* The bag's own sticker, exactly as the library and the printer draw
            it. It already carries the roaster, name, origin, notes, the roast
            scale and the peak window, and reading the real label beats a
            second, different arrangement of the same facts. */}
        <div className="mb-5 flex items-start justify-between gap-3">
          <p
            className="text-xs font-bold uppercase tracking-[0.18em]"
            style={{ color: theme.accent }}
          >
            {tr("brewGuide")}
          </p>
          <LangToggle tone={theme} />
        </div>
        {/* Full width of the column. Held to its real size instead, a small
            label — a 50 x 30 mm thermal one, say — came out too small to read
            without opening the viewer, which is what this block is here to
            save you. */}
        <div>
          {/* Press and hold to save the sticker as a picture. */}
          <div
            ref={stickerRef}
            {...hold}
            style={noCallout}
            title={tr("holdSticker")}
          >
            <StickerScaler
              label={label}
              variant="beans"
              maxScale={Infinity}
              qrUrl={origin ? `${origin}/b/${label.id}` : undefined}
            />
          </div>
          {/* The magnifier used to live on the library card. The peak line
              keeps the right-hand end of this row to itself. */}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setZooming(true)}
                title={tr("viewSticker")}
                aria-label={`${tr("viewSticker")}: ${labelTitle(label)}`}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition"
                style={{
                  border: `1px solid ${theme.rule}`,
                  color: theme.muted,
                  background: "rgb(255 255 255 / 0.6)",
                }}
              >
                <svg
                  width="17"
                  height="17"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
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
                className="inline-flex h-9 items-center rounded-lg px-3 text-xs font-semibold transition"
                style={{
                  border: `1px solid ${theme.rule}`,
                  color: theme.ink,
                  background: "rgb(255 255 255 / 0.6)",
                }}
              >
                {tr("printStickers")}
              </Link>
              <Link
                href={`/editor/${label.id}?from=guide`}
                className="inline-flex h-9 items-center rounded-lg px-3 text-xs font-semibold transition"
                style={{
                  border: `1px solid ${theme.rule}`,
                  color: theme.ink,
                  background: "rgb(255 255 255 / 0.6)",
                }}
              >
                {tr("edit")}
              </Link>
            </div>
            <PeakStatus label={label} className="text-sm" />
          </div>
        </div>

        {brews.length === 0 && (
          <div
            className="mt-6 flex flex-col items-center gap-3 rounded-2xl p-6 text-center"
            style={{ border: `1px dashed ${theme.rule}`, background: "rgb(255 255 255 / 0.45)" }}
          >
            <p className="text-sm" style={{ color: theme.muted }}>
              {tr("noRecipesYet")}
            </p>
            <Link
              href={`/editor/${label.id}?view=brews&from=guide`}
              className="rounded-xl px-4 py-2 text-sm font-semibold transition"
              style={{ background: theme.accent, color: theme.paper }}
            >
              {tr("addFirstRecipe")}
            </Link>
          </div>
        )}

        {brews.length > 0 && brew && (
          <>
            <div className="mt-8 flex flex-wrap gap-2">
              {brews.map((b, i) => (
                <button
                  key={b.id}
                  onClick={() => {
                    setActiveId(b.id);
                    rememberMethod(label.id, b.id);
                  }}
                  className="rounded-full px-4 py-2 text-sm font-semibold transition"
                  style={{
                    background: i === active ? theme.accent : "transparent",
                    color: i === active ? theme.paper : theme.muted,
                    border: `1px solid ${i === active ? theme.accent : theme.rule}`,
                  }}
                >
                  {b.name || `Method ${i + 1}`}
                </button>
              ))}
            </div>

            <div
              className="mt-4 rounded-2xl p-5"
              style={{ border: `1px solid ${theme.rule}`, background: "rgb(255 255 255 / 0.6)" }}
            >
              <div className="mb-4 flex flex-wrap items-center gap-2">
                <span
                  className="text-[0.65rem] font-bold uppercase tracking-[0.12em]"
                  style={{ color: theme.muted }}
                >
                  {tr("batch")}
                </span>
                {[0.5, 1, 1.5, 2, 3].map((f) => (
                  <button
                    key={f}
                    onClick={() => setFactor(f)}
                    aria-pressed={factor === f}
                    className="rounded-full px-3 py-1 text-xs font-bold transition"
                    style={{
                      background: factor === f ? theme.accent : "transparent",
                      border: `1px solid ${factor === f ? theme.accent : theme.rule}`,
                      color: factor === f ? theme.paper : theme.muted,
                    }}
                  >
                    {f}×
                  </button>
                ))}
                {factor !== 1 && (
                  <span className="text-xs" style={{ color: theme.muted }}>
                    {tr("batchNote")}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <Stat theme={theme} label={tr("water")} value={brew.waterTempC ? `${brew.waterTempC}°C` : "—"} />
                <Stat
                  theme={theme}
                  label={tr("doseYield")}
                  value={formatDoseYield(brew.doseG, brew.yieldG) || "—"}
                />
                <Stat theme={theme} label={tr("ratio")} value={ratioOf(brew) || "—"} />
                <Stat theme={theme} label={tr("time")} value={formatTime(brew.totalTime) || "—"} />
              </div>
              {(() => {
                const g = grinderOf(brew);
                const dial = dialLabel(brew);
                if (!g.name && !dial) return null;
                return (
                  <p className="mt-4 text-sm" style={{ color: theme.muted }}>
                    {tr("grind")}{" "}
                    {g.name && <b style={{ color: theme.ink }}>{g.name}</b>}
                    {g.name && dial && " · "}
                    {dial && <b style={{ color: theme.ink }}>{dial}</b>}
                  </p>
                );
              })()}

              {brew.steps.some((s) => s.text.trim()) && (
                <button
                  onClick={() => openTimer(brew)}
                  className="mt-5 w-full rounded-xl px-4 py-3 text-base font-bold"
                  style={{ background: theme.accent, color: theme.paper }}
                >
                  {tr("startTimer")}
                </button>
              )}

              {brew.steps.some((s) => s.text.trim()) && (
                <ol className="mt-5 flex flex-col gap-3">
                  {brew.steps
                    .filter((s) => s.text.trim())
                    .map((step, i) => (
                      <li key={step.id} className="flex gap-3">
                        <span
                          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold"
                          style={{ background: theme.accent, color: theme.paper }}
                        >
                          {i + 1}
                        </span>
                        <span className="flex-1 pt-0.5 text-[0.95rem] leading-snug">
                          {step.text}
                        </span>
                        {pourLabel(brew.steps, i) && (
                          <span
                            className="pt-1 font-mono text-xs whitespace-nowrap"
                            style={{ color: theme.ink }}
                          >
                            {pourLabel(brew.steps, i)}
                          </span>
                        )}
                        {stepTimeLabel(step) && (
                          <span
                            className="pt-1 font-mono text-xs whitespace-nowrap"
                            style={{ color: theme.muted }}
                          >
                            {stepTimeLabel(step)}
                          </span>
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
            theme={theme}
            onStart={openTimer}
            onApply={applyBrew}
          />
        )}

        <div className="mt-10 flex gap-2 text-sm">
          <Link
            href={`/editor/${label.id}?view=brews&from=guide${rawBrew ? `&brew=${rawBrew.id}` : ""}`}
            prefetch
            className="btn"
          >
            {tr("editMethods")}
          </Link>
          <Link href={`/print/${label.id}`} prefetch className="btn">
            {tr("print")}
          </Link>
          <Link href={backHref} prefetch className="btn btn-ghost">
            {fromEditor ? tr("editorWord") : tr("library")}
          </Link>
        </div>
      </div>

      {timing && (
        <BrewTimer
          brew={timing}
          theme={theme}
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
  theme,
  label,
  value,
}: {
  theme: Palette;
  label: string;
  value: string;
}) {
  return (
    <div>
      <div
        className="text-[0.625rem] font-bold uppercase tracking-[0.1em]"
        style={{ color: theme.muted }}
      >
        {label}
      </div>
      <div className="mt-0.5 font-mono text-lg font-semibold">{value}</div>
    </div>
  );
}
