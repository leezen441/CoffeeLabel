"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import StickerScaler from "@/components/StickerScaler";
import StickerViewer from "@/components/StickerViewer";
import ScanLabel from "@/components/ScanLabel";
import { rememberCorrections, stashScan } from "@/lib/scanMemory";
import type { ScanResult } from "@/lib/scanRules";
import { sampleLabel } from "@/lib/sample";
import * as store from "@/lib/store";
import type { StorageMode } from "@/lib/store";
import LangToggle from "@/components/LangToggle";
import { type MsgKey, makeT, useLang } from "@/lib/i18n";
import { saveGroups, useSavedGroups } from "@/lib/groupFilter";
import { useOrigin } from "@/lib/useOrigin";
import { newLabel } from "@/lib/brewTemplates";
import {
  type CoffeeLabel,
  type LabelGroup,
  type RestStatus,
  REST_STATUS_META,
  ROAST_LEVELS,
  emptyGroup,
  labelSize,
  labelTitle,
  restStatus,
  uid,
} from "@/lib/types";

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * Defers mounting off-screen <StickerScaler> thumbnails until the card is
 * within 300px of the viewport. Avoids running dozens of synchronous layout
 * measurement loops and QR generations on initial library load.
 */
function LazySticker({
  label,
  qrUrl,
  eager,
}: {
  label: CoffeeLabel;
  qrUrl?: string;
  eager: boolean;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(eager);

  useEffect(() => {
    if (visible) return;
    const el = hostRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          io.disconnect();
        }
      },
      { rootMargin: "300px 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [visible]);

  if (visible) {
    return (
      <StickerScaler
        label={label}
        preview
        // The card is about the bag; the recipe has its own sticker.
        variant="beans"
        // Fill the card whatever the label's real size. Capped at
        // real size, a 50 x 30 mm sticker sat in the corner of the
        // card with a third of the width blank beside it, too small
        // to read — and the card is a thumbnail, not a proof.
        maxScale={Infinity}
        qrUrl={qrUrl}
      />
    );
  }

  const size = labelSize(label, "beans");
  return (
    <div
      ref={hostRef}
      style={{ aspectRatio: `${size.w} / ${size.h}` }}
      className="flex w-full items-center justify-center rounded-[2px] border border-line/60 bg-bg/50 px-4 text-center"
    >
      <span className="truncate font-serif text-sm text-muted/80">
        {labelTitle(label)}
      </span>
    </div>
  );
}

/** Sentinel for the "labels with no group" chip. */
const UNGROUPED = "__ungrouped__";

export default function LibraryPage() {
  const router = useRouter();
  const [labels, setLabels] = useState<CoffeeLabel[] | null>(null);
  const [groups, setGroups] = useState<LabelGroup[]>([]);
  const [mode, setMode] = useState<StorageMode | null>(null);
  const [query, setQuery] = useState("");
  const savedGroups = useSavedGroups();
  const [ready, setReady] = useState<"all" | RestStatus>("all");
  /** lowercase brew-method name, "" = any method */
  const [pickedMethod, setMethod] = useState("");
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [busy, setBusy] = useState(false);
  const [viewing, setViewing] = useState<CoffeeLabel | null>(null);
  /** open "move to group" popover, anchored to the card's tag button */
  const [menu, setMenu] = useState<{ label: CoffeeLabel; x: number; y: number } | null>(
    null,
  );
  const fileRef = useRef<HTMLInputElement>(null);
  const origin = useOrigin();
  const tr = makeT(useLang());

  const refresh = useCallback(
    () =>
      store.listLibrary().then(({ labels: list, groups: gs, mode: m }) => {
        setLabels(list);
        setGroups(gs);
        setMode(m);
      }),
    [],
  );

  // Paint the last known library synchronously before the first frame so
  // opening the app shows labels immediately while the server sync runs.
  useIsoLayoutEffect(() => {
    const snap = store.cachedLibrary();
    const hint = store.storageModeHint();
    if (hint) setMode(hint);
    if (snap) {
      setLabels(snap.labels);
      setGroups(snap.groups);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menu]);

  const groupOf = useCallback(
    (l: CoffeeLabel) => l.groupId || UNGROUPED,
    [],
  );

  /**
   * The remembered selection, minus any group that has since been deleted —
   * a stale id would silently filter the whole library down to nothing.
   */
  const active = useMemo(() => {
    const known = new Set([UNGROUPED, ...groups.map((g) => g.id)]);
    return new Set(savedGroups.filter((id) => known.has(id)));
  }, [savedGroups, groups]);

  const counts = useMemo(() => {
    const m = new Map<string, number>();
    (labels ?? []).forEach((l) => m.set(groupOf(l), (m.get(groupOf(l)) ?? 0) + 1));
    return m;
  }, [labels, groupOf]);

  const favoriteCount = (labels ?? []).filter((l) => l.favorite).length;
  // Unstarring the last one hides the pill, so the filter stops with it rather
  // than leaving an empty library and nothing left to switch off.
  const favoritesOnly = favoriteCount > 0 && onlyFavorites;

  /**
   * Every brew-method name used on any label, with how many bags carry it.
   * Names are matched without case or stray spaces, so "V60" and "v60 " are
   * one entry, shown as first spelled.
   */
  const methods = useMemo(() => {
    const m = new Map<string, { name: string; count: number }>();
    (labels ?? []).forEach((l) => {
      const seen = new Set<string>();
      l.brews.forEach((b) => {
        const key = b.name.trim().toLowerCase();
        if (!key || seen.has(key)) return;
        seen.add(key);
        const hit = m.get(key);
        if (hit) hit.count += 1;
        else m.set(key, { name: b.name.trim(), count: 1 });
      });
    });
    return [...m.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name));
  }, [labels]);

  // A method that no label has any more (its last one was deleted or renamed)
  // stops filtering instead of leaving an empty library.
  const method = methods.some(([key]) => key === pickedMethod) ? pickedMethod : "";

  /**
   * Four independent filters, intersected:
   *   chips  — which groups are shown (none selected = all)
   *   ready  — how far a bag is through its peak window
   *   stars  — only the bags worth repeating
   *   method — bags that have a brew method of that name
   *   query  — the text itself
   */
  /**
   * Everything written on a label, as one lowercase string to search. The
   * brew methods are in it too: the grinder you use for a bag is as good a
   * way to find it as its name.
   */
  const searchText = useCallback(
    (l: CoffeeLabel) =>
      [
        l.coffeeName,
        l.roaster,
        l.variety,
        l.origin,
        l.altitude,
        l.netWeight,
        l.roastDate,
        ROAST_LEVELS[l.roastLevel]?.name ?? "",
        groups.find((g) => g.id === l.groupId)?.name ?? "",
        ...l.processes,
        ...l.tastingNotes,
        ...l.brews.flatMap((b) => [
          b.name,
          b.grinderBrand,
          b.grinderModel,
          ...b.steps.map((step) => step.text),
        ]),
      ]
        .join(" ")
        .toLowerCase(),
    [groups],
  );

  const filtered = useMemo(() => {
    if (!labels) return [];
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return labels.filter((l) => {
      if (active.size > 0 && !active.has(groupOf(l))) return false;
      if (ready !== "all" && restStatus(l).status !== ready) return false;
      if (favoritesOnly && !l.favorite) return false;
      if (method && !l.brews.some((b) => b.name.trim().toLowerCase() === method))
        return false;
      if (words.length === 0) return true;
      // Every word has to appear somewhere on the label, in any order and in
      // any field: "kenya washed" finds the washed Kenyan, and so does
      // "washed kenya".
      const hay = searchText(l);
      return words.every((word) => hay.includes(word));
    });
  }, [labels, query, active, ready, favoritesOnly, method, groupOf, searchText]);

  const readyCounts = useMemo(() => {
    const m = { peak: 0, resting: 0, past: 0 };
    (labels ?? []).forEach((l) => {
      const s = restStatus(l).status;
      if (s in m) m[s as keyof typeof m] += 1;
    });
    return m;
  }, [labels]);

  /**
   * Starring is a quick, frequent tap, so the card is updated where it sits
   * rather than refreshed: the library is ordered by when a label was last
   * saved, and a refresh would send the card you just starred to the top,
   * out from under your thumb.
   */
  async function toggleFavorite(label: CoffeeLabel) {
    const next = { ...label, favorite: !label.favorite };
    const put = (l: CoffeeLabel) => (all: CoffeeLabel[] | null) =>
      all?.map((x) => (x.id === l.id ? l : x)) ?? all;
    setLabels(put(next));
    try {
      setLabels(put(await store.saveLabel(next)));
    } catch {
      await refresh(); // the save did not land; show what is really stored
    }
  }

  const toggleGroup = (id: string) => {
    const next = new Set(active);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    saveGroups(next);
  };

  async function addGroup() {
    const name = prompt(tr("groupNamePrompt"))?.trim();
    if (!name) return;
    if (groups.some((g) => g.name.toLowerCase() === name.toLowerCase())) {
      alert(`${tr("aGroupCalled")} "${name}" ${tr("groupExists")}`);
      return;
    }
    setBusy(true);
    try {
      await store.saveGroup(emptyGroup(name, groups.length));
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  async function renameGroup(group: LabelGroup) {
    const name = prompt(tr("groupNamePrompt"), group.name)?.trim();
    if (!name || name === group.name) return;
    const clash = groups.some(
      (g) => g.id !== group.id && g.name.toLowerCase() === name.toLowerCase(),
    );
    if (clash) {
      alert(`${tr("aGroupCalled")} "${name}" ${tr("groupExists")}`);
      return;
    }
    setBusy(true);
    try {
      // Labels point at the group by id, so nothing else has to change.
      await store.saveGroup({ ...group, name });
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  async function exportBackup() {
    setBusy(true);
    try {
      const data = await store.exportBackup();
      const blob = new Blob([JSON.stringify(data, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `bean-label-backup-${data.exportedAt.slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } finally {
      setBusy(false);
    }
  }

  async function restoreBackup(file: File) {
    setBusy(true);
    try {
      const parsed = JSON.parse(await file.text());
      const { labels: l, groups: g } = await store.importBackup(parsed);
      await refresh();
      alert(
        `${tr("restoredWord")} ${l} ${tr("labelsWord")} · ${g} ${tr("groupsWord")}`,
      );
    } catch (err) {
      alert(`${tr("restoreFailed")} ${String(err)}`);
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function moveToGroup(label: CoffeeLabel, groupId: string) {
    setMenu(null);
    if (label.groupId === groupId) return;
    setBusy(true);
    try {
      await store.saveLabel({ ...label, groupId });
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  async function removeGroup(group: LabelGroup) {
    const n = counts.get(group.id) ?? 0;
    const msg = n
      ? `${tr("deleteGroupQ")} "${group.name}"? ${tr("deleteGroupKeep")} (${n})`
      : `${tr("deleteGroupQ")} "${group.name}"?`;
    if (!confirm(msg)) return;
    setBusy(true);
    try {
      await store.deleteGroup(group.id);
      const next = new Set(active);
      next.delete(group.id);
      saveGroups(next);
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  /** A label read off a bag photo. What was read is kept so the next scan
   *  can be told about anything you change afterwards. */
  async function createFromScan(label: CoffeeLabel, scan: ScanResult) {
    setBusy(true);
    try {
      await store.saveLabel(label);
      // Anything corrected on the review screen is a correction already.
      rememberCorrections(scan, label);
      // Kept so later fixes in the editor count too.
      stashScan(label.id, scan);
      router.push(`/editor/${label.id}`);
    } finally {
      setBusy(false);
    }
  }

  async function createNew() {
    setBusy(true);
    try {
      const label = newLabel();
      await store.saveLabel(label);
      router.push(`/editor/${label.id}`);
    } finally {
      setBusy(false);
    }
  }

  async function addSample() {
    setBusy(true);
    try {
      await store.saveLabel(sampleLabel());
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  async function duplicate(label: CoffeeLabel) {
    setBusy(true);
    try {
      await store.saveLabel({
        ...label,
        id: uid(),
        coffeeName: `${labelTitle(label)} (copy)`,
        createdAt: new Date().toISOString(),
      });
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  async function remove(label: CoffeeLabel) {
    if (!confirm(`${tr("deleteLabelQ")} "${labelTitle(label)}"? ${tr("cannotUndo")}`)) return;
    setBusy(true);
    try {
      await store.deleteLabel(label.id);
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex-1">
      <header className="border-b border-line bg-card">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3 px-5 py-4">
          <div className="mr-auto flex items-center gap-3">
            <Logo />
            <div>
              <h1 className="font-serif text-xl leading-tight font-semibold">Bean Label</h1>
              <p className="text-xs text-muted">{tr("appTagline")}</p>
            </div>
          </div>
          <StorageBadge mode={mode} tr={tr} />
          <LangToggle />
          <button className="btn" onClick={addGroup} disabled={busy}>
            {tr("newGroup")}
          </button>
          <ScanLabel onUse={createFromScan} busy={busy} />
          <button className="btn btn-primary" onClick={createNew} disabled={busy}>
            {tr("newLabel")}
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-5 py-6">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <input
            className="input w-full sm:w-auto sm:max-w-sm sm:flex-1"
            placeholder={tr("searchPlaceholder")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {labels && (
            <span className="text-xs text-muted">
              {filtered.length} {tr("ofLabels")} {labels.length} {tr("labelsWord")}
            </span>
          )}
          {favoriteCount > 0 && (
            <button
              onClick={() => setOnlyFavorites((on) => !on)}
              aria-pressed={favoritesOnly}
              className="inline-flex h-7 items-center gap-1 rounded-full border px-2 text-xs font-semibold transition"
              style={
                favoritesOnly
                  ? { background: STAR_ON, borderColor: STAR_ON, color: "#fff" }
                  : { borderColor: "var(--line)", color: "var(--muted)" }
              }
            >
              <StarIcon filled />
              {tr("favorites")}
              <span className="tabular-nums opacity-80">{favoriteCount}</span>
            </button>
          )}
          {methods.length > 0 && (
            /* A small button: the phone's own picker opens on tap, so the
               button only has to say whether a method is picked, and which.
               The real select lies invisibly on top to take the tap. */
            <span
              className="relative inline-flex h-7 items-center gap-1 rounded-full border px-2 text-xs font-semibold transition"
              style={
                method
                  ? { background: "#2E6B4B", borderColor: "#2E6B4B", color: "#fff" }
                  : { borderColor: "var(--line)", color: "var(--muted)" }
              }
              title={tr("filterByMethod")}
            >
              {method
                ? methods.find(([key]) => key === method)?.[1].name
                : tr("methodFilter")}
              <span aria-hidden="true" className="text-[0.6rem] opacity-70">▾</span>
              <select
                className="absolute inset-0 cursor-pointer opacity-0"
                value={method}
                onChange={(e) => setMethod(e.target.value)}
                aria-label={tr("filterByMethod")}
              >
                <option value="">{tr("allMethods")}</option>
                {methods.map(([key, m]) => (
                  <option key={key} value={key}>
                    {m.name} ({m.count})
                  </option>
                ))}
              </select>
            </span>
          )}
          {active.size > 0 && (
            <button className="btn btn-ghost text-xs" onClick={() => saveGroups([])}>
              {tr("clearFilter")}
            </button>
          )}
        </div>

        {(groups.length > 0 || (counts.get(UNGROUPED) ?? 0) > 0) && (
          /* A wide gap on purpose: each chip's rename and delete buttons hang
             over its edges, and at the usual spacing one chip's cross sits on
             top of the next chip's pencil. */
          <div className="mb-3 flex flex-wrap items-center gap-x-6 gap-y-3">
            {groups.map((g) => (
              <GroupChip
                key={g.id}
                name={g.name}
                color={g.color}
                count={counts.get(g.id) ?? 0}
                on={active.has(g.id)}
                onToggle={() => toggleGroup(g.id)}
                onRename={() => renameGroup(g)}
                onDelete={() => removeGroup(g)}
              />
            ))}
            {(counts.get(UNGROUPED) ?? 0) > 0 && (
              <GroupChip
                name={tr("ungrouped")}
                color="#8b7a68"
                count={counts.get(UNGROUPED) ?? 0}
                on={active.has(UNGROUPED)}
                onToggle={() => toggleGroup(UNGROUPED)}
              />
            )}
          </div>
        )}

        {/* Which bags are actually drinkable today. Picking none of these
            means all of them, so the chip that is on toggles back off. */}
        {labels && labels.length > 0 && (
          <div className="mb-5 flex flex-wrap items-center gap-1.5">
            {(
              [
                ["peak", tr("drinkingNow"), readyCounts.peak],
                ["resting", tr("resting"), readyCounts.resting],
                ["past", tr("pastPeak"), readyCounts.past],
              ] as const
            ).map(([key, text, count]) => {
              const on = ready === key;
              const color = REST_STATUS_META[key].color;
              return (
                <button
                  key={key}
                  onClick={() => setReady(on ? "all" : key)}
                  aria-pressed={on}
                  className="rounded-full border px-3 py-1 text-xs font-semibold transition"
                  style={{
                    background: on ? color : "transparent",
                    borderColor: on ? color : "var(--line)",
                    color: on ? "#fff" : "var(--muted)",
                  }}
                >
                  {text} <span className="tabular-nums opacity-80">{count}</span>
                </button>
              );
            })}
          </div>
        )}

        {labels === null && <p className="text-sm text-muted">{tr("loading")}</p>}

        {labels && labels.length === 0 && (
          <div className="panel flex flex-col items-center gap-4 px-6 py-16 text-center">
            <Logo big />
            <div>
              <h2 className="font-serif text-2xl font-semibold">{tr("noLabelsYet")}</h2>
              <p className="mt-1 max-w-md text-sm text-muted">
                {tr("emptyBlurb")}
              </p>
            </div>
            <div className="flex gap-2">
              <button className="btn btn-primary" onClick={createNew} disabled={busy}>
                {tr("createFirst")}
              </button>
              <button className="btn" onClick={addSample} disabled={busy}>
                {tr("loadSample")}
              </button>
            </div>
          </div>
        )}

        {labels && labels.length > 0 && (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {filtered.map((label, index) => {
              const rest = restStatus(label);
              const restMeta =
                rest.status === "unknown" ? null : REST_STATUS_META[rest.status];
              // The same test the brew guide uses to decide what to list.
              const hasMethods = label.brews.some(
                (b) => b.name.trim() || b.steps.some((st) => st.text.trim()),
              );
              // Named methods, for the chips under the sticker. An unnamed one
              // has nothing to put on a chip, so it is reached by the sticker.
              const named = label.brews.filter((b) => b.name.trim());
              const thumbCls = `block w-full bg-card ${
                restMeta ? "pt-11" : "pt-4"
              } pb-4 pl-4 pr-2 text-left`;
              const thumb = (
                <LazySticker
                  label={label}
                  eager={index < 6}
                  qrUrl={origin ? `${origin}/b/${label.id}` : undefined}
                />
              );
              return (
              <article key={label.id} className="panel relative overflow-hidden">
                {/* The sticker already carries the name, roaster and dates, so the
                    card is just the sticker plus an action rail. The badge sits
                    above the sticker rather than on it — it used to cover the
                    roaster's name. */}
                {/* A row, not an overlay: a sparse label made the card shorter
                    than the rail, and overflow-hidden cut the last icons off. */}
                <div className="flex items-start">
                <div className="flex min-w-0 flex-1 flex-col self-stretch">
                {/* The biggest thing on the card leads to what you open it
                    for: the recipe, once there is one. Until then there is
                    nothing to brew, so it still opens the sticker large. */}
                {hasMethods ? (
                  <Link
                    href={`/b/${label.id}`}
                    prefetch={false}
                    className={thumbCls}
                    aria-label={`Brew guide for ${labelTitle(label)}`}
                  >
                    {thumb}
                  </Link>
                ) : (
                  <button
                    type="button"
                    className={`${thumbCls} cursor-zoom-in`}
                    onClick={() => setViewing(label)}
                    aria-label={`View ${labelTitle(label)}`}
                  >
                    {thumb}
                  </button>
                )}
                {/* One tap from the library to the recipe you meant, in the
                    space the taller action rail leaves under the sticker. */}
                {named.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pb-3 pl-4 pr-2">
                    {named.map((b) => (
                      <Link
                        key={b.id}
                        href={`/b/${label.id}?brew=${b.id}`}
                        prefetch={false}
                        className="max-w-full truncate rounded-full border border-line bg-card px-3 py-1 text-xs font-semibold text-muted transition hover:border-brand hover:text-brand"
                      >
                        {b.name.trim()}
                      </Link>
                    ))}
                  </div>
                )}
                </div>

                {restMeta && (
                  <span
                    className="absolute left-3 top-3 z-10 rounded-full px-2.5 py-1 text-[0.65rem] font-bold uppercase tracking-[0.06em] text-white shadow-sm"
                    style={{ background: restMeta.color }}
                    title={`${restMeta.label} · day ${rest.age} of ${rest.from}–${rest.to}`}
                  >
                    {rest.status === "resting"
                      ? tr("daysToGoPre") + rest.daysToPeak + tr("daysToGo")
                      : rest.status === "peak"
                        ? tr("ready")
                        : tr("pastPeak")}
                  </span>
                )}

                {/* Siblings of the thumbnail button — interactive elements cannot nest. */}
                <div className="flex shrink-0 flex-col gap-1.5 pr-3 pt-3 pb-3">
                  <button
                    type="button"
                    title={label.favorite ? tr("removeFavorite") : tr("addFavorite")}
                    aria-label={`${
                      label.favorite ? tr("removeFavorite") : tr("addFavorite")
                    }: ${labelTitle(label)}`}
                    aria-pressed={label.favorite}
                    className={ACTION_CLS}
                    style={
                      label.favorite
                        ? { color: STAR_ON, borderColor: STAR_ON }
                        : undefined
                    }
                    onClick={() => toggleFavorite(label)}
                  >
                    <StarIcon filled={label.favorite} />
                  </button>
                  <Link
                    href={`/print/${label.id}`}
                    prefetch={false}
                    title={tr("printStickers")}
                    aria-label={`Print ${labelTitle(label)}`}
                    className={ACTION_CLS}
                  >
                    <PrinterIcon />
                  </Link>
                  <Link
                    href={`/editor/${label.id}`}
                    prefetch={false}
                    title={tr("edit")}
                    aria-label={`Edit ${labelTitle(label)}`}
                    className={ACTION_CLS}
                  >
                    <PencilIcon />
                  </Link>
                  {(() => {
                    const g = groups.find((x) => x.id === label.groupId);
                    return (
                      <button
                        title={g ? `${tr("groupColon")} ${g.name}` : tr("moveToGroup")}
                        aria-label={`Move ${labelTitle(label)} to a group`}
                        className={ACTION_CLS}
                        style={g ? { color: g.color, borderColor: g.color } : undefined}
                        onClick={(e) => {
                          const r = e.currentTarget.getBoundingClientRect();
                          setMenu({ label, x: r.right, y: r.bottom + 6 });
                        }}
                      >
                        <TagIcon />
                      </button>
                    );
                  })()}
                  <button
                    title={tr("duplicate")}
                    aria-label={`Duplicate ${labelTitle(label)}`}
                    className={ACTION_CLS}
                    onClick={() => duplicate(label)}
                    disabled={busy}
                  >
                    <CopyIcon />
                  </button>
                  <button
                    title={tr("del")}
                    aria-label={`Delete ${labelTitle(label)}`}
                    className={`${ACTION_CLS} hover:!border-[var(--danger)] hover:!text-[var(--danger)]`}
                    onClick={() => remove(label)}
                    disabled={busy}
                  >
                    <TrashIcon />
                  </button>
                </div>
                </div>
              </article>
              );
            })}
          </div>
        )}

        {/* Tucked at the foot of the page — needed, but not every day. */}
        {labels && (
          <footer className="mt-10 border-t border-line pt-4 text-xs text-muted">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <span className="font-semibold uppercase tracking-[0.1em]">{tr("backup")}</span>
              <button
                className="underline underline-offset-2 hover:text-brand disabled:opacity-50"
                onClick={exportBackup}
                disabled={busy || !labels.length}
              >
                {tr("downloadCopy")}
              </button>
              <button
                className="underline underline-offset-2 hover:text-brand"
                onClick={() => fileRef.current?.click()}
                disabled={busy}
              >
                {tr("restoreFile")}
              </button>
              <input
                ref={fileRef}
                type="file"
                accept="application/json"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void restoreBackup(f);
                }}
              />
              <span className="opacity-70">
                {tr("backupBlurb")}
              </span>
            </div>
          </footer>
        )}
      </main>

      {menu && (
        <>
          <div
            className="fixed inset-0 z-40"
            onClick={() => setMenu(null)}
            aria-hidden="true"
          />
          <div
            role="menu"
            className="panel fixed z-50 w-52 overflow-hidden py-1 shadow-lg"
            style={{ left: menu.x, top: menu.y, transform: "translateX(-100%)" }}
          >
            <p className="truncate px-3 py-1.5 text-xs text-muted">
              {tr("moveToGroup")}
            </p>
            <GroupOption
              name={tr("noGroup")}
              color="#8b7a68"
              on={!menu.label.groupId}
              onSelect={() => moveToGroup(menu.label, "")}
            />
            {groups.map((g) => (
              <GroupOption
                key={g.id}
                name={g.name}
                color={g.color}
                on={menu.label.groupId === g.id}
                onSelect={() => moveToGroup(menu.label, g.id)}
              />
            ))}
            {groups.length === 0 && (
              <p className="px-3 py-2 text-xs text-muted">
                No groups yet — create one with <b className="text-ink">+ Group</b>.
              </p>
            )}
          </div>
        </>
      )}

      {viewing && (
        <StickerViewer
          label={viewing}
          qrUrl={origin ? `${origin}/b/${viewing.id}` : undefined}
          onClose={() => setViewing(null)}
        />
      )}
    </div>
  );
}

function StorageBadge({
  mode,
  tr,
}: {
  mode: StorageMode | null;
  tr: (key: MsgKey) => string;
}) {
  if (!mode) return null;
  const cloud = mode === "cloud";
  return (
    <span
      title={cloud ? tr("storageCloud") : tr("storageLocal")}
      className="inline-flex items-center gap-1.5 rounded-full border border-line px-2.5 py-1 text-xs font-semibold"
      style={{ color: cloud ? "#2E6B4B" : "#8A5A2B" }}
    >
      <span
        className="h-1.5 w-1.5 rounded-full"
        style={{ background: cloud ? "#2E6B4B" : "#C89B4A" }}
      />
      {cloud ? tr("databaseWord") : tr("thisBrowser")}
    </span>
  );
}

/**
 * Pill-shaped group filter. Selected chips fill with the group colour; several
 * can be on at once and the library shows the union of them.
 */
function GroupChip({
  name,
  color,
  count,
  on,
  onToggle,
  onRename,
  onDelete,
}: {
  name: string;
  color: string;
  count: number;
  on: boolean;
  onToggle: () => void;
  onRename?: () => void;
  onDelete?: () => void;
}) {
  return (
    <span className="group/chip relative inline-flex">
      <button
        type="button"
        onClick={onToggle}
        aria-pressed={on}
        title={`${name} — ${count} label${count === 1 ? "" : "s"}`}
        className="inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-sm font-semibold transition"
        style={{
          background: on ? color : "transparent",
          borderColor: on ? color : "var(--line)",
          color: on ? "#fff" : "var(--muted)",
        }}
      >
        <span
          className="h-2.5 w-2.5 rounded-full border"
          style={{
            background: on ? "rgb(255 255 255 / 0.9)" : color,
            borderColor: on ? "rgb(255 255 255 / 0.9)" : color,
          }}
        />
        {name}
        <span
          className="rounded-full px-1.5 text-xs tabular-nums"
          style={{
            background: on ? "rgb(255 255 255 / 0.22)" : "var(--brand-soft)",
            color: on ? "#fff" : "var(--muted)",
          }}
        >
          {count}
        </span>
      </button>
      {onRename && (
        /* Always visible, like the cross: a hover-only control is
           unreachable on a phone. */
        <button
          type="button"
          onClick={onRename}
          aria-label={`Rename group ${name}`}
          title={`Rename group ${name}`}
          className="absolute -left-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full border border-line bg-card text-[0.6rem] leading-none text-muted shadow-sm transition hover:border-brand hover:text-brand"
        >
          ✎
        </button>
      )}
      {onDelete && (
        /* Always visible — a hover-only control is unreachable on a phone. */
        <button
          type="button"
          onClick={onDelete}
          aria-label={`Delete group ${name}`}
          title={`Delete group ${name}`}
          className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full border border-line bg-card text-xs leading-none text-muted shadow-sm transition hover:border-[var(--danger)] hover:bg-[var(--danger)] hover:text-white"
        >
          ✕
        </button>
      )}
    </span>
  );
}

const ACTION_CLS =
  "flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-card text-muted shadow-sm transition hover:border-brand hover:text-brand disabled:opacity-40";

function Svg({ children }: { children: React.ReactNode }) {
  return (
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
      {children}
    </svg>
  );
}

function GroupOption({
  name,
  color,
  on,
  onSelect,
}: {
  name: string;
  color: string;
  on: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      role="menuitem"
      onClick={onSelect}
      className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-brand-soft"
      style={{ fontWeight: on ? 700 : 400 }}
    >
      <span
        className="h-2.5 w-2.5 shrink-0 rounded-full"
        style={{ background: color }}
      />
      <span className="truncate">{name}</span>
      {on && <span className="ml-auto text-brand">✓</span>}
    </button>
  );
}

/** Gold enough to read as a star, and used nowhere else on this page. */
const STAR_ON = "#B07C1E";

function StarIcon({ filled = false }: { filled?: boolean }) {
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m12 3.6 2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8Z" />
    </svg>
  );
}

function TagIcon() {
  return (
    <Svg>
      <path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L2.6 12.6A2 2 0 0 1 2 11.2V4a2 2 0 0 1 2-2h7.2a2 2 0 0 1 1.4.6l8 8a2 2 0 0 1 0 2.8Z" />
      <circle cx="7.5" cy="7.5" r="1.3" />
    </Svg>
  );
}


function PrinterIcon() {
  return (
    <Svg>
      <path d="M6 9V3h12v6" />
      <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
      <rect x="6" y="14" width="12" height="8" rx="1" />
    </Svg>
  );
}

function PencilIcon() {
  return (
    <Svg>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </Svg>
  );
}

function CopyIcon() {
  return (
    <Svg>
      <rect x="9" y="9" width="13" height="13" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </Svg>
  );
}

function TrashIcon() {
  return (
    <Svg>
      <path d="M3 6h18" />
      <path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
      <path d="M10 11v6M14 11v6" />
    </Svg>
  );
}

function Logo({ big = false }: { big?: boolean }) {
  const s = big ? 44 : 32;
  return (
    <svg width={s} height={s} viewBox="0 0 24 24" aria-hidden="true">
      <g transform="rotate(-32 12 12)">
        <ellipse cx="12" cy="12" rx="6.6" ry="9.8" fill="#6f4423" />
        <path
          d="M12 3.2c-3 4.2-3 13.4 0 17.6"
          fill="none"
          stroke="#f6f2ec"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </g>
    </svg>
  );
}
