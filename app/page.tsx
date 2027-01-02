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
  ROAST_PALETTES,
  addDays,
  emptyGroup,
  flavorColor,
  formatDate,
  formatDateRange,
  formatWeight,
  isGroupPinned,
  isInStockGroup,
  labelSize,
  labelTitle,
  processText,
  restStatus,
  restWindow,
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
  const [onlyRestocking, setOnlyRestocking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [viewing, setViewing] = useState<CoffeeLabel | null>(null);
  /** open card menu: either main actions ("actions") or group picker ("group") */
  const [menu, setMenu] = useState<{
    label: CoffeeLabel;
    mode: "actions" | "group";
    x: number;
    y: number;
  } | null>(null);
  const [showFilters, setShowFilters] = useState(false);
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

  const inStockGroupId = useMemo(
    () => groups.find(isInStockGroup)?.id ?? "",
    [groups],
  );

  /** Any label without an explicit group falls into In Stock (no Ungrouped bucket). */
  const groupOf = useCallback(
    (l: CoffeeLabel) => l.groupId || inStockGroupId || UNGROUPED,
    [inStockGroupId],
  );

  /**
   * The remembered selection, minus any group that has since been deleted —
   * a stale id would silently filter the whole library down to nothing.
   */
  const active = useMemo(() => {
    const known = new Set(groups.map((g) => g.id));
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
  const restockingCount = (labels ?? []).filter((l) => l.restocking).length;
  const restockingOnly = restockingCount > 0 && onlyRestocking;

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
      if (restockingOnly && !l.restocking) return false;
      if (method && !l.brews.some((b) => b.name.trim().toLowerCase() === method))
        return false;
      if (words.length === 0) return true;
      // Every word has to appear somewhere on the label, in any order and in
      // any field: "kenya washed" finds the washed Kenyan, and so does
      // "washed kenya".
      const hay = searchText(l);
      return words.every((word) => hay.includes(word));
    });
  }, [labels, query, active, ready, favoritesOnly, restockingOnly, method, groupOf, searchText]);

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

  async function toggleRestocking(label: CoffeeLabel) {
    const next = { ...label, restocking: !label.restocking };
    const put = (l: CoffeeLabel) => (all: CoffeeLabel[] | null) =>
      all?.map((x) => (x.id === l.id ? l : x)) ?? all;
    setLabels(put(next));
    try {
      setLabels(put(await store.saveLabel(next)));
    } catch {
      await refresh();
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

  async function togglePinGroup(group: LabelGroup) {
    setBusy(true);
    try {
      await store.saveGroup({ ...group, pinned: !isGroupPinned(group) });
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

  /** A label read off a bag photo. Defaults to In Stock when that group exists. */
  async function createFromScan(label: CoffeeLabel, scan: ScanResult) {
    setBusy(true);
    try {
      const withStock = label.groupId || !inStockGroupId
        ? label
        : { ...label, groupId: inStockGroupId };
      await store.saveLabel(withStock);
      // Anything corrected on the review screen is a correction already.
      rememberCorrections(scan, withStock);
      // Kept so later fixes in the editor count too.
      stashScan(withStock.id, scan);
      router.push(`/editor/${withStock.id}`);
    } finally {
      setBusy(false);
    }
  }

  async function createNew() {
    setBusy(true);
    try {
      const base = newLabel();
      const label = {
        ...base,
        ...(inStockGroupId ? { groupId: inStockGroupId } : {}),
        restocking: true,
      };
      await store.saveLabel(label);
      router.push(`/editor/${label.id}`);
    } finally {
      setBusy(false);
    }
  }

  async function addSample() {
    setBusy(true);
    try {
      const base = sampleLabel();
      const label = inStockGroupId ? { ...base, groupId: inStockGroupId } : base;
      await store.saveLabel(label);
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

  const pinnedGroups = useMemo(
    () => groups.filter((g) => isGroupPinned(g)),
    [groups],
  );
  const pinnedGroupIds = useMemo(
    () => new Set(pinnedGroups.map((g) => g.id)),
    [pinnedGroups],
  );
  const unpinnedActiveCount = [...active].filter((id) => !pinnedGroupIds.has(id)).length;
  const extraFilterCount =
    unpinnedActiveCount +
    (method ? 1 : 0) +
    (ready !== "all" ? 1 : 0) +
    (restockingOnly ? 1 : 0);

  /** Featured bean for the MOYA-style hero card: top Ready bean, else latest. */
  const featured = useMemo(() => {
    if (!labels || labels.length === 0) return null;
    const readyFav = labels.find((l) => l.favorite && restStatus(l).status === "peak");
    if (readyFav) return readyFav;
    const readyAny = labels.find((l) => restStatus(l).status === "peak");
    if (readyAny) return readyAny;
    return labels[0];
  }, [labels]);

  const featuredReady = featured ? restStatus(featured).status === "peak" : false;

  const greetingKey: MsgKey = useMemo(() => {
    const h = new Date().getHours();
    if (h < 12) return "greetMorning";
    if (h < 18) return "greetAfternoon";
    return "greetEvening";
  }, []);

  const isAllActive =
    ready === "all" && !favoritesOnly && !restockingOnly && active.size === 0 && !method;

  return (
    <div className="flex-1 bg-paper pb-24">
      {/* MOYA-style centered editorial header in Espresso */}
      <header className="sticky top-0 z-20 border-b border-cocoa/60 bg-ink text-paper">
        <div className="mx-auto grid max-w-2xl grid-cols-[1fr_auto_1fr] items-center px-5 py-3.5">
          <div className="flex items-center">
            <button
              type="button"
              onClick={() => setShowFilters((v) => !v)}
              aria-expanded={showFilters}
              aria-label={tr("filters")}
              title={tr("filters")}
              className="relative flex h-9 w-9 items-center justify-center rounded-full text-paper transition hover:bg-cocoa"
            >
              <MenuLinesIcon />
              {extraFilterCount > 0 && (
                <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-almond" />
              )}
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              setReady("all");
              setOnlyFavorites(false);
              setOnlyRestocking(false);
              saveGroups([]);
              setMethod("");
              setQuery("");
              window.scrollTo({ top: 0, behavior: "smooth" });
            }}
            className="flex flex-col items-center text-center"
          >
            <span className="font-serif text-[1.45rem] leading-none font-medium tracking-[0.22em] text-paper">
              BEAN LABEL
            </span>
            <span className="mt-1 text-[0.55rem] font-medium uppercase tracking-[0.28em] text-almond">
              COFFEE STUDIO
            </span>
          </button>

          <div className="flex items-center justify-end gap-1.5">
            <LangToggle dark />
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-2xl px-5 pt-5 pb-6">
        {/* Greeting + Featured Hero Card (hidden while searching so results stay front-and-center) */}
        {!query.trim() && isAllActive && featured && (
          <section className="mb-7">
            <div className="mb-3.5">
              <h1 className="font-serif text-[1.65rem] leading-tight font-medium text-ink">
                {tr(greetingKey)}
              </h1>
              <p className="mt-0.5 text-xs text-muted">{tr("greetSub")}</p>
            </div>

            <div className="relative overflow-hidden rounded-2xl bg-surface p-5 sm:p-6">
              <div className="grid items-center gap-5 sm:grid-cols-[1.15fr_1fr]">
                <div className="flex flex-col items-start">
                  <span className="text-[0.62rem] font-semibold uppercase tracking-[0.18em] text-muted">
                    {featuredReady ? tr("featuredReady") : tr("featuredLatest")}
                  </span>
                  <h2 className="mt-1.5 font-serif text-2xl leading-tight font-semibold text-ink sm:text-3xl">
                    {labelTitle(featured)}
                  </h2>
                  {(featured.roaster || featured.tastingNotes.length > 0) && (
                    <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-muted">
                      {[featured.roaster, featured.tastingNotes.slice(0, 3).join(" · ")]
                        .filter(Boolean)
                        .join(" — ")}
                    </p>
                  )}
                  <div className="mt-4 flex flex-wrap items-center gap-2">
                    <Link
                      href={`/b/${featured.id}`}
                      prefetch={false}
                      className="inline-flex items-center rounded-full bg-ink px-5 py-2 text-[0.7rem] font-semibold uppercase tracking-[0.14em] text-paper transition hover:bg-cocoa"
                    >
                      {tr("brewNow")}
                    </Link>
                    <Link
                      href={`/print/${featured.id}`}
                      prefetch={false}
                      className="inline-flex items-center rounded-full border border-almond/50 px-4 py-2 text-[0.7rem] font-semibold uppercase tracking-[0.12em] text-ink transition hover:border-ink"
                    >
                      {tr("printStickers")}
                    </Link>
                  </div>
                </div>

                <Link
                  href={`/b/${featured.id}`}
                  prefetch={false}
                  aria-label={`Open ${labelTitle(featured)}`}
                  className={
                    featured.photo
                      ? "mx-auto block aspect-square w-full max-w-[200px] overflow-hidden rounded-2xl bg-paper shadow-sm transition hover:scale-[1.01]"
                      : "mx-auto block w-full max-w-[240px] rounded-xl bg-card p-2.5 shadow-sm transition hover:scale-[1.01]"
                  }
                >
                  {featured.photo ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={featured.photo}
                      alt={labelTitle(featured)}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <LazySticker
                      label={featured}
                      eager
                      qrUrl={origin ? `${origin}/b/${featured.id}` : undefined}
                    />
                  )}
                </Link>
              </div>
            </div>
          </section>
        )}

        {/* Section header + search + MOYA-style pill filter bar */}
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-[0.68rem] font-semibold uppercase tracking-[0.16em] text-muted">
            {tr("yourCollection")}
          </h2>
          {labels && (
            <span className="text-xs text-almond tabular-nums">
              {filtered.length} / {labels.length}
            </span>
          )}
        </div>

        <div className="mb-3">
          <input
            className="w-full rounded-xl border border-transparent bg-surface px-4 py-2.5 text-sm text-ink placeholder:text-almond transition focus:border-almond/60 focus:bg-card focus:outline-none"
            placeholder={tr("searchPlaceholder")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        {labels && labels.length > 0 && (
          <div className="mb-4 flex items-center gap-2 overflow-x-auto pb-1">
            {pinnedGroups.map((g) => {
              const on = active.has(g.id);
              return (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => toggleGroup(g.id)}
                  aria-pressed={on}
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[0.7rem] font-semibold tracking-[0.06em] transition ${
                    on
                      ? "bg-ink text-paper"
                      : "bg-surface text-muted hover:text-ink"
                  }`}
                >
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ background: on ? "var(--paper)" : g.color }}
                  />
                  {g.name}
                  <span className="tabular-nums opacity-75">
                    {counts.get(g.id) ?? 0}
                  </span>
                </button>
              );
            })}

            <button
              type="button"
              onClick={() => setOnlyFavorites((on) => !on)}
              aria-pressed={favoritesOnly}
              disabled={favoriteCount === 0 && !onlyFavorites}
              className={`inline-flex shrink-0 items-center gap-1 rounded-full px-3.5 py-1.5 text-[0.7rem] font-semibold tracking-[0.06em] transition disabled:opacity-45 ${
                favoritesOnly
                  ? "bg-cocoa text-paper"
                  : "bg-surface text-muted hover:text-ink"
              }`}
            >
              <StarIcon filled />
              {tr("favorites")}
              <span className="tabular-nums opacity-75">{favoriteCount}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowFilters((v) => !v)}
              aria-expanded={showFilters}
              className={`inline-flex shrink-0 items-center gap-1 rounded-full px-3.5 py-1.5 text-[0.7rem] font-semibold tracking-[0.06em] transition ${
                showFilters || extraFilterCount > 0
                  ? "bg-cocoa text-paper"
                  : "bg-surface text-muted hover:text-ink"
              }`}
            >
              {tr("filters")}
              {extraFilterCount > 0 && (
                <span className="tabular-nums">({extraFilterCount})</span>
              )}
              <span aria-hidden="true">{showFilters ? "▴" : "▾"}</span>
            </button>
          </div>
        )}

        {showFilters && (
          <div className="mb-5 flex flex-col gap-3 rounded-2xl bg-surface p-4">
            <div className="flex flex-wrap items-center gap-2">
              {methods.length > 0 && (
                <span
                  className={`relative inline-flex h-7 items-center gap-1 rounded-full px-3 text-xs font-semibold transition ${
                    method
                      ? "bg-ink text-paper"
                      : "bg-card text-muted"
                  }`}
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
              {labels && labels.length > 0 &&
                (
                  [
                    ["peak", tr("drinkingNow"), readyCounts.peak],
                    ["resting", tr("resting"), readyCounts.resting],
                    ["past", tr("pastPeak"), readyCounts.past],
                  ] as const
                ).map(([key, text, count]) => {
                  const on = ready === key;
                  return (
                    <button
                      key={key}
                      onClick={() => setReady(on ? "all" : key)}
                      aria-pressed={on}
                      className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                        on
                          ? "bg-ink text-paper"
                          : "bg-card text-muted hover:text-ink"
                      }`}
                    >
                      {text} <span className="tabular-nums opacity-75">{count}</span>
                    </button>
                  );
                })}
              {restockingCount > 0 && (
                <button
                  type="button"
                  onClick={() => setOnlyRestocking((on) => !on)}
                  aria-pressed={restockingOnly}
                  className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold transition ${
                    restockingOnly
                      ? "bg-cocoa text-paper"
                      : "bg-card text-muted hover:text-ink"
                  }`}
                >
                  <TruckIcon />
                  {tr("restocking")} <span className="tabular-nums opacity-75">{restockingCount}</span>
                </button>
              )}
              {!isAllActive && (
                <button
                  type="button"
                  className="btn btn-ghost ml-auto text-xs"
                  onClick={() => {
                    saveGroups([]);
                    setReady("all");
                    setOnlyFavorites(false);
                    setOnlyRestocking(false);
                    setMethod("");
                  }}
                >
                  {tr("clearFilter")}
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-x-5 gap-y-3 border-t border-almond/25 pt-3">
              {groups.map((g) => (
                <GroupChip
                  key={g.id}
                  name={g.name}
                  color={g.color}
                  count={counts.get(g.id) ?? 0}
                  on={active.has(g.id)}
                  pinned={isGroupPinned(g)}
                  pinLabel={isGroupPinned(g) ? tr("unpinFromBar") : tr("pinToBar")}
                  onToggle={() => toggleGroup(g.id)}
                  onPin={() => togglePinGroup(g)}
                  onRename={() => renameGroup(g)}
                  onDelete={() => removeGroup(g)}
                />
              ))}
              <button
                type="button"
                className="btn btn-ghost text-xs"
                onClick={addGroup}
                disabled={busy}
              >
                {tr("newGroup")}
              </button>
            </div>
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
          <div className="flex flex-col gap-3">
            {filtered.map((label) => {
              const rest = restStatus(label);
              const restMeta =
                rest.status === "unknown" ? null : REST_STATUS_META[rest.status];
              const named = label.brews.filter((b) => b.name.trim());
              const cardGroup = groups.find((x) => x.id === groupOf(label));
              const roastPalette = ROAST_PALETTES[label.roastLevel] ?? ROAST_PALETTES[3];
              const roastInfo = ROAST_LEVELS[label.roastLevel] ?? ROAST_LEVELS[3];
              const factsLine = [
                label.variety.trim(),
                processText(label),
                label.origin.trim(),
                label.altitude.trim(),
              ]
                .filter(Boolean)
                .join(" · ");
              const win = restWindow(label);
              const peakRange =
                label.roastDate && label.showRest
                  ? formatDateRange(
                      addDays(label.roastDate, win.from),
                      addDays(label.roastDate, win.to),
                    )
                  : "";
              const dateMeta = [
                roastInfo.name,
                label.roastDate ? formatDate(label.roastDate) : "",
                peakRange ? `Peak ${peakRange}` : "",
                label.netWeight ? formatWeight(label.netWeight) : "",
              ]
                .filter(Boolean)
                .join(" · ");

              return (
                <article
                  key={label.id}
                  className="relative flex flex-col justify-between gap-2.5 rounded-2xl border border-almond/20 bg-surface/85 p-3.5 transition hover:border-almond/45"
                >
                  {/* Top horizontal band: Square photo + badges (left) & core specs (right) */}
                  <div className="flex items-start gap-3">
                    <div className="flex w-[76px] shrink-0 flex-col items-center gap-1.5 sm:w-[88px]">
                      <Link
                        href={`/b/${label.id}`}
                        prefetch={false}
                        aria-label={`Open ${labelTitle(label)}`}
                        className="relative flex h-[76px] w-[76px] items-center justify-center overflow-hidden rounded-xl bg-paper sm:h-[88px] sm:w-[88px]"
                      >
                        {label.photo ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={label.photo}
                            alt={labelTitle(label)}
                            loading="lazy"
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div
                            className="flex h-full w-full flex-col items-center justify-center gap-1 px-1.5 text-center"
                            style={{ background: roastPalette.paper }}
                          >
                            <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
                              <g transform="rotate(-32 12 12)">
                                <ellipse
                                  cx="12"
                                  cy="12"
                                  rx="6.6"
                                  ry="9.8"
                                  fill={roastPalette.bean}
                                />
                                <path
                                  d="M12 3.2c-3 4.2-3 13.4 0 17.6"
                                  fill="none"
                                  stroke={roastPalette.paper}
                                  strokeWidth="1.6"
                                  strokeLinecap="round"
                                />
                              </g>
                            </svg>
                            <span
                              className="text-[0.52rem] font-semibold uppercase tracking-[0.1em]"
                              style={{ color: roastPalette.muted }}
                            >
                              {roastInfo.name}
                            </span>
                          </div>
                        )}
                      </Link>

                      {(cardGroup || restMeta || label.restocking) && (
                        <div className="flex w-full flex-col gap-1">
                          {label.restocking && (
                            <span
                              className="inline-flex w-full items-center justify-center gap-1 rounded-full bg-cocoa px-1.5 py-0.5 text-center text-[0.55rem] font-semibold text-paper"
                              title={tr("restockingHint")}
                            >
                              <TruckIcon />
                              <span className="truncate">{tr("restocking")}</span>
                            </span>
                          )}
                          {cardGroup && !(label.restocking && isInStockGroup(cardGroup)) && (
                            <span
                              className="inline-flex w-full items-center justify-center gap-1 rounded-full bg-paper px-1.5 py-0.5 text-center text-[0.55rem] font-semibold text-ink/85"
                              title={cardGroup.name}
                            >
                              <span
                                className="h-1.5 w-1.5 shrink-0 rounded-full"
                                style={{ background: cardGroup.color }}
                              />
                              <span className="truncate">{cardGroup.name}</span>
                            </span>
                          )}
                          {restMeta && (
                            <span
                              className="inline-flex w-full items-center justify-center rounded-full px-1.5 py-0.5 text-center text-[0.55rem] font-semibold uppercase tracking-[0.04em] text-paper"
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
                        </div>
                      )}
                    </div>

                    <Link
                      href={`/b/${label.id}`}
                      prefetch={false}
                      className="min-w-0 flex-1 pr-7 text-left"
                    >
                      {label.roaster.trim() && (
                        <p className="text-[0.64rem] font-semibold uppercase tracking-[0.12em] text-muted">
                          {label.roaster.trim()}
                        </p>
                      )}
                      <h3 className="mt-0.5 break-words font-serif text-[1.15rem] leading-snug font-semibold text-ink sm:text-[1.25rem]">
                        {labelTitle(label)}
                      </h3>
                      {factsLine && (
                        <p className="mt-1 break-words text-xs leading-snug text-ink/85">
                          {factsLine}
                        </p>
                      )}
                      {dateMeta && (
                        <p className="mt-1 break-words text-[0.7rem] leading-snug text-muted">
                          {dateMeta}
                        </p>
                      )}
                    </Link>
                  </div>

                  {/* Full-width bottom strip: all tasting notes + brew methods, keeping card rectangular */}
                  {(label.tastingNotes.length > 0 || named.length > 0) && (
                    <div className="flex flex-col gap-1.5 border-t border-almond/20 pt-2 pr-7">
                      {label.tastingNotes.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {label.tastingNotes.map((note, idx) => (
                            <span
                              key={`${note}-${idx}`}
                              className="inline-flex items-center gap-1 rounded-full bg-paper/90 px-2 py-0.5 text-[0.66rem] leading-tight text-ink/85"
                            >
                              <span
                                className="h-1.5 w-1.5 shrink-0 rounded-full"
                                style={{ background: flavorColor(note) }}
                              />
                              {note}
                            </span>
                          ))}
                        </div>
                      )}
                      {named.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {named.map((b) => (
                            <Link
                              key={b.id}
                              href={`/b/${label.id}?brew=${b.id}`}
                              prefetch={false}
                              className="rounded-full border border-almond/40 bg-paper px-2.5 py-0.5 text-[0.66rem] font-semibold text-muted transition hover:border-ink hover:text-ink"
                            >
                              {b.name.trim()}
                            </Link>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Star at top-right corner, borderless */}
                  <button
                    type="button"
                    title={label.favorite ? tr("removeFavorite") : tr("addFavorite")}
                    aria-label={`${
                      label.favorite ? tr("removeFavorite") : tr("addFavorite")
                    }: ${labelTitle(label)}`}
                    aria-pressed={label.favorite}
                    className={`absolute right-1.5 top-1.5 z-10 ${CORNER_BTN_CLS}`}
                    style={label.favorite ? { color: STAR_ON } : undefined}
                    onClick={() => toggleFavorite(label)}
                  >
                    <StarIcon filled={label.favorite} />
                  </button>

                  {/* Three dots at bottom-right corner, borderless */}
                  <button
                    type="button"
                    title={tr("moreActions")}
                    aria-label={`${tr("moreActions")}: ${labelTitle(label)}`}
                    className={`absolute right-1.5 bottom-1.5 z-10 ${CORNER_BTN_CLS}`}
                    style={cardGroup ? { color: cardGroup.color } : undefined}
                    onClick={(e) => {
                      const r = e.currentTarget.getBoundingClientRect();
                      const y = Math.min(r.bottom + 6, window.innerHeight - 260);
                      setMenu({ label, mode: "actions", x: r.right, y: Math.max(12, y) });
                    }}
                  >
                    <MoreIcon />
                  </button>
                </article>
              );
            })}
          </div>
        )}

        {/* Tucked at the foot of the page — needed, but not every day. */}
        {labels && (
          <footer className="mt-10 border-t border-line pt-4 text-xs text-muted">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <StorageBadge mode={mode} tr={tr} />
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
            {menu.mode === "actions" ? (
              <>
                <Link
                  href={`/editor/${menu.label.id}`}
                  prefetch={false}
                  role="menuitem"
                  onClick={() => setMenu(null)}
                  className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs font-medium text-ink transition hover:bg-brand-soft"
                >
                  <PencilIcon />
                  <span>{tr("edit")}</span>
                </Link>
                <Link
                  href={`/print/${menu.label.id}`}
                  prefetch={false}
                  role="menuitem"
                  onClick={() => setMenu(null)}
                  className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs font-medium text-ink transition hover:bg-brand-soft"
                >
                  <PrinterIcon />
                  <span>{tr("printStickers")}</span>
                </Link>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const target = menu.label;
                    setMenu(null);
                    setViewing(target);
                  }}
                  className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs font-medium text-ink transition hover:bg-brand-soft"
                >
                  <span className="w-[15px] text-center" aria-hidden="true">🔍</span>
                  <span>{tr("viewSticker")}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const target = menu.label;
                    setMenu(null);
                    void toggleRestocking(target);
                  }}
                  className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs font-medium text-ink transition hover:bg-brand-soft"
                >
                  <TruckIcon />
                  <span>
                    {menu.label.restocking ? tr("clearRestocking") : tr("markRestocking")}
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => setMenu({ ...menu, mode: "group" })}
                  className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs font-medium text-ink transition hover:bg-brand-soft"
                >
                  <TagIcon />
                  <span className="flex-1 truncate">{tr("moveToGroup")}</span>
                  <span className="text-muted">›</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={busy}
                  onClick={() => {
                    const target = menu.label;
                    setMenu(null);
                    void duplicate(target);
                  }}
                  className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs font-medium text-ink transition hover:bg-brand-soft disabled:opacity-50"
                >
                  <CopyIcon />
                  <span>{tr("duplicate")}</span>
                </button>
                <div className="my-1 border-t border-line" />
                <button
                  type="button"
                  role="menuitem"
                  disabled={busy}
                  onClick={() => {
                    const target = menu.label;
                    setMenu(null);
                    void remove(target);
                  }}
                  className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-xs font-medium transition hover:bg-brand-soft disabled:opacity-50"
                  style={{ color: "var(--danger)" }}
                >
                  <TrashIcon />
                  <span>{tr("del")}</span>
                </button>
              </>
            ) : (
              <>
                <p className="truncate px-3 py-1.5 text-xs text-muted">
                  {tr("moveToGroup")}
                </p>
                {!inStockGroupId && (
                  <GroupOption
                    name={tr("noGroup")}
                    color="#8b7a68"
                    on={!menu.label.groupId}
                    onSelect={() => moveToGroup(menu.label, "")}
                  />
                )}
                {groups.map((g) => (
                  <GroupOption
                    key={g.id}
                    name={g.name}
                    color={g.color}
                    on={groupOf(menu.label) === g.id}
                    onSelect={() => moveToGroup(menu.label, g.id)}
                  />
                ))}
                {groups.length === 0 && (
                  <p className="px-3 py-2 text-xs text-muted">
                    No groups yet — create one with <b className="text-ink">+ Group</b>.
                  </p>
                )}
              </>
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

      {/* Signature MOYA-style Espresso bottom navigation bar */}
      <nav
        aria-label="Primary"
        className="fixed inset-x-0 bottom-0 z-30 border-t border-cocoa/60 bg-ink text-paper shadow-[0_-6px_24px_rgb(44_27_14/0.18)]"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        <div className="mx-auto grid max-w-lg grid-cols-4 items-center px-2 py-2">
          <button
            type="button"
            onClick={() => {
              setReady("all");
              setOnlyFavorites(false);
              saveGroups([]);
              setMethod("");
              setQuery("");
              window.scrollTo({ top: 0, behavior: "smooth" });
            }}
            className={`flex flex-col items-center gap-1 py-1 transition ${
              isAllActive ? "text-paper" : "text-almond hover:text-paper"
            }`}
          >
            <HomeNavIcon />
            <span className="text-[0.58rem] font-semibold uppercase tracking-[0.14em]">
              {tr("navHome")}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setReady(ready === "peak" ? "all" : "peak");
              window.scrollTo({ top: 0, behavior: "smooth" });
            }}
            className={`flex flex-col items-center gap-1 py-1 transition ${
              ready === "peak" ? "text-paper" : "text-almond hover:text-paper"
            }`}
          >
            <CupNavIcon />
            <span className="text-[0.58rem] font-semibold uppercase tracking-[0.14em]">
              {tr("navReady")}
            </span>
          </button>

          <ScanLabel
            onUse={createFromScan}
            busy={busy}
            renderTrigger={(open, working) => (
              <button
                type="button"
                disabled={busy || working}
                onClick={open}
                className="flex flex-col items-center gap-1 py-1 text-almond transition hover:text-paper disabled:opacity-50"
              >
                <ScanNavIcon />
                <span className="text-[0.58rem] font-semibold uppercase tracking-[0.14em]">
                  {tr("navScan")}
                </span>
              </button>
            )}
          />

          <button
            type="button"
            disabled={busy}
            onClick={createNew}
            className="flex flex-col items-center gap-1 py-1 text-almond transition hover:text-paper disabled:opacity-50"
          >
            <PlusNavIcon />
            <span className="text-[0.58rem] font-semibold uppercase tracking-[0.14em]">
              {tr("navNew")}
            </span>
          </button>
        </div>
      </nav>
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
  pinned,
  pinLabel,
  onToggle,
  onPin,
  onRename,
  onDelete,
}: {
  name: string;
  color: string;
  count: number;
  on: boolean;
  pinned?: boolean;
  pinLabel?: string;
  onToggle: () => void;
  onPin?: () => void;
  onRename?: () => void;
  onDelete?: () => void;
}) {
  return (
    <span className="group/chip relative inline-flex items-center">
      <button
        type="button"
        onClick={onToggle}
        aria-pressed={on}
        title={`${name} — ${count} label${count === 1 ? "" : "s"}`}
        className={`inline-flex items-center gap-2 border px-3 py-1 text-xs font-semibold transition ${
          onPin ? "rounded-l-full border-r-0" : "rounded-full"
        }`}
        style={{
          background: on ? color : "var(--card)",
          borderColor: on ? color : "var(--line)",
          color: on ? "#fff" : "var(--muted)",
        }}
      >
        <span
          className="h-2 w-2 rounded-full border"
          style={{
            background: on ? "rgb(255 255 255 / 0.9)" : color,
            borderColor: on ? "rgb(255 255 255 / 0.9)" : color,
          }}
        />
        {name}
        <span
          className="rounded-full px-1.5 text-[0.68rem] tabular-nums"
          style={{
            background: on ? "rgb(255 255 255 / 0.22)" : "var(--brand-soft)",
            color: on ? "#fff" : "var(--muted)",
          }}
        >
          {count}
        </span>
      </button>
      {onPin && (
        <button
          type="button"
          onClick={onPin}
          aria-pressed={pinned}
          aria-label={`${pinLabel ?? "Pin"} ${name}`}
          title={pinLabel}
          className="inline-flex h-full items-center rounded-r-full border px-2 py-1 text-[0.68rem] transition"
          style={{
            background: pinned ? "var(--ink)" : "var(--card)",
            borderColor: pinned ? "var(--ink)" : "var(--line)",
            color: pinned ? "var(--paper)" : "var(--almond)",
          }}
        >
          ★
        </button>
      )}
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

const CORNER_BTN_CLS =
  "flex h-8 w-8 items-center justify-center rounded-full text-muted transition hover:bg-brand-soft/60 hover:text-ink disabled:opacity-40";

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

function MenuLinesIcon() {
  return (
    <Svg>
      <path d="M4 7h16M4 12h12M4 17h16" />
    </Svg>
  );
}

function HomeNavIcon() {
  return (
    <Svg>
      <path d="M3 10.5 12 3l9 7.5" />
      <path d="M5.5 9.5V20h13V9.5" />
    </Svg>
  );
}

function CupNavIcon() {
  return (
    <Svg>
      <path d="M4 9h12v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5V9Z" />
      <path d="M16 10h2a2.5 2.5 0 0 1 0 5h-2" />
      <path d="M7.5 4.5c0 1.2 1 1.5 1 2.5M11.5 4.5c0 1.2 1 1.5 1 2.5" />
    </Svg>
  );
}

function ScanNavIcon() {
  return (
    <Svg>
      <path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3" />
      <path d="M7 12h10" />
    </Svg>
  );
}

function PlusNavIcon() {
  return (
    <Svg>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 8.5v7M8.5 12h7" />
    </Svg>
  );
}

function TruckIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0"
    >
      <path d="M1 7h3M2 11h2" />
      <path d="M5 6h10v9H5z" />
      <path d="M15 9h3.5l2.5 3v3h-6V9z" />
      <circle cx="8.5" cy="17" r="1.8" />
      <circle cx="17.5" cy="17" r="1.8" />
    </svg>
  );
}

function MoreIcon() {
  return (
    <Svg>
      <circle cx="12" cy="5" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
      <circle cx="12" cy="19" r="1.5" fill="currentColor" stroke="none" />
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
