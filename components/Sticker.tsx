"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import {
  type CoffeeLabel,
  ROAST_LEVELS,
  type Palette,
  MONO_PALETTE,
  paletteFor,
  addDays,
  bestBefore,
  brewHasDetail,
  daysSince,
  formatDateRange,
  dialLabel,
  flavorColor,
  formatDate,
  formatDoseYield,
  formatTime,
  formatWeight,
  pourLabel,
  grinderOf,
  labelSize,
  ratioOf,
  restWindow,
  processText,
  ribbonBlocks,
  stepTimeLabel,
} from "@/lib/types";

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** Cache rendered QR data URLs so library cards and re-renders don't regenerate them. */
const qrCache = new Map<string, string>();

/**
 * Bounds for the auto-fit scale. The upper bound stops a nearly-empty label
 * from blowing its few words up to fill the whole sticker.
 */
const MIN_FIT = 0.3;
const MAX_FIT = 1.9;

function Bean({ filled, color }: { filled: boolean; color: string }) {
  return (
    <svg className="cl-bean" viewBox="0 0 24 24" aria-hidden="true">
      <g transform="rotate(-32 12 12)">
        <ellipse
          cx="12"
          cy="12"
          rx="6.6"
          ry="9.8"
          fill={filled ? color : "none"}
          stroke={color}
          strokeWidth="1.6"
        />
        <path
          d="M12 3.2c-3 4.2-3 13.4 0 17.6"
          fill="none"
          stroke={filled ? "rgba(255,255,255,0.85)" : color}
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </g>
    </svg>
  );
}

/**
 * Tiny markers so the specs row reads as labelled values rather than a run of
 * numbers. Deliberately bold and simple — they have to survive printing at ~2 mm.
 */
function SpecIcon({ kind }: { kind: "temp" | "weight" | "ratio" | "time" }) {
  const common = {
    className: "cl-spec-icon",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 2.2,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  if (kind === "temp") {
    return (
      <svg {...common}>
        <path d="M13.5 13.8V5.2a1.6 1.6 0 0 0-3.2 0v8.6a3.8 3.8 0 1 0 3.2 0Z" />
        <circle cx="11.9" cy="17.4" r="1.7" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  if (kind === "weight") {
    return (
      <svg {...common}>
        <path d="M9.6 8.2a2.4 2.4 0 0 1 4.8 0" />
        <path d="M7 8.2h10l2 11.6H5L7 8.2Z" />
      </svg>
    );
  }
  if (kind === "ratio") {
    return (
      <svg {...common}>
        <rect x="3.5" y="12" width="6" height="8" rx="1.2" />
        <rect x="14.5" y="4.5" width="6" height="15.5" rx="1.2" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <circle cx="12" cy="12.5" r="8.2" />
      <path d="M12 7.6v5l3.1 2" />
    </svg>
  );
}

/**
 * Markers for the bean facts. Without them "Yellow Honey · Boquete, Panama"
 * gives no clue which part is the variety and which the process.
 */
function OriginIcon({ kind }: { kind: "variety" | "process" | "origin" | "altitude" }) {
  const common = {
    className: "cl-origin-icon",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 2.1,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  if (kind === "variety") {
    // sprout — the bean varietal
    return (
      <svg {...common}>
        <path d="M12 20.5v-7" />
        <path d="M12 13.5c0-4 2.6-6.8 7-7.4.3 4.4-2.4 7.4-7 7.4Z" />
        <path d="M12 15.5c-3.8 0-6.2-2.4-6.6-6.2 3.7.5 6 2.7 6.6 6.2Z" />
      </svg>
    );
  }
  if (kind === "process") {
    // droplet — washed / natural / honey processing
    return (
      <svg {...common}>
        <path d="M12 3.4c3.6 4.3 6 7.4 6 10.2a6 6 0 0 1-12 0c0-2.8 2.4-5.9 6-10.2Z" />
      </svg>
    );
  }
  if (kind === "origin") {
    return (
      <svg {...common}>
        <path d="M12 21.2s6.8-5.6 6.8-10.8a6.8 6.8 0 1 0-13.6 0C5.2 15.6 12 21.2 12 21.2Z" />
        <circle cx="12" cy="10.2" r="2.5" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <path d="M2.6 19h18.8L14.2 6.2l-3.9 6.1-2.4-2.9Z" />
    </svg>
  );
}

/** Burr icon marking the grinder badge. */
function BurrIcon() {
  return (
    <svg
      className="cl-grind-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="8.4" />
      <circle cx="12" cy="12" r="3" />
      <path d="M12 3.6v3M12 17.4v3M3.6 12h3M17.4 12h3" />
    </svg>
  );
}

function Spec({
  icon,
  value,
}: {
  icon: "temp" | "weight" | "ratio" | "time";
  value: string;
}) {
  if (!value) return null;
  return (
    <span className="cl-spec">
      <SpecIcon kind={icon} />
      <b>{value}</b>
    </span>
  );
}

export default function Sticker({
  label,
  preview = false,
  qrUrl,
  className = "",
  style,
  variant = "full",
  live = true,
}: {
  label: CoffeeLabel;
  /** show greyed placeholders for empty fields */
  preview?: boolean;
  /** absolute URL the QR code should point at */
  qrUrl?: string;
  className?: string;
  style?: React.CSSProperties;
  /** "brew" drops the origin/notes/roast/footer blocks and prints only the recipes */
  /** "beans" is the bag detail alone, "brew" the recipe alone. */
  variant?: "full" | "brew" | "beans";
  /**
   * On-screen the rest bar and "Nd rested" are useful. On paper they are frozen
   * the moment you print, so anything printed or exported passes live={false}
   * and keeps only the absolute peak-window dates.
   */
  live?: boolean;
}) {
  const frameRef = useRef<HTMLDivElement>(null);
  const fitRef = useRef<HTMLDivElement>(null);

  const layout = label.layout;
  /**
   * A thermal printer burns one colour at one strength — see MONO_PALETTE.
   * Only what is printed or exported is drawn that way. On screen the label
   * stays in its roast colours: the Thermal layout says how this bag is
   * printed, and the library has no reason to go grey because of it. `live`
   * already draws exactly that line everywhere else on the sticker.
   */
  const mono = layout === "thermal" && !live;
  /**
   * A thermal roll is about half the width the rest of the design is drawn
   * for. Everything still fits, but only by shrinking the type until none of
   * it can be read, so this layout gives up the altitude, which the bag
   * itself already carries, and spends the room on the name, the dates, the
   * origin and the tasting notes.
   */
  const theme: Palette = mono ? MONO_PALETTE : paletteFor(label);
  const qrKey = label.showQr && qrUrl ? `${qrUrl}|${theme.ink}` : "";
  const [qrState, setQrState] = useState<{ key: string; url: string }>({ key: "", url: "" });
  const qr = qrKey
    ? (qrCache.get(qrKey) ?? (qrState.key === qrKey ? qrState.url : ""))
    : "";
  const size = labelSize(label, variant);
  const roast = ROAST_LEVELS[label.roastLevel] ?? ROAST_LEVELS[3];
  const brewOnly = variant === "brew";
  const beansOnly = variant === "beans";

  useEffect(() => {
    if (!qrKey || !qrUrl || qrCache.has(qrKey)) return;
    let cancelled = false;
    QRCode.toDataURL(qrUrl, {
      margin: 0,
      width: 320,
      errorCorrectionLevel: "M",
      color: { dark: theme.ink, light: "#0000" },
    })
      .then((url) => {
        qrCache.set(qrKey, url);
        if (!cancelled) setQrState({ key: qrKey, url });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [qrKey, qrUrl, theme.ink]);

  /**
   * Scale the content block so it exactly fills the sticker — shrinking when
   * there is too much, and enlarging when a short label would otherwise leave
   * the bottom half blank. Runs after every render (purely imperative and
   * idempotent) plus on resize and once fonts have loaded.
   */
  useIsoLayoutEffect(() => {
    const frame = frameRef.current;
    const fit = fitRef.current;
    if (!frame || !fit) return;

    const apply = (s: number) => {
      // Width is compensated so `width * scale` always equals the frame width.
      const untouched = Math.abs(s - 1) < 0.002;
      fit.style.transform = untouched ? "none" : `scale(${s})`;
      fit.style.width = untouched ? "100%" : `${100 / s}%`;
    };

    /**
     * The thermal card is never enlarged past the sizes its stylesheet sets.
     * Every size on it is a multiple of the label's own width, so holding the
     * scale at 1 is what makes two bags of the same size print at the same
     * size — scaled up to fill, a label with little on it came out in bigger
     * type than one with a lot, and no two looked alike. It may still shrink,
     * which is the only thing standing between an overfull label and text
     * running off the edge.
     */
    const card = fit.classList.contains("cl-th");
    const maxFit = card ? 1 : MAX_FIT;
    const clamp = (s: number) => Math.max(MIN_FIT, Math.min(maxFit, s));

    /**
     * The specs row must never wrap. Rather than shrinking the whole sticker to
     * make it fit — which would leave the label half empty — only that row is
     * scaled down, and only when it is actually too wide.
     */
    const fitSpecsRows = () => {
      fit.querySelectorAll<HTMLElement>(".cl-specs").forEach((row) => {
        row.style.setProperty("--specs-fit", "1");
        const available = row.clientWidth;
        const needed = row.scrollWidth;
        if (available > 0 && needed > available + 0.5) {
          row.style.setProperty(
            "--specs-fit",
            String(Math.max(0.4, available / needed)),
          );
        }
      });
    };

    /**
     * On a thermal label the roaster's name is held to one line, so growing
     * the type can no longer push it onto a second one and shove every row
     * below it down. It gives way before the roast beans do: the beans are
     * already the smallest thing in the row.
     */
    const fitRoaster = () => {
      if (!frame.classList.contains("cl-mono") || card) return;
      const head = fit.querySelector<HTMLElement>(".cl-head");
      const roaster = head?.querySelector<HTMLElement>(".cl-roaster");
      if (!head || !roaster) return;
      roaster.style.setProperty("--roaster-fit", "1");
      // Its own overflow, not the head's: the roaster clips itself rather
      // than pushing the head wide, so the head always measures as fitting.
      const available = roaster.clientWidth;
      const needed = roaster.scrollWidth;
      if (available > 0 && needed > available + 0.5) {
        roaster.style.setProperty(
          "--roaster-fit",
          // Only a size or so down. Past that the name is unreadable, and a
          // readable "ROOTS COFFEE ROASTER…" beats the whole of it at 4 pt.
          String(Math.max(0.8, available / needed)),
        );
      }
    };

    /**
     * The roast beans and their label can't wrap either. Shrink that group by
     * exactly the overflow rather than the whole sticker.
     */
    const fitRoastGroup = () => {
      // Not on a thermal label: there the beans are an icon that has to stay
      // legible on a dot grid, so the roaster beside them gives way instead
      // and this pass would only fight it.
      if (frame.classList.contains("cl-mono")) return;
      const head = fit.querySelector<HTMLElement>(".cl-head");
      const roast = head?.querySelector<HTMLElement>(".cl-roast");
      if (!head || !roast) return;
      roast.style.setProperty("--roast-fit", "1");
      const over = head.scrollWidth - head.clientWidth;
      const width = roast.getBoundingClientRect().width;
      if (over > 0.5 && width > 0) {
        roast.style.setProperty(
          "--roast-fit",
          String(Math.max(0.4, (width - over) / width)),
        );
      }
    };

    /** The coffee name keeps to one line by shrinking itself, not by wrapping. */
    const fitName = () => {
      fit.querySelectorAll<HTMLElement>(".cl-name").forEach((row) => {
        row.style.setProperty("--name-fit", "1");
        row.style.whiteSpace = "nowrap";
        const available = row.clientWidth;
        const needed = row.scrollWidth;
        if (available > 0 && needed > available + 0.5) {
          row.style.setProperty("--name-fit", String(Math.max(0.5, available / needed)));
          // Still over at the floor. A sliver of unreadable text helps nobody,
          // and silently cutting the end off a name is worse than a second
          // line, so this one wraps.
          if (row.scrollWidth > row.clientWidth + 0.5) row.style.whiteSpace = "normal";
        }
      });
    };

    /**
     * The roast date keeps to one line by shrinking itself.
     *
     * It shares its row with the roast beans and the net weight, which are
     * sized in millimetres of the label and take the width they take. How
     * much is left for the date depends on the scale the whole block settled
     * at — a label with less on it fits at a larger scale, which leaves this
     * row proportionally less room — so the date cannot be given a size that
     * is safe for every label. It gets what is left.
     */
    const fitRoastedDate = () => {
      const cell = fit.querySelector<HTMLElement>(".cl-th-roasted");
      if (!cell) return;
      cell.style.setProperty("--roasted-fit", "1");
      const available = cell.clientWidth;
      const needed = cell.scrollWidth;
      if (available > 0 && needed > available + 0.5) {
        cell.style.setProperty(
          "--roasted-fit",
          // A pixel in hand: scaled text does not come out at exactly the
          // ratio it was scaled by, and the shortfall was landing two pixels
          // over and still clipping the year.
          String(Math.max(0.6, (available - 1) / needed)),
        );
      }
    };

    /**
     * The roaster's name holds the size the card gives it and only gives way
     * when it would otherwise be cut off — in small steps, so a name that
     * barely overruns comes back barely smaller rather than a size down.
     * Height is what runs out: it wraps, so a brand block squeezed by a busy
     * label clips the last line rather than overflowing sideways.
     */
    const fitBrand = () => {
      if (!card) return;
      const cell = fit.querySelector<HTMLElement>(".cl-th-brand");
      const roaster = cell?.querySelector<HTMLElement>(".cl-roaster");
      if (!cell || !roaster) return;
      let k = 1;
      roaster.style.setProperty("--roaster-fit", "1");
      const cut = () =>
        roaster.scrollHeight > cell.clientHeight + 0.5 ||
        roaster.scrollWidth > roaster.clientWidth + 0.5;
      while (k > 0.6 && cut()) {
        k -= 0.04;
        roaster.style.setProperty("--roaster-fit", String(k));
      }
    };

    /**
     * On the thermal card the coffee's name is the only thing that changes
     * size. Every other row is set in millimetres of the label and keeps its
     * size whatever is on the bag, so the name takes the slack: its block is
     * what is left of the label once the rest have had theirs, and the name
     * shrinks until it fits that, one line or three.
     */
    const fitNameBox = () => {
      if (!card) return;
      const box = fit.querySelector<HTMLElement>(".cl-th-name-box");
      const name = box?.querySelector<HTMLElement>(".cl-name");
      if (!box || !name) return;
      let k = 1;
      name.style.setProperty("--name-fit", "1");
      // Stepped rather than solved: the name rewraps at every size, so how
      // tall it comes out is not a straight line through the sizes tried.
      // Not below three fifths, where the name is still half again the size
      // of the words under it. A label whose name will not fit even there is
      // better served by the fallback below than by a name nobody can read.
      while (k > 0.6 && name.scrollHeight > box.clientHeight + 0.5) {
        k -= 0.05;
        name.style.setProperty("--name-fit", String(k));
      }
    };

    const fitRows = () => {
      fitSpecsRows();
      fitRoaster();
      fitRoastGroup();
      fitRoastedDate();
      fitName();
    };

    const measure = () => {
      // Always measure the block at its natural height and spacing.
      fit.style.height = "";
      fit.style.justifyContent = "";
      const cs = getComputedStyle(frame);
      const avail =
        frame.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
      if (avail <= 0) return;

      /*
       * The thermal card is never scaled. It is a label format: two bags of
       * the same size print the same size, so every row keeps the size its
       * stylesheet gives it and the block is simply the height of the label.
       * The coffee's name is what gives — see fitNameBox, which is why the
       * card wants a definite height here rather than one it grew to.
       */
      if (card) {
        apply(1);
        fit.style.height = `${avail}px`;
        // Twice: the first pass settles how the facts and the notes wrap,
        // the second fits the name to what that left it.
        fitRows();
        fitBrand();
        fitNameBox();
        fitRows();
        fitBrand();
        fitNameBox();
        // Unless even the smallest the name goes does not fit what is left —
        // a long name over a bag with a lot written about it. Rather than let
        // the name band be cut off, that one falls through to scaling the
        // whole block, as the colour stickers do. Its own overflow is what
        // has to be asked about: the band is clipped by its block, so the
        // block itself reports no overflow at all.
        const box = fit.querySelector<HTMLElement>(".cl-th-name-box");
        const name = box?.querySelector<HTMLElement>(".cl-name");
        const nameFits =
          !box || !name || name.scrollHeight <= box.clientHeight + 0.5;
        if (nameFits && fit.scrollHeight <= fit.clientHeight + 0.5) return;
        fit.style.height = "";
        name?.style.setProperty("--name-fit", "1");
      }

      // Changing the scale also changes how the text wraps, so a single pass
      // always overshoots. Iterate to a fixed point for a tight fit. Later
      // passes are damped, otherwise a big swing can settle into a 2-cycle
      // and never converge (most visible on tall formats like A6).
      // The global scale is driven purely by height, so the content always
      // fills the label however many brew methods it has.
      let s = 1;
      for (let i = 0; i < 8; i++) {
        apply(s);
        fitRows();
        const natural = fit.scrollHeight;
        if (natural <= 0) break;
        const target = clamp(avail / natural);
        if (Math.abs(target - s) < 0.004) {
          s = target;
          break;
        }
        s = i < 2 ? target : clamp((s + target) / 2);
      }

      // Guarantee the final state fits, whatever the iteration converged on.
      apply(s);
      fitRows();
      const finalNatural = fit.scrollHeight;
      if (finalNatural * s > avail) {
        s = clamp(avail / finalNatural);
        apply(s);
        fitRows();
      }

      // Backstop: if some row still can't be squeezed, shrink the whole block
      // rather than let anything be clipped at the edge.
      if (fit.scrollWidth > fit.clientWidth + 0.5) {
        s = clamp(s * (fit.clientWidth / fit.scrollWidth));
        apply(s);
        fitRows();
      }

      /**
       * A bag sticker has no brew guide to fill the lower half, and on a tall
       * label like 100x150 the type cannot grow enough to cover it — past a
       * point the narrower lines just wrap and it gains height it did not want.
       * So the rows spread into the space instead of the text swelling into it.
       * This has to come last: it is written in the final scale's units.
       */
      if (beansOnly && fit.scrollHeight * s < avail - 1) {
        fit.style.height = `${avail / s}px`;
        // The thermal card is a ruled grid: spacing its blocks apart would
        // break every rule into a floating piece with a gap under it. Its
        // rows grow into the spare height instead, which keeps the rules
        // joined and centres each row's content inside its own band.
        fit.style.justifyContent = fit.classList.contains("cl-th")
          ? ""
          : "space-between";
      }
    };

    measure();

    const ro = new ResizeObserver(measure);
    ro.observe(frame);
    if (typeof document !== "undefined" && document.fonts) {
      document.fonts.ready.then(measure).catch(() => {});
    }
    return () => ro.disconnect();
  });

  const ph = (value: string, placeholder: string) =>
    value ? (
      <>{value}</>
    ) : preview ? (
      <span className="cl-placeholder">{placeholder}</span>
    ) : null;

  // Altitude is kept out of the joined line — it gets a line of its own.
  const originBits = [label.variety, processText(label), label.origin].filter(Boolean);
  const altitude = (label.altitude ?? "").trim();
  const altitudeShown = mono ? "" : altitude;
  const brews = label.brews.filter((b) => b.name.trim() || brewHasDetail(b));
  /** Names with no recipe behind them are a suggestion, not a guide. */
  const anyDetail = brews.some(brewHasDetail);
  const bb = bestBefore(label.roastDate, label.bestBeforeDays);
  const rest = restWindow(label);
  const age = daysSince(label.roastDate);
  // Printed as real dates: once the label is on a bag, counting days from the
  // roast date defeats the point.
  const restDates = formatDateRange(
    addDays(label.roastDate, rest.from),
    addDays(label.roastDate, rest.to),
  );

  // The rest track spans 0 → (window end + 50%), so the peak block sits in the
  // middle third and there is visible room after it.
  const restSpan = Math.max(rest.to * 1.5, rest.to + 7);
  /**
   * The thermal bag label is its own card rather than the colour sticker in
   * black and white — a ruled grid, in the arrangement asked for. The recipe
   * sticker is not a bag label, so it keeps the ordinary layout.
   */
  const thermalCard = mono && !brewOnly;

  const roastBeans = (
    <div className="cl-beans" aria-label={`Roast level ${label.roastLevel} of 5`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <Bean key={n} filled={n <= label.roastLevel} color={theme.bean} />
      ))}
    </div>
  );

  const restBar = {
    startPct: (rest.from / restSpan) * 100,
    widthPct: ((rest.to - rest.from) / restSpan) * 100,
    markerPct:
      age !== null && age >= 0 ? Math.min(100, (age / restSpan) * 100) : null,
  };

  return (
    <div
      ref={frameRef}
      className={`cl-frame ${mono ? "cl-mono " : ""}${className}`}
      style={
        {
          "--lw": `${size.w}mm`,
          "--lh": `${size.h}mm`,
          "--cl-ink": theme.ink,
          "--cl-accent": theme.accent,
          "--cl-paper": theme.paper,
          "--cl-muted": theme.muted,
          "--cl-rule": theme.rule,
          ...style,
        } as React.CSSProperties
      }
    >
      <div ref={fitRef} className={`cl-fit${thermalCard ? " cl-th" : ""}`}>
        {thermalCard ? (
          <>
            <div className="cl-th-top">
              <div className="cl-th-brand">
                <span className="cl-roaster">{ph(label.roaster, "Roaster name")}</span>
              </div>
              <div className="cl-th-id">
                <div className="cl-th-name-box">
                  <h1 className="cl-name">{ph(label.coffeeName, "Coffee name")}</h1>
                </div>
                {/* Variety, process and origin on one line — three lines is a
                    third of a 30 mm label — each behind the icon that says
                    which of the three it is. */}
                <div className="cl-th-facts">
                  {label.variety && (
                    <span className="cl-th-fact">
                      <OriginIcon kind="variety" />
                      {label.variety}
                    </span>
                  )}
                  {processText(label) && (
                    <span className="cl-th-fact">
                      <OriginIcon kind="process" />
                      {processText(label)}
                    </span>
                  )}
                  {label.origin && (
                    <span className="cl-th-fact">
                      <OriginIcon kind="origin" />
                      {label.origin}
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className="cl-th-row">
              <div className="cl-th-cell cl-th-roasted">
                {label.roastDate ? (
                  <>
                    Roasted <b>{formatDate(label.roastDate)}</b>
                  </>
                ) : null}
              </div>
              <div className="cl-th-cell cl-th-level">
                {roastBeans}
                {label.netWeight && <b>{formatWeight(label.netWeight)}</b>}
              </div>
            </div>

            <div className="cl-th-row">
              <div className="cl-th-tag">Notes</div>
              {/* The cup and "espresso based coffee" of the original are this
                  field's room instead: the notes run the whole width. */}
              <div className="cl-th-cell cl-th-notes">
                {label.tastingNotes.join(", ")}
              </div>
            </div>

            <div className="cl-th-foot">
              {label.showRest && label.roastDate && (
                <span>
                  Peak <b>{restDates}</b>
                </span>
              )}
              {bb && (
                <span>
                  Best before <b>{formatDate(bb)}</b>
                </span>
              )}
            </div>
          </>
        ) : (
        <>
        {!brewOnly && (
          <div className="cl-head">
            <div className="cl-roaster">{ph(label.roaster, "Roaster name")}</div>
            <div className="cl-roast">
              {mono ? (
                roastBeans
              ) : (
                <div className="cl-beans" aria-label={`Roast level ${label.roastLevel} of 5`}>
                  {[1, 2, 3, 4, 5].map((n) => (
                    <Bean key={n} filled={n <= label.roastLevel} color="#F8F4EE" />
                  ))}
                </div>
              )}
              <span className="cl-roast-name">{roast.name}</span>
            </div>
          </div>
        )}

        <h1 className="cl-name">{ph(label.coffeeName, "Coffee name")}</h1>

        {!brewOnly && (originBits.length > 0 || altitudeShown || preview) && (
          mono ? (
            <div className="cl-origin">
              {originBits.length === 0 && !altitudeShown && preview && (
                <span className="cl-placeholder">Variety · Process · Origin</span>
              )}
              {label.variety && (
                <span className="cl-origin-item">
                  <OriginIcon kind="variety" />
                  <b>{label.variety}</b>
                </span>
              )}
              {processText(label) && (
                <span className="cl-origin-item">
                  <OriginIcon kind="process" />
                  <b>{processText(label)}</b>
                </span>
              )}
              {label.origin && (
                <span className="cl-origin-item">
                  <OriginIcon kind="origin" />
                  <b>{label.origin}</b>
                </span>
              )}
              {altitudeShown && (
                <span className="cl-origin-item cl-altitude">
                  <OriginIcon kind="altitude" />
                  <b>{altitudeShown}</b>
                </span>
              )}
            </div>
          ) : (
            <div className="cl-spec-grid">
              {originBits.length === 0 && !altitudeShown && preview && (
                <span className="cl-placeholder">Origin · Process · Variety · Altitude</span>
              )}
              {label.origin && (
                <div className="cl-spec-cell">
                  <span className="cl-spec-k">Origin</span>
                  <span className="cl-spec-v">{label.origin}</span>
                </div>
              )}
              {processText(label) && (
                <div className="cl-spec-cell">
                  <span className="cl-spec-k">Process</span>
                  <span className="cl-spec-v">{processText(label)}</span>
                </div>
              )}
              {label.variety && (
                <div className="cl-spec-cell">
                  <span className="cl-spec-k">Variety</span>
                  <span className="cl-spec-v">{label.variety}</span>
                </div>
              )}
              {altitudeShown && (
                <div className="cl-spec-cell">
                  <span className="cl-spec-k">Altitude</span>
                  <span className="cl-spec-v">{altitudeShown}</span>
                </div>
              )}
            </div>
          )
        )}

        {!brewOnly && label.tastingNotes.length > 0 && (
          mono ? (
            <div className="cl-notes cl-notes-plain">
              {label.tastingNotes.join(" · ")}
            </div>
          ) : (
            <div className="cl-notes-box">
              <span className="cl-notes-k">Tasting Notes</span>
              <div className="cl-notes">
                {label.tastingNotes.map((note) => (
                  <span key={note} className="cl-note">
                    <span
                      className="cl-note-dot"
                      style={{ background: flavorColor(note) }}
                    />
                    {note}
                  </span>
                ))}
              </div>
            </div>
          )
        )}

        {!beansOnly && brews.length > 0 && <div className="cl-rule" />}

        {!beansOnly && brews.length > 0 && (
          <div className="cl-brews">
            <div className="cl-brews-label">
              {anyDetail ? "Brew Guide" : "Brewing Recommendation"}
            </div>
            {brews.map((brew) => {
              const steps = brew.steps.filter((s) => s.text.trim());
              const grinder = grinderOf(brew);
              const dial = dialLabel(brew);
              const ribbon = layout === "ribbon" ? ribbonBlocks(brew) : [];
              return (
                <div key={brew.id} className="cl-brew">
                  <div className="cl-brew-head">
                    <span className="cl-brew-name">{brew.name || "Method"}</span>
                    <span className="cl-specs">
                      <Spec
                        icon="temp"
                        value={brew.waterTempC ? `${brew.waterTempC}°C` : ""}
                      />
                      <Spec
                        icon="weight"
                        value={formatDoseYield(brew.doseG, brew.yieldG)}
                      />
                      <Spec icon="ratio" value={ratioOf(brew)} />
                      <Spec icon="time" value={formatTime(brew.totalTime)} />
                    </span>
                  </div>
                  {(grinder.name || dial) && (
                    <div className="cl-grind">
                      <span className="cl-grind-label">
                        <BurrIcon />
                        Grind
                      </span>
                      <span>
                        {grinder.name && <b>{grinder.name}</b>}
                        {grinder.name && dial && " · "}
                        {dial && <b>{dial}</b>}
                      </span>
                    </div>
                  )}

                  {ribbon.length > 0 && (
                    <div className="cl-ribbon" aria-label="Pour timeline">
                      <div className="cl-ribbon-track">
                        {ribbon.map((b, i) => (
                          <div
                            key={b.id}
                            className="cl-ribbon-block"
                            style={{
                              width: `${b.share * 100}%`,
                              background: theme.accent,
                              // each pour a shade lighter than the last
                              opacity: 0.45 + (i / Math.max(1, ribbon.length - 1)) * 0.55,
                            }}
                          >
                            <span className="cl-ribbon-total">{b.totalG}</span>
                          </div>
                        ))}
                      </div>
                      <div className="cl-ribbon-track cl-ribbon-times">
                        {ribbon.map((b) => (
                          <span key={b.id} style={{ width: `${b.share * 100}%` }}>
                            {b.at}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Ribbon mode falls back to the numbered list for any method
                      that has no water figures to plot. */}
                  {(layout === "full" || (layout === "ribbon" && ribbon.length === 0)) &&
                    steps.length > 0 && (
                    <ol className="cl-steps">
                      {steps.map((step, i) => (
                        // Every cell is always emitted, empty or not, so the
                        // grid columns stay aligned down the whole table.
                        <li key={step.id} className="cl-step">
                          <span className="cl-step-n">{i + 1}.</span>
                          <span className="cl-step-text">{step.text}</span>
                          <span className="cl-step-water">
                            {pourLabel(steps, i)}
                          </span>
                          <span className="cl-step-at">{stepTimeLabel(step)}</span>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {!brewOnly && label.showRest && label.roastDate && (
          <>
            <div className="cl-rule" />
            <div className="cl-rest">
              <div className="cl-rest-head">
                <span className="cl-rest-label">Peak window</span>
                <span className="cl-rest-value">
                  <b>{restDates}</b>
                  {live && age !== null && age >= 0 && (
                    <>
                      {" · "}
                      <b>{age}d</b> rested
                    </>
                  )}
                </span>
              </div>
              {live && (
                <div className="cl-rest-track">
                  <span
                    className="cl-rest-window"
                    style={{
                      left: `${restBar.startPct}%`,
                      width: `${restBar.widthPct}%`,
                      background: theme.accent,
                    }}
                  />
                  {restBar.markerPct !== null && (
                    <span
                      className="cl-rest-marker"
                      style={{ left: `${restBar.markerPct}%`, background: theme.ink }}
                    />
                  )}
                </div>
              )}
            </div>
          </>
        )}

        {!brewOnly && label.showDoseBoxes && label.doseBoxes > 0 && (
          <div className="cl-doses">
            <span className="cl-doses-label">Doses</span>
            <span className="cl-doses-row">
              {Array.from({ length: Math.min(12, label.doseBoxes) }, (_, i) => (
                <span key={i} className="cl-dose-box" style={{ borderColor: theme.muted }} />
              ))}
            </span>
          </div>
        )}

        {!brewOnly && (
          <>
            <div className="cl-rule" />

            <div className="cl-foot">
              <div className="cl-foot-meta">
                {label.roastDate && (
                  <span className="cl-foot-cell">
                    <span className="cl-foot-k">Roasted</span>
                    <b>{formatDate(label.roastDate)}</b>
                  </span>
                )}
                {bb && !mono && (
                  <span className="cl-foot-cell">
                    <span className="cl-foot-k">Best before</span>
                    <b>{formatDate(bb)}</b>
                  </span>
                )}
                {label.netWeight && (
                  <span className="cl-foot-cell">
                    <span className="cl-foot-k">Net Wt</span>
                    <b>{formatWeight(label.netWeight)}</b>
                  </span>
                )}
              </div>
              {label.showQr && qr && (
                // A locally-generated data URL — next/image would only add overhead.
                // eslint-disable-next-line @next/next/no-img-element
                <img className="cl-qr" src={qr} alt="Brew guide QR code" />
              )}
            </div>
          </>
        )}
        </>
        )}
      </div>
    </div>
  );
}
