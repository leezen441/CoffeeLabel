"use client";

import { useRef, useState } from "react";
import { makeT, useLang } from "@/lib/i18n";
import {
  type ScanError,
  type ScanProvider,
  labelFromScan,
  makeBagPhoto,
  rotateImage,
  scanLabelInput,
  shrinkImage,
  thumbnail,
} from "@/lib/scan";
import { correctionHints } from "@/lib/scanMemory";
import { parsePastedLabelText, readLabelsLocally } from "@/lib/ocr";
import type { ScanResult } from "@/lib/scanRules";
import {
  type CoffeeLabel,
  type RoastLevel,
  MAX_PROCESSES,
  ROAST_LEVELS,
  clampMm,
} from "@/lib/types";

/** Which reader produced a result, so the screen can say what to expect. */
type Via = ScanProvider | "device";

type PickedPhoto = {
  file: File;
  thumb: string;
};

type Stage =
  | { at: "idle" }
  | { at: "pick"; tab: "photos" | "text"; photos: PickedPhoto[]; text: string }
  | { at: "working"; via: "ai" | "device"; progress: number }
  | { at: "failed"; error: ScanError; detail?: string }
  | {
      at: "review";
      /** what was read, kept as it was so corrections can be measured */
      scan: ScanResult;
      /** what will be saved, which is the reading plus whatever you fix here */
      draft: CoffeeLabel;
      /** small copies of the photo(s), for checking against; never stored */
      photos: string[];
      photoIndex: number;
      via: Via;
    };

const MAX_PHOTOS = 4;

/**
 * Photograph a bag (1–4 photos, e.g. front & back) or paste text from a
 * roaster's listing to get a label. Always shown for review before saving.
 */
export default function ScanLabel({
  onUse,
  busy,
  renderTrigger,
}: {
  /** The label to save, and the raw reading, for the corrections log. */
  onUse: (label: CoffeeLabel, scan: ScanResult) => void;
  busy?: boolean;
  /** Optional custom trigger button (e.g. a bottom navigation item). */
  renderTrigger?: (open: () => void, working: boolean) => React.ReactNode;
}) {
  const tr = makeT(useLang());
  const [stage, setStage] = useState<Stage>({ at: "idle" });
  const file = useRef<HTMLInputElement>(null);

  /** Change one field of the draft, leaving the reading it came from alone. */
  const edit = (patch: Partial<CoffeeLabel>) =>
    setStage((s) => (s.at === "review" ? { ...s, draft: { ...s.draft, ...patch } } : s));

  const openPicker = (tab: "photos" | "text" = "photos") =>
    setStage({ at: "pick", tab, photos: [], text: "" });

  const close = () => setStage({ at: "idle" });

  async function addFiles(chosen: FileList) {
    const incoming = Array.from(chosen).slice(0, MAX_PHOTOS);
    if (incoming.length === 0) return;
    const thumbs = await Promise.all(
      incoming.map(async (f) => {
        try {
          return { file: f, thumb: await thumbnail(f) };
        } catch {
          return null;
        }
      }),
    );
    const valid = thumbs.filter((x): x is PickedPhoto => x !== null);
    if (valid.length === 0) {
      setStage({ at: "failed", error: "bad-image" });
      return;
    }
    setStage((s) => {
      const existing = s.at === "pick" ? s.photos : [];
      const text = s.at === "pick" ? s.text : "";
      return {
        at: "pick",
        tab: "photos",
        photos: [...existing, ...valid].slice(0, MAX_PHOTOS),
        text,
      };
    });
  }

  async function readFromPhotos(picked: PickedPhoto[]) {
    if (picked.length === 0) return;
    setStage({ at: "working", via: "ai", progress: 0 });
    try {
      const [images, bagPhoto] = await Promise.all([
        Promise.all(picked.map((p) => shrinkImage(p.file))),
        makeBagPhoto(picked[0].file).catch(() => ""),
      ]);
      const res = await scanLabelInput({ images, hints: correctionHints() });
      if (res.ok) {
        setStage({
          at: "review",
          scan: res.result,
          draft: { ...labelFromScan(res.result), photo: bagPhoto, restocking: true },
          photos: picked.map((p) => p.thumb),
          photoIndex: 0,
          via: res.provider,
        });
        return;
      }
      if (res.error !== "no-key" && res.error !== "bad-key") {
        setStage({ at: "failed", error: res.error, detail: res.detail });
        return;
      }

      setStage({ at: "working", via: "device", progress: 0 });
      const local = await readLabelsLocally(
        picked.map((p) => p.file),
        (progress) => setStage({ at: "working", via: "device", progress }),
      );
      if (!local.ok) {
        setStage({ at: "failed", error: local.error });
        return;
      }
      const rotatedThumbs = await Promise.all(
        picked.map((p, i) => {
          const turn = local.turns[i] ?? 0;
          return turn === 0 ? Promise.resolve(p.thumb) : rotateImage(p.thumb, turn);
        }),
      );
      setStage({
        at: "review",
        scan: local.result,
        draft: { ...labelFromScan(local.result), photo: bagPhoto, restocking: true },
        photos: rotatedThumbs,
        photoIndex: 0,
        via: "device",
      });
    } catch {
      setStage({ at: "failed", error: "bad-image" });
    }
  }

  async function readFromText(rawText: string) {
    const trimmed = rawText.trim();
    if (!trimmed) return;
    setStage({ at: "working", via: "ai", progress: 0 });
    try {
      const res = await scanLabelInput({ text: trimmed, hints: correctionHints() });
      if (res.ok) {
        setStage({
          at: "review",
          scan: res.result,
          draft: { ...labelFromScan(res.result), restocking: true },
          photos: [],
          photoIndex: 0,
          via: res.provider,
        });
        return;
      }
      if (res.error !== "no-key" && res.error !== "bad-key" && res.error !== "offline") {
        setStage({ at: "failed", error: res.error, detail: res.detail });
        return;
      }

      const parsed = parsePastedLabelText(trimmed);
      if (!parsed) {
        setStage({ at: "failed", error: "unreadable" });
        return;
      }
      setStage({
        at: "review",
        scan: parsed,
        draft: { ...labelFromScan(parsed), restocking: true },
        photos: [],
        photoIndex: 0,
        via: "device",
      });
    } catch {
      setStage({ at: "failed", error: "failed" });
    }
  }

  return (
    <>
      <input
        ref={file}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          const chosen = e.target.files;
          if (chosen && chosen.length > 0) void addFiles(chosen);
          // Cleared so picking the same photo twice still fires a change.
          e.target.value = "";
        }}
      />
      {renderTrigger ? (
        renderTrigger(() => openPicker("photos"), stage.at === "working")
      ) : (
        <button
          className="btn"
          disabled={busy || stage.at === "working"}
          onClick={() => openPicker("photos")}
        >
          {stage.at === "working" ? tr("scanWorking") : tr("scanLabel")}
        </button>
      )}

      {stage.at !== "idle" && (
        <>
          <div className="fixed inset-0 z-40 bg-ink/40" onClick={close} aria-hidden="true" />
          <div
            role="dialog"
            aria-modal="true"
            className="panel fixed inset-x-4 top-[5vh] z-50 mx-auto max-h-[90vh] max-w-lg overflow-y-auto p-5"
          >
            {stage.at === "pick" && (
              <>
                <h2 className="font-serif text-xl font-semibold">{tr("scanPickTitle")}</h2>

                <div className="mt-3 flex gap-1.5 rounded-xl bg-paper p-1">
                  <button
                    type="button"
                    className={`flex-1 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                      stage.tab === "photos"
                        ? "bg-card text-ink shadow-sm"
                        : "text-muted hover:text-ink"
                    }`}
                    onClick={() => setStage({ ...stage, tab: "photos" })}
                  >
                    📷 {tr("scanModePhotos")}
                    {stage.photos.length > 0 ? ` (${stage.photos.length})` : ""}
                  </button>
                  <button
                    type="button"
                    className={`flex-1 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                      stage.tab === "text"
                        ? "bg-card text-ink shadow-sm"
                        : "text-muted hover:text-ink"
                    }`}
                    onClick={() => setStage({ ...stage, tab: "text" })}
                  >
                    📋 {tr("scanModeText")}
                  </button>
                </div>

                {stage.tab === "photos" ? (
                  <div className="mt-4">
                    <p className="text-xs text-muted">{tr("scanPickPhotosHint")}</p>

                    {stage.photos.length > 0 ? (
                      <div className="mt-3 grid grid-cols-2 gap-2.5">
                        {stage.photos.map((p, idx) => (
                          <div
                            key={`${p.file.name}-${idx}`}
                            className="relative overflow-hidden rounded-xl border border-line bg-paper"
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={p.thumb}
                              alt={`${tr("scanPhotoAlt")} ${idx + 1}`}
                              className="h-32 w-full object-cover"
                            />
                            <button
                              type="button"
                              aria-label={tr("scanRemovePhoto")}
                              title={tr("scanRemovePhoto")}
                              className="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-ink/75 text-xs font-bold text-white hover:bg-ink"
                              onClick={() =>
                                setStage({
                                  ...stage,
                                  photos: stage.photos.filter((_, i) => i !== idx),
                                })
                              }
                            >
                              ✕
                            </button>
                          </div>
                        ))}
                        {stage.photos.length < MAX_PHOTOS && (
                          <button
                            type="button"
                            onClick={() => file.current?.click()}
                            className="flex h-32 items-center justify-center rounded-xl border border-dashed border-line text-xs font-semibold text-muted transition hover:border-brand hover:text-brand"
                          >
                            {tr("scanAddMorePhotos")}
                          </button>
                        )}
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => file.current?.click()}
                        className="mt-3 flex w-full flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-line bg-paper/50 px-4 py-8 text-sm font-semibold text-muted transition hover:border-brand hover:text-brand"
                      >
                        <span className="text-2xl" aria-hidden="true">
                          📷
                        </span>
                        <span>{tr("scanChoosePhotos")}</span>
                      </button>
                    )}

                    <div className="mt-5 flex flex-wrap gap-2">
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={stage.photos.length === 0}
                        onClick={() => void readFromPhotos(stage.photos)}
                      >
                        {tr("scanStartRead")}
                      </button>
                      {stage.photos.length === 0 && (
                        <button
                          type="button"
                          className="btn"
                          onClick={() => file.current?.click()}
                        >
                          {tr("scanChoosePhotos")}
                        </button>
                      )}
                      <button type="button" className="btn btn-ghost" onClick={close}>
                        {tr("cancel")}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="mt-4">
                    <p className="text-xs text-muted">{tr("scanPasteHint")}</p>
                    <textarea
                      rows={7}
                      className="textarea mt-2.5 text-sm"
                      placeholder={tr("scanPastePlaceholder")}
                      value={stage.text}
                      onChange={(e) => setStage({ ...stage, text: e.target.value })}
                    />
                    <div className="mt-4 flex flex-wrap gap-2">
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={!stage.text.trim()}
                        onClick={() => void readFromText(stage.text)}
                      >
                        {tr("scanStartRead")}
                      </button>
                      <button type="button" className="btn btn-ghost" onClick={close}>
                        {tr("cancel")}
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}

            {stage.at === "working" && (
              <>
                <h2 className="font-serif text-xl font-semibold">{tr("scanWorking")}</h2>
                <p className="mt-2 text-sm text-muted">
                  {stage.via === "device" ? tr("scanOnDeviceHint") : tr("scanWorkingHint")}
                </p>
                {stage.via === "device" && (
                  <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-line">
                    <div
                      className="h-full rounded-full bg-brand transition-[width]"
                      style={{ width: `${Math.round(stage.progress * 100)}%` }}
                    />
                  </div>
                )}
              </>
            )}

            {stage.at === "failed" && (
              <>
                <h2 className="font-serif text-xl font-semibold">{tr("scanFailed")}</h2>
                <p className="mt-2 text-sm text-muted">{errorText(stage.error, tr)}</p>
                {stage.detail && (
                  <p className="mt-1 break-words font-mono text-[0.7rem] text-muted/80">
                    {stage.detail}
                  </p>
                )}
                <Tips tr={tr} />
                <div className="mt-5 flex gap-2">
                  <button className="btn btn-primary" onClick={() => openPicker("photos")}>
                    {tr("scanAgain")}
                  </button>
                  <button className="btn btn-ghost" onClick={close}>
                    {tr("cancel")}
                  </button>
                </div>
              </>
            )}

            {stage.at === "review" && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <h2 className="font-serif text-xl font-semibold">{tr("scanReview")}</h2>
                  <span className="rounded-full border border-line bg-paper px-2.5 py-0.5 text-[0.65rem] font-semibold uppercase tracking-[0.06em] text-muted">
                    {stage.via === "gemini"
                      ? "Gemini AI"
                      : stage.via === "claude"
                        ? "Claude AI"
                        : "On-device"}
                  </span>
                </div>
                <p className="mt-1 text-sm text-muted">
                  {stage.via === "device" ? tr("scanOnDeviceRead") : tr("scanReviewHint")}
                </p>

                {/* The bag photo(s), to read the fields against. Held only while open. */}
                {stage.photos.length > 0 && (
                  <div className="relative mt-3">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={stage.photos[stage.photoIndex]}
                      alt={tr("scanPhotoAlt")}
                      className="max-h-44 w-full rounded-xl border border-line object-contain"
                    />
                    <button
                      type="button"
                      className="absolute bottom-2 right-2 flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-card text-muted shadow-sm hover:border-brand hover:text-brand"
                      title={tr("scanRotate")}
                      aria-label={tr("scanRotate")}
                      onClick={async () => {
                        const idx = stage.photoIndex;
                        const turned = await rotateImage(stage.photos[idx], 90);
                        setStage((st) => {
                          if (st.at !== "review") return st;
                          const next = [...st.photos];
                          next[idx] = turned;
                          return { ...st, photos: next };
                        });
                      }}
                    >
                      ⟳
                    </button>
                    {stage.photos.length > 1 && (
                      <div className="mt-2 flex justify-center gap-1.5">
                        {stage.photos.map((_, idx) => (
                          <button
                            key={idx}
                            type="button"
                            onClick={() => setStage({ ...stage, photoIndex: idx })}
                            className={`rounded-full px-2.5 py-0.5 text-xs font-semibold transition ${
                              idx === stage.photoIndex
                                ? "bg-brand text-white"
                                : "border border-line text-muted hover:text-ink"
                            }`}
                          >
                            #{idx + 1}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <div className="mt-4 flex flex-col gap-3">
                  <Field label={tr("fRoaster")}>
                    <input
                      className="input"
                      value={stage.draft.roaster}
                      onChange={(e) => edit({ roaster: e.target.value })}
                    />
                  </Field>
                  <Field label={tr("fCoffeeName")}>
                    <input
                      className="input"
                      value={stage.draft.coffeeName}
                      onChange={(e) => edit({ coffeeName: e.target.value })}
                    />
                  </Field>
                  <Field label={tr("fOrigin")}>
                    <input
                      className="input"
                      value={stage.draft.origin}
                      onChange={(e) => edit({ origin: e.target.value })}
                    />
                  </Field>
                  <Field label={tr("fVariety")}>
                    <input
                      className="input"
                      value={stage.draft.variety}
                      onChange={(e) => edit({ variety: e.target.value })}
                    />
                  </Field>
                  <Field label={tr("fProcess")} hint={tr("scanCommaHint")}>
                    <input
                      className="input"
                      value={stage.draft.processes.join(", ")}
                      onChange={(e) =>
                        edit({
                          processes: splitCommas(e.target.value).slice(0, MAX_PROCESSES),
                        })
                      }
                    />
                  </Field>
                  <Field label={tr("fAltitude")}>
                    <input
                      className="input"
                      value={stage.draft.altitude}
                      onChange={(e) => edit({ altitude: e.target.value })}
                    />
                  </Field>

                  <div className="grid grid-cols-2 gap-3">
                    <Field label={tr("fRoastLevel")}>
                      <select
                        className="select"
                        value={stage.draft.roastLevel}
                        onChange={(e) =>
                          edit({ roastLevel: Number(e.target.value) as RoastLevel })
                        }
                      >
                        {([1, 2, 3, 4, 5] as RoastLevel[]).map((n) => (
                          <option key={n} value={n}>
                            {ROAST_LEVELS[n].name}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label={tr("fRoastDate")}>
                      <input
                        type="date"
                        className="input"
                        value={stage.draft.roastDate}
                        onChange={(e) => edit({ roastDate: e.target.value })}
                      />
                    </Field>
                  </div>

                  <div className="grid grid-cols-3 gap-3">
                    <Field label={tr("fNetWeight")}>
                      <input
                        className="input"
                        inputMode="decimal"
                        value={stage.draft.netWeight}
                        onChange={(e) =>
                          edit({ netWeight: e.target.value.replace(/[^\d.]/g, "") })
                        }
                      />
                    </Field>
                    <Field label={tr("fRestFrom")}>
                      <input
                        className="input"
                        inputMode="numeric"
                        value={stage.draft.restFrom || ""}
                        onChange={(e) =>
                          edit({ restFrom: clampMm(Number(e.target.value), 0) || 0 })
                        }
                      />
                    </Field>
                    <Field label={tr("fRestTo")}>
                      <input
                        className="input"
                        inputMode="numeric"
                        value={stage.draft.restTo || ""}
                        onChange={(e) =>
                          edit({ restTo: clampMm(Number(e.target.value), 0) || 0 })
                        }
                      />
                    </Field>
                  </div>

                  <Field label={tr("secNotes")} hint={tr("scanCommaHint")}>
                    <input
                      className="input"
                      value={stage.draft.tastingNotes.join(", ")}
                      onChange={(e) => edit({ tastingNotes: splitCommas(e.target.value) })}
                    />
                  </Field>

                  <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-line bg-paper/70 px-3 py-2">
                    <input
                      type="checkbox"
                      checked={stage.draft.restocking}
                      onChange={(e) => edit({ restocking: e.target.checked })}
                      className="h-4 w-4 accent-ink"
                    />
                    <span className="text-xs font-semibold text-ink">
                      {tr("restocking")}
                    </span>
                    <span className="text-[0.7rem] text-muted">
                      — {tr("restockingHint")}
                    </span>
                  </label>
                </div>

                {stage.scan.unsure.length > 0 && (
                  <p className="mt-3 text-xs" style={{ color: "var(--danger)" }}>
                    {tr("scanUnsure")} {stage.scan.unsure.join(", ")}
                  </p>
                )}

                <div className="mt-5 flex flex-wrap gap-2">
                  <button
                    className="btn btn-primary"
                    disabled={busy}
                    onClick={() => {
                      const { draft, scan } = stage;
                      close();
                      onUse(draft, scan);
                    }}
                  >
                    {tr("scanUse")}
                  </button>
                  <button className="btn" onClick={() => openPicker("photos")}>
                    {tr("scanAgain")}
                  </button>
                  <button className="btn btn-ghost" onClick={close}>
                    {tr("cancel")}
                  </button>
                </div>
              </>
            )}
          </div>
        </>
      )}
    </>
  );
}

function splitCommas(v: string): string[] {
  return v
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="field">
      <span>
        {label}
        {hint && (
          <span className="ml-1 font-normal normal-case tracking-normal text-muted">
            {hint}
          </span>
        )}
      </span>
      {children}
    </label>
  );
}

function Tips({ tr }: { tr: (k: Parameters<ReturnType<typeof makeT>>[0]) => string }) {
  return (
    <div className="mt-4 rounded-xl border border-line bg-paper/60 p-3">
      <p className="text-xs font-bold uppercase tracking-[0.1em] text-muted">
        {tr("scanTipsTitle")}
      </p>
      <ul className="mt-1.5 list-disc pl-5 text-xs text-muted">
        <li>{tr("scanTip1")}</li>
        <li>{tr("scanTip2")}</li>
        <li>{tr("scanTip3")}</li>
        <li>{tr("scanTip4")}</li>
      </ul>
    </div>
  );
}

function errorText(
  error: ScanError,
  tr: (k: Parameters<ReturnType<typeof makeT>>[0]) => string,
): string {
  switch (error) {
    case "no-key":
    case "bad-key":
      return tr("scanNoKey");
    case "too-large":
      return tr("scanTooLarge");
    case "rate-limited":
      return tr("scanRateLimited");
    case "offline":
      return tr("scanOffline");
    case "unreadable":
    case "refused":
      return tr("scanUnreadable");
    default:
      return tr("scanGeneric");
  }
}
