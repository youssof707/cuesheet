// Everything the user can do to a set, as plain functions over the store.

import { emptyDoc, firstBarBeat, LANES, SAMPLE_RATE, trackBeats, type Clip, type ExportClip, type PlannerDoc, type PlannerTrack, type SetView, type TempoBlock } from "@shared/planner";
import { fitFades } from "@shared/fades";
import { groupName, moveToLane, parseSnippet, pasteSnippet, snippetOf, type ClipGroup, type Snippet } from "@shared/clipboard";
import { blocksToPoints } from "@shared/tempo";
import { stopEditPreview } from "./editPlayer";
import { editTakeGrids, openTrackEditWith } from "./trackEdit";
import { engine } from "./engine";
import { forgetMedia, mediaFor, workingCount } from "./media";
import { errorText, newId, store, toast, withPending, type ImportItem, type State } from "./store";

export const MIN_CLIP_BEATS = 0.05;
export const MIN_PX_PER_BEAT = 0.05;
export const MAX_PX_PER_BEAT = 400;

export function validBpm(v: number): boolean {
	return Number.isFinite(v) && v >= 20 && v <= 400;
}

export function parseBpm(text: string): number | null {
	const v = Number(text.trim().replace(",", "."));
	return validBpm(v) ? Math.round(v * 1000) / 1000 : null;
}

// Project and tempo-point BPMs are whole numbers.
export function parseWholeBpm(text: string): number | null {
	const v = Number(text.trim().replace(",", "."));
	return validBpm(v) ? Math.round(v) : null;
}

export function contentBeats(doc: PlannerDoc): number {
	let end = 0;
	for (const c of doc.clips) end = Math.max(end, c.startBeat + c.lengthBeat);
	for (const t of doc.tempos) end = Math.max(end, t.startBeat + t.lengthBeat);
	return end;
}

// ---- import -------------------------------------------------------------------------

// Tracks Rekordbox has analysed come with their BPM and bar line and go straight onto the
// timeline; anything else asks for its BPM first.
export async function importPaths(paths: string[], lane: number, beat: number | null): Promise<void> {
	let first = true;
	for (const p of paths) {
		try {
			const at = first ? beat : null;
			if (store.get().doc.tracks.some((t) => t.sourcePath === p)) {
				// Already in the set. Rekordbox still has the last word on the grid, so a grid
				// corrected there since is picked up; clips already placed are left alone.
				const grid = await window.api.rekordbox(p);
				const known = store.get().doc.tracks.filter((t) => t.sourcePath === p);
				if (known.length === 0) continue; // the set was replaced while we looked
				const sameBpm = grid ? known.find((t) => Math.abs(t.bpm - grid.bpm) < 1e-6) : undefined;
				let track: PlannerTrack;
				if (!grid) track = known.find((t) => t.downbeatSec !== undefined) ?? known[0];
				else if (sameBpm) track = sameBpm.downbeatSec === grid.downbeatSec ? sameBpm : { ...sameBpm, downbeatSec: grid.downbeatSec };
				else track = { ...known[0], id: newId("t"), bpm: grid.bpm, downbeatSec: grid.downbeatSec };
				enqueue({ track, lane, beat: at });
			} else {
				const probe = await window.api.probe(p);
				const grid = probe.rekordbox;
				if (grid) enqueue({ track: { id: newId("t"), sourcePath: probe.path, name: probe.name, bpm: grid.bpm, durationSec: probe.durationSec, downbeatSec: grid.downbeatSec }, lane, beat: at });
				else enqueue({ probe, lane, beat: at });
			}
			first = false;
		} catch (e) {
			toast(`${p.split("/").pop()}: ${errorText(e)}`);
		}
	}
}

// Opens an audio file in the track editor without adding it to the set. Its grid comes from
// the set if it is in it already, then from Rekordbox or an exported edit's own tag; only a
// file with none of those asks for its BPM.
export async function openFileInEditor(p: string): Promise<void> {
	try {
		const known = store.get().doc.tracks.filter((t) => t.sourcePath === p);
		if (known.length > 0) {
			openTrackEditWith(known.find((t) => t.downbeatSec !== undefined) ?? known[0]);
			return;
		}
		const probe = await window.api.probe(p);
		const grid = probe.rekordbox;
		if (grid) openTrackEditWith({ id: newId("t"), sourcePath: probe.path, name: probe.name, bpm: grid.bpm, durationSec: probe.durationSec, downbeatSec: grid.downbeatSec });
		else enqueue({ probe, lane: 0, beat: null, edit: true });
	} catch (e) {
		toast(`${p.split("/").pop()}: ${errorText(e)}`);
	}
}

// Files land in the order they were dropped: one that is waiting for its BPM holds back
// the ones behind it, which then follow on from where it ends up.
function enqueue(item: ImportItem): void {
	store.set({ importQueue: [...store.get().importQueue, item] });
	placeReady();
}

function placeReady(): void {
	for (;;) {
		const [head, ...rest] = store.get().importQueue;
		if (!head || !("track" in head)) return;
		store.set({ importQueue: rest });
		if (head.edit) openTrackEditWith(head.track);
		else placeTrack(head.track, head.lane, head.beat);
	}
}

function placeTrack(track: PlannerTrack, lane: number, beat: number | null): void {
	const s = store.get();
	const total = trackBeats(track);
	let startBeat = Math.max(0, beat ?? s.lastPlacedEnd);
	let offsetBeat = 0;
	const bar = firstBarBeat(track);
	if (bar !== null) {
		// The track's first bar line goes on the drop point, so the clip starts there and the
		// lead-in before it stays hidden behind the clip's left edge. Queued up behind another
		// clip, the drop point is the next bar line.
		if (beat === null) startBeat = Math.ceil(startBeat / 4 - 1e-6) * 4;
		if (bar < 0) startBeat -= bar; // the bar line is a hair before the first sample
		else if (bar < total - MIN_CLIP_BEATS) offsetBeat = bar;
	}
	const clip: Clip = { id: newId("c"), trackId: track.id, lane: Math.min(LANES - 1, Math.max(0, lane)), startBeat, offsetBeat, lengthBeat: total - offsetBeat };
	const tracks = s.doc.tracks.some((t) => t.id === track.id) ? s.doc.tracks.map((t) => (t.id === track.id ? track : t)) : [...s.doc.tracks, track];
	const isNewFile = !s.doc.tracks.some((t) => t.sourcePath === track.sourcePath);
	store.commit({ ...s.doc, tracks, clips: [...s.doc.clips, clip] });
	if (isNewFile) addToRekordbox(track.sourcePath);
	store.set({ lastPlacedEnd: startBeat + clip.lengthBeat, selection: [clip.id] });
}

// A file put in the set goes into Rekordbox's collection too, when Rekordbox does not have it.
export function addToRekordbox(path: string): void {
	window.api.addToRekordbox([path]).catch((e) => toast(`${path.split("/").pop()}: ${errorText(e)}`));
}

export function confirmImport(bpm: number): void {
	const [item, ...rest] = store.get().importQueue;
	if (!item || !("probe" in item)) return;
	store.set({ importQueue: rest });
	const track: PlannerTrack = { id: newId("t"), sourcePath: item.probe.path, name: item.probe.name, bpm, durationSec: item.probe.durationSec };
	if (item.edit) openTrackEditWith(track);
	else placeTrack(track, item.lane, item.beat);
	placeReady();
}

export function skipImport(): void {
	const [item, next, ...rest] = store.get().importQueue;
	if (!item) return;
	// The file after a skipped one takes over its place.
	store.set({ importQueue: next ? [next.beat === null ? { ...next, beat: item.beat } : next, ...rest] : [] });
	placeReady();
}

// ---- Rekordbox cue points -------------------------------------------------------------

const cuesAsked = new Set<string>();
let cueWork: Promise<void> = Promise.resolve();

// The files whose cue points are shown: the set's tracks and the one open in the track editor.
function cuePaths(): Set<string> {
	const s = store.get();
	const paths = new Set(s.doc.tracks.map((t) => t.sourcePath));
	for (const t of s.trackEdit?.tracks ?? []) paths.add(t.sourcePath);
	return paths;
}

// Looks up the cue points of the set's tracks, one file at a time: files not asked about
// yet, or every file when `again` (Rekordbox may have been used since).
export function refreshCues(again: boolean): void {
	const paths = [...cuePaths()].filter((p) => again || !cuesAsked.has(p));
	for (const p of paths) {
		cuesAsked.add(p);
		cueWork = cueWork.then(async () => {
			if (!cuePaths().has(p)) {
				cuesAsked.delete(p); // no longer in the set
				return;
			}
			try {
				const { cues: read, canEdit } = await window.api.cues(p);
				const cues = withPending(p, read);
				const s = store.get();
				if (JSON.stringify(s.cues[p] ?? []) !== JSON.stringify(cues) || (s.cueEdit[p] ?? false) !== canEdit) store.set({ cues: { ...s.cues, [p]: cues }, cueEdit: { ...s.cueEdit, [p]: canEdit } });
			} catch {
				cuesAsked.delete(p); // asked again next time round
			}
		});
	}
}

// Keeps cue points current: new tracks are looked up as they arrive, and all of them again
// whenever the window comes back to the front.
export function watchCues(): void {
	let tracks = store.get().doc.tracks;
	let edited = store.get().trackEdit?.tracks;
	store.subscribe(() => {
		const now = store.get().doc.tracks;
		const open = store.get().trackEdit?.tracks;
		if (now === tracks && open === edited) return;
		tracks = now;
		edited = open;
		refreshCues(false);
	});
	window.addEventListener("focus", () => refreshCues(true));
	refreshCues(false);
}

export async function importViaDialog(): Promise<void> {
	const paths = await window.api.chooseAudio();
	if (paths.length === 0) return;
	const s = store.get();
	const lane = s.selection.length ? (s.doc.clips.find((c) => c.id === s.selection[0])?.lane ?? 0) : 0;
	await importPaths(paths, lane, s.playheadBeat);
}

// ---- clip edits ---------------------------------------------------------------------

export function deleteSelection(): void {
	const s = store.get();
	if (s.selection.length === 0) return;
	const sel = new Set(s.selection);
	store.commit({ ...s.doc, clips: s.doc.clips.filter((c) => !sel.has(c.id)), tempos: s.doc.tempos.filter((t) => !sel.has(t.id)) });
}

// Tracks stay in the document after their last clip is deleted so undo can bring the
// clip back; they are left out of saved files when nothing uses them.

export function compactDoc(doc: PlannerDoc): PlannerDoc {
	const used = new Set(doc.clips.map((c) => c.trackId));
	return { ...doc, tracks: doc.tracks.filter((t) => used.has(t.id)) };
}

// The point in a track that "Align to grid" puts on a bar line, in the track's own beats:
// its first Rekordbox bar line, or without a grid its first cue or memory cue.
export function alignPoint(track: PlannerTrack): number | null {
	const bar = firstBarBeat(track);
	if (bar !== null) return bar;
	const cues = store.get().cues[track.sourcePath];
	if (!cues?.length) return null;
	return (Math.min(...cues.map((c) => c.sec)) * track.bpm) / 60;
}

// Moves each selected clip so its alignment point (see alignPoint) sits on the nearest bar
// line of the set's grid.
export function alignSelectionToGrid(): void {
	const s = store.get();
	const sel = new Set(s.selection);
	let changed = false;
	const clips = s.doc.clips.map((c) => {
		if (!sel.has(c.id)) return c;
		const track = s.doc.tracks.find((t) => t.id === c.trackId);
		const bar = track ? alignPoint(track) : null;
		if (bar === null) return c;
		const anchor = c.startBeat - c.offsetBeat + bar;
		let target = Math.round(anchor / 4) * 4;
		const shift = (t: number): number => t - anchor;
		if (c.startBeat + shift(target) < -1e-9) target = Math.ceil((anchor - c.startBeat) / 4 - 1e-9) * 4;
		const d = shift(target);
		if (Math.abs(d) < 1e-9) return c;
		changed = true;
		return { ...c, startBeat: c.startBeat + d };
	});
	if (changed) store.commit({ ...s.doc, clips });
}

// Below this zoom the beat lines are hidden, so moves go by whole bars.
export const BEAT_GRID_MIN_PX = 9;

// The step that moves snap to at the current zoom: a beat, or a bar when zoomed out.
export function gridStepBeats(): number {
	return store.get().pxPerBeat < BEAT_GRID_MIN_PX ? 4 : 1;
}

// ⇧← ⇧→: moves the selected clips and tempo changes one step left or right. A move that
// would push anything before the start of the set does nothing.
export function nudgeSelection(dir: -1 | 1): void {
	const s = store.get();
	const sel = new Set(s.selection);
	const clips = s.doc.clips.filter((c) => sel.has(c.id));
	const tempos = s.doc.tempos.filter((t) => sel.has(t.id));
	if (clips.length + tempos.length === 0) return;
	const d = dir * gridStepBeats();
	const minStart = Math.min(...clips.map((c) => c.startBeat), ...tempos.map((t) => t.startBeat));
	if (minStart + d < -1e-9) return;
	store.commit({
		...s.doc,
		clips: s.doc.clips.map((c) => (sel.has(c.id) ? { ...c, startBeat: c.startBeat + d } : c)),
		tempos: s.doc.tempos.map((t) => (sel.has(t.id) ? { ...t, startBeat: t.startBeat + d } : t)),
	});
}

// ← →: moves the playhead 4 bars back or forward (never before the start).
export function jumpBars(dir: -1 | 1): void {
	const s = store.get();
	const from = s.playing ? engine.positionBeat() : s.playheadBeat;
	engine.seek(from + dir * 16);
}

// ⌘↑ ⌘↓ (or ⇧↑ ⇧↓): moves the selected clips one lane up or down (overlap is fine). If any selected clip
// is already in the top or bottom lane, nothing moves.
export function moveSelectionLanes(dir: -1 | 1): void {
	const s = store.get();
	const sel = new Set(s.selection);
	const clips = s.doc.clips.filter((c) => sel.has(c.id));
	if (clips.length === 0) return;
	if (clips.some((c) => c.lane + dir < 0 || c.lane + dir > LANES - 1)) return;
	store.commit({ ...s.doc, clips: s.doc.clips.map((c) => (sel.has(c.id) ? { ...c, lane: c.lane + dir } : c)) });
}

export function duplicateSelection(): void {
	const s = store.get();
	const sel = s.doc.clips.filter((c) => s.selection.includes(c.id));
	const selT = s.doc.tempos.filter((t) => s.selection.includes(t.id));
	const all = [...sel, ...selT];
	if (all.length === 0) return;
	// Copies land right after the selection, keeping its internal spacing.
	const start = Math.min(...all.map((c) => c.startBeat));
	const end = Math.max(...all.map((c) => c.startBeat + c.lengthBeat));
	const copies = sel.map((c) => ({ ...c, id: newId("c"), startBeat: c.startBeat + (end - start) }));
	const copiesT = selT.map((t) => ({ ...t, id: newId("b"), startBeat: t.startBeat + (end - start) }));
	store.commit({ ...s.doc, clips: [...s.doc.clips, ...copies], tempos: [...s.doc.tempos, ...copiesT] });
	store.set({ selection: [...copies, ...copiesT].map((c) => c.id) });
}

// The selected clips and tempo changes as clipboard text; null with nothing selected.
export function copySelection(): string | null {
	const s = store.get();
	const snip = snippetOf(s.doc, s.selection);
	return snip ? JSON.stringify(snip) : null;
}

// How many clips are selected: two or more can be kept as a group.
export function selectedClipCount(): number {
	const s = store.get();
	const ids = new Set(s.selection);
	return s.doc.clips.filter((c) => ids.has(c.id)).length;
}

// Keeps the selected clips (and tempo changes) as a group, arranged as they are, in the same
// form a copy takes. It is named after its tracks; the same arrangement is only kept once.
export function groupSelection(): void {
	if (selectedClipCount() < 2) return;
	const snip = snippetOf(store.get().doc, store.get().selection);
	if (!snip) return;
	window.api.createGroup(snip, groupName(snip)).then(
		(r) => {
			if (r.created) keepGroup(r.group);
			toast(r.created ? `Created group "${r.group.name}"` : `Group "${r.group.name}" already exists`, "info", r.group);
		},
		(e) => toast(`Could not make the group: ${errorText(e)}`),
	);
}

// Renames a kept group from its toast, which then shows the new name.
export function renameGroup(id: string, name: string): void {
	window.api.renameGroup(id, name).then(
		(g) => {
			keepGroup(g);
			if (store.get().toastGroup?.id === g.id) toast(`Renamed group to "${g.name}"`, "info", g);
		},
		(e) => toast(`Could not rename the group: ${errorText(e)}`),
	);
}

// The kept groups, read for the sidebar.
export function loadGroups(): void {
	window.api.listGroups().then(
		(groups) => store.set({ groups }),
		(e) => toast(`Could not read the groups: ${errorText(e)}`),
	);
}

// A group made or renamed, put into the sidebar's list (once it has been read).
function keepGroup(g: ClipGroup): void {
	const { groups } = store.get();
	if (!groups) return;
	store.set({ groups: groups.some((x) => x.id === g.id) ? groups.map((x) => (x.id === g.id ? g : x)) : [...groups, g] });
}

export function deleteGroup(id: string): void {
	const { groups, toastGroup } = store.get();
	if (groups) store.set({ groups: groups.filter((g) => g.id !== id) });
	if (toastGroup?.id === id) store.set({ toast: null, toastGroup: null });
	window.api.deleteGroup(id).catch((e) => {
		toast(`Could not delete the group: ${errorText(e)}`);
		loadGroups();
	});
}

// Pastes clipboard text at the playhead when it is a copy made by this app (see
// @shared/clipboard), and selects what was pasted. False for any other text.
export function pasteText(text: string): boolean {
	const snip = parseSnippet(text);
	if (!snip) return false;
	placeSnippet(snip);
	return true;
}

// Puts a kept group into the set, as a paste of it would: at the playhead, or where it was
// dropped, with its topmost clip on the lane it was dropped on.
export function placeGroup(g: ClipGroup, drop?: { beat: number; lane: number }): void {
	if (!drop) return placeSnippet(g.snippet);
	const r = pasteSnippet(store.get().doc, moveToLane(g.snippet, drop.lane), drop.beat, newId);
	store.commit(r.doc);
	store.set({ selection: r.ids });
}

function placeSnippet(snip: Snippet): void {
	const at = engine.positionBeat();
	const r = pasteSnippet(store.get().doc, snip, at, newId);
	store.commit(r.doc);
	store.set({ selection: r.ids });
	// The paste is brought into view when the playhead is off screen.
	reveal(at);
}

// Scrolls the timeline to a beat when it is off screen, leaving it a quarter of the way in.
function reveal(beat: number): void {
	const s = store.get();
	const x = beat * s.pxPerBeat - s.scrollX;
	if (x < 0 || x > s.viewportW - 80) store.set({ scrollX: clampScroll(beat * s.pxPerBeat - s.viewportW / 4, s.pxPerBeat) });
}

// The earliest clip in the set of the file at `path` (the top lane first on a tie), if any.
export function firstClipOf(doc: PlannerDoc, path: string): Clip | undefined {
	const ids = new Set(doc.tracks.filter((t) => t.sourcePath === path).map((t) => t.id));
	let first: Clip | undefined;
	for (const c of doc.clips) {
		if (ids.has(c.trackId) && (!first || c.startBeat < first.startBeat || (c.startBeat === first.startBeat && c.lane < first.lane))) first = c;
	}
	return first;
}

// Moves the playhead to where the file at `path` first comes in the set, and shows it.
export function locateTrack(path: string): void {
	const c = firstClipOf(store.get().doc, path);
	if (!c) return;
	engine.seek(c.startBeat);
	reveal(c.startBeat);
}

export function splitAt(beat: number, onlyIds?: string[]): void {
	const s = store.get();
	const pool = onlyIds && onlyIds.length ? new Set(onlyIds) : null;
	const out: Clip[] = [];
	const selection = [...s.selection];
	let changed = false;
	for (const c of s.doc.clips) {
		const cut = beat - c.startBeat;
		if ((pool && !pool.has(c.id)) || cut < MIN_CLIP_BEATS || c.lengthBeat - cut < MIN_CLIP_BEATS) {
			out.push(c);
			continue;
		}
		changed = true;
		// The fade-in stays on the left half and the fade-out on the right half.
		const right = fitFades({ ...c, id: newId("c"), startBeat: beat, offsetBeat: c.offsetBeat + cut, lengthBeat: c.lengthBeat - cut, fadeInBeat: 0 });
		out.push(fitFades({ ...c, lengthBeat: cut, fadeOutBeat: 0 }), right);
		if (selection.includes(c.id)) selection.push(right.id);
	}
	if (!changed) return;
	store.commit({ ...s.doc, clips: out });
	store.set({ selection });
}

// "Mute clip" (`muted`) and "Mute bass" (`lowCut`) for a group of clips: when every one of
// them already has it, it comes off all of them; otherwise all of them get it.
export type ClipFlag = "muted" | "lowCut";

export function flagAllOn(ids: string[], key: ClipFlag): boolean {
	const set = new Set(ids);
	const group = store.get().doc.clips.filter((c) => set.has(c.id));
	return group.length > 0 && group.every((c) => c[key]);
}

export function toggleClipsFlag(clipIds: string[], key: ClipFlag): void {
	const s = store.get();
	const ids = new Set(clipIds);
	if (!s.doc.clips.some((c) => ids.has(c.id))) return;
	const on = !flagAllOn(clipIds, key);
	store.commit({
		...s.doc,
		clips: s.doc.clips.map((c) => {
			if (!ids.has(c.id)) return c;
			const next: Clip = { ...c };
			if (on) next[key] = true;
			else delete next[key];
			return next;
		}),
	});
}

// The clips a menu or shortcut acts on: the selection when `clipId` is part of it (or when no
// clip is given), else that one clip.
export function flagTargets(clipId?: string): string[] {
	const s = store.get();
	if (clipId && !s.selection.includes(clipId)) return [clipId];
	const ids = new Set(s.doc.clips.map((c) => c.id));
	return s.selection.filter((id) => ids.has(id));
}

export function splitAtPlayhead(): void {
	const s = store.get();
	const beat = engine.positionBeat();
	const under = (c: Clip): boolean => beat > c.startBeat && beat < c.startBeat + c.lengthBeat;
	const selected = s.doc.clips.filter((c) => s.selection.includes(c.id) && under(c));
	splitAt(beat, selected.length ? selected.map((c) => c.id) : undefined);
}

export function selectAll(): void {
	const doc = store.get().doc;
	store.set({ selection: [...doc.clips.map((c) => c.id), ...doc.tempos.map((t) => t.id)] });
}

// Correcting a track's BPM keeps each clip on the same stretch of audio and at the same
// place on the timeline; only its length in beats changes.
export function setTrackBpm(trackId: string, bpm: number): void {
	const s = store.get();
	const track = s.doc.tracks.find((t) => t.id === trackId);
	if (!track || track.bpm === bpm) return;
	const k = bpm / track.bpm;
	store.commit({
		...s.doc,
		tracks: s.doc.tracks.map((t) => (t.id === trackId ? { ...t, bpm } : t)),
		clips: s.doc.clips.map((c) => (c.trackId === trackId ? fitFades({ ...c, offsetBeat: c.offsetBeat * k, lengthBeat: c.lengthBeat * k, fadeInBeat: (c.fadeInBeat ?? 0) * k, fadeOutBeat: (c.fadeOutBeat ?? 0) * k }) : c)),
	});
}

// Takes the grids Rekordbox has now for the set's tracks and the track editor's (after the
// library is refreshed, and when a set is opened, so every set gets a grid changed there).
// No clip moves: a new bar line only changes where "Align to grid" puts the clip, and a new
// BPM keeps each clip on the same audio at the same place, as setTrackBpm does. `opened`: the
// set was just opened, so the new grids are not an undo step.
export async function refreshTrackGrids(opened = false): Promise<void> {
	const gen = store.get().setGen;
	const paths = [...new Set([...store.get().doc.tracks, ...(store.get().trackEdit?.tracks ?? [])].map((t) => t.sourcePath))];
	const grids = new Map<string, { bpm: number; downbeatSec: number }>();
	for (const p of paths) {
		try {
			const grid = await window.api.rekordbox(p);
			if (grid) grids.set(p, grid);
		} catch {
			// keeps the grid it has
		}
	}
	if (store.get().setGen !== gen) return;
	editTakeGrids(grids);
	// The match may have moved the file against Rekordbox's clock: the cues are read again.
	refreshCues(true);
	const s = store.get();
	const scale = new Map<string, number>(); // track id → new BPM / old BPM
	let changed = false;
	const tracks = s.doc.tracks.map((t) => {
		const grid = grids.get(t.sourcePath);
		if (!grid) return t;
		const sameBpm = Math.abs(t.bpm - grid.bpm) < 1e-6;
		if (sameBpm && t.downbeatSec === grid.downbeatSec) return t;
		changed = true;
		if (!sameBpm) scale.set(t.id, grid.bpm / t.bpm);
		return { ...t, bpm: sameBpm ? t.bpm : grid.bpm, downbeatSec: grid.downbeatSec };
	});
	if (!changed) return;
	const clips = s.doc.clips.map((c) => {
		const k = scale.get(c.trackId);
		return k === undefined ? c : fitFades({ ...c, offsetBeat: c.offsetBeat * k, lengthBeat: c.lengthBeat * k, fadeInBeat: (c.fadeInBeat ?? 0) * k, fadeOutBeat: (c.fadeOutBeat ?? 0) * k });
	});
	const doc = { ...s.doc, tracks, clips };
	if (opened) store.set({ doc, rev: s.rev + 1 });
	else store.commit(doc);
}

// "Adjust beat grid": the track's bar lines move onto the set's bars where this clip sits,
// here and in Rekordbox, which gets an even grid at the track's BPM here. The clips stay put.
// Undo puts back the grid Rekordbox had.
export async function adjustTrackGrid(clipId: string): Promise<void> {
	const s = store.get();
	const clip = s.doc.clips.find((c) => c.id === clipId);
	const track = clip && s.doc.tracks.find((t) => t.id === clip.trackId);
	if (!clip || !track) return;
	const gen = s.setGen;
	// The timeline beat where the track starts; the set's bar lines are every 4 beats.
	const anchor = clip.startBeat - clip.offsetBeat;
	const bar = ((-anchor % 4) + 4) % 4;
	const downbeatSec = (bar * 60) / track.bpm;
	const failed = (e: unknown): void => toast(`Rekordbox was not changed: ${errorText(e)}`);
	const write = (): Promise<string> => window.api.gridSet(track.sourcePath, track.bpm, downbeatSec, track.durationSec);
	let undoId: string;
	try {
		undoId = await write();
	} catch (e) {
		failed(e);
		return;
	}
	const now = store.get();
	if (now.setGen !== gen) return;
	const doc = { ...now.doc, tracks: now.doc.tracks.map((t) => (t.sourcePath === track.sourcePath && t.bpm === track.bpm ? { ...t, downbeatSec } : t)) };
	store.commitWith(doc, {
		undo: () => void window.api.gridRestore(track.sourcePath, undoId).catch(failed),
		redo: () =>
			void write().then((id) => {
				undoId = id;
			}, failed),
	});
	toast(`Beat grid written to Rekordbox. Load ${track.name} again there to see it.`, "info");
}

export function setProjectBpm(raw: number): void {
	const bpm = Math.round(raw);
	const s = store.get();
	if (bpm === s.doc.bpm) return;
	// The playhead is kept in beats, so it stays on the same spot of the arrangement.
	store.commit({ ...s.doc, bpm });
}

export function requestProjectBpm(raw: number): void {
	const bpm = Math.round(raw);
	const s = store.get();
	if (bpm === s.doc.bpm) return;
	if (s.doc.clips.length === 0) setProjectBpm(bpm);
	else store.set({ pendingProjectBpm: bpm });
}

export async function relocateTrack(trackId: string): Promise<void> {
	const paths = await window.api.chooseAudio();
	if (!paths[0]) return;
	const s = store.get();
	try {
		const probe = await window.api.probe(paths[0]);
		store.commit({ ...s.doc, tracks: s.doc.tracks.map((t) => (t.id === trackId ? { ...t, sourcePath: probe.path, durationSec: probe.durationSec } : t)) });
		addToRekordbox(probe.path);
	} catch (e) {
		toast(errorText(e));
	}
}

// ---- tempo changes ------------------------------------------------------------------

export const NEW_TEMPO_BEATS = 4;

export function tempoPoints(doc: PlannerDoc): { beat: number; bpm: number }[] {
	return blocksToPoints(doc.tempos, doc.bpm);
}

export function addTempo(startBeat: number, lengthBeat: number, bpm: number): string {
	const s = store.get();
	const block: TempoBlock = { id: newId("b"), startBeat: Math.max(0, startBeat), lengthBeat: Math.max(MIN_CLIP_BEATS, lengthBeat), bpm: Math.round(bpm) };
	store.commit({ ...s.doc, tempos: [...s.doc.tempos, block] });
	store.set({ selection: [block.id] });
	return block.id;
}

// Switches a tempo change off (it stays on the lane but changes nothing) or back on.
export function toggleTempo(id: string): void {
	const s = store.get();
	store.commit({ ...s.doc, tempos: s.doc.tempos.map((t) => (t.id !== id ? t : t.off ? { id: t.id, startBeat: t.startBeat, lengthBeat: t.lengthBeat, bpm: t.bpm } : { ...t, off: true })) });
}

export function setTempoBpm(id: string, raw: number): void {
	const s = store.get();
	const bpm = Math.round(raw);
	const cur = s.doc.tempos.find((t) => t.id === id);
	if (!cur || cur.bpm === bpm) return;
	store.commit({ ...s.doc, tempos: s.doc.tempos.map((t) => (t.id === id ? { ...t, bpm } : t)) });
}

// ---- view ---------------------------------------------------------------------------

export function clampScroll(scrollX: number, pxPerBeat: number): number {
	const s = store.get();
	const max = Math.max(0, (contentBeats(s.doc) + 64) * pxPerBeat - s.viewportW * 0.5);
	return Math.min(Math.max(0, scrollX), max);
}

export function zoomAround(factor: number, anchorPx?: number): void {
	const s = store.get();
	const anchor = anchorPx ?? s.viewportW / 2;
	const next = Math.min(MAX_PX_PER_BEAT, Math.max(MIN_PX_PER_BEAT, s.pxPerBeat * factor));
	const beat = (s.scrollX + anchor) / s.pxPerBeat;
	store.set({ pxPerBeat: next, scrollX: clampScroll(beat * next - anchor, next) });
}

// A plain click toggles one lane's mute and ends any solo. ⌘/ctrl-click solos the lane,
// unless it is already the only unmuted lane: then every lane is unmuted.
export function toggleMute(lane: number): void {
	const s = store.get();
	const laneMuted = s.laneMuted.map((m, i) => (i === lane ? !m : m));
	store.set({ laneMuted, soloLane: null });
	engine.applyMutes();
}

export function toggleSolo(lane: number): void {
	const s = store.get();
	const onlyThisOn = !s.laneMuted[lane] && s.laneMuted.every((m, i) => i === lane || m);
	if (onlyThisOn) store.set({ laneMuted: s.laneMuted.map(() => false), soloLane: null });
	else store.set({ laneMuted: s.laneMuted.map((_, i) => i !== lane), soloLane: lane });
	engine.applyMutes();
}

export function zoomToFit(): void {
	const s = store.get();
	const beats = Math.max(32, contentBeats(s.doc));
	const next = Math.min(MAX_PX_PER_BEAT, Math.max(MIN_PX_PER_BEAT, (s.viewportW - 40) / beats));
	store.set({ pxPerBeat: next, scrollX: 0 });
}

// ---- sets ---------------------------------------------------------------------------
// The app keeps every set itself. A set is written shortly after every change, and there
// is nothing to save, name a file for, or pick a folder for.

function viewOf(s: State): SetView {
	return { pxPerBeat: s.pxPerBeat, scrollX: s.scrollX, playheadBeat: s.playing ? engine.positionBeat() : s.playheadBeat, starred: s.starred };
}

// What is stored for the open set, to tell when there is something new to write.
let stored = { gen: -1, text: "" };

// What to write for the open set now, or null when what is stored is already up to date. A
// new set is first stored once there is something in it.
function unsaved(s: State): { id: string; name: string | null; view: SetView; doc: PlannerDoc; text: string } | null {
	if (!s.loaded || s.screen !== "editor" || !s.setId) return null;
	const doc = compactDoc(s.doc);
	if (stored.gen !== s.setGen && s.setName === null && doc.clips.length === 0 && doc.tempos.length === 0 && s.starred.length === 0) return null;
	const view = viewOf(s);
	const text = JSON.stringify([s.setName, view, doc]);
	if (stored.gen === s.setGen && stored.text === text) return null;
	return { id: s.setId, name: s.setName, view, doc, text };
}

// Saves never overlap; a change made during a save is picked up by another pass.
let autoSaving: Promise<void> | null = null;
let autoSaveAgain = false;
let autoSaveFailed = false;

export function autoSave(): Promise<void> {
	if (autoSaving) {
		autoSaveAgain = true;
		return autoSaving;
	}
	autoSaving = (async () => {
		do {
			autoSaveAgain = false;
			const s = store.get();
			const u = unsaved(s);
			if (!u) continue;
			try {
				const name = await window.api.saveSet(u.id, u.name, u.view, u.doc);
				autoSaveFailed = false;
				const cur = store.get();
				if (cur.setGen !== s.setGen) continue; // a different set was opened meanwhile
				stored = { gen: s.setGen, text: JSON.stringify([name, u.view, u.doc]) };
				// The name as stored: a new set is named then, and a name already taken is told apart.
				if (cur.setName === s.setName && name !== cur.setName) store.set({ setName: name });
			} catch (e) {
				if (!autoSaveFailed) toast(`Could not save the set: ${errorText(e)}`);
				autoSaveFailed = true;
			}
		} while (autoSaveAgain);
	})().finally(() => {
		autoSaving = null;
	});
	return autoSaving;
}

export async function flushAutoSave(): Promise<void> {
	await autoSave();
	if (unsaved(store.get())) await autoSave();
}

// As the window closes: whatever has not been written yet is, before it goes.
export function saveBeforeClose(): void {
	const u = unsaved(store.get());
	if (!u) return;
	try {
		window.api.saveSetNow(u.id, u.name, u.view, u.doc);
	} catch {
		// nothing more can be done as the window goes
	}
}

export async function refreshSets(): Promise<void> {
	try {
		store.set({ sets: await window.api.listSets() });
	} catch (e) {
		toast(`Could not read your sets: ${errorText(e)}`);
	}
}

// Lets go of the set that is open: its sound, its audio in memory, its waveforms.
function closeSet(): void {
	stopEditPreview();
	engine.stop(0);
	engine.forget();
	forgetMedia();
}

// `askName`: the top bar opens on the name, ready to type (the New set button and File > New Set).
// `bpm`: the tempo to start at instead of the default.
// Remembers which set is open, so the next launch opens it again (null: the list of sets).
function rememberOpenSet(id: string | null): void {
	window.api.setSettings({ lastSetId: id }).catch(() => {
		// only a convenience: the set itself is stored either way
	});
}

export async function newSet(opts?: { askName?: boolean; bpm?: number }): Promise<void> {
	await flushAutoSave();
	closeSet();
	const id = newId("s");
	store.load(emptyDoc(opts?.bpm), id, null);
	store.set({ screen: "editor", pxPerBeat: 12, askName: !!opts?.askName });
	rememberOpenSet(id); // a new set never stored is simply not there next time, and the list opens
}

export async function openSet(id: string, opts?: { quiet?: boolean }): Promise<void> {
	try {
		await flushAutoSave();
		const f = await window.api.openSet(id);
		closeSet();
		store.load(f.doc, f.id, f.name);
		stored = { gen: store.get().setGen, text: "" };
		store.set({ screen: "editor", pxPerBeat: f.view.pxPerBeat, scrollX: f.view.scrollX, playheadBeat: f.view.playheadBeat, cueBeat: f.view.playheadBeat, starred: f.view.starred ?? [] });
		rememberOpenSet(f.id);
		void refreshTrackGrids(true);
	} catch (e) {
		if (!opts?.quiet) toast(`Could not open the set: ${errorText(e)}`);
		void refreshSets();
	}
}

// Back to the list of sets.
export async function goHome(): Promise<void> {
	if (store.get().screen !== "editor") {
		store.set({ screen: "home" });
		return;
	}
	engine.stop();
	await flushAutoSave();
	closeSet();
	store.load(emptyDoc(), null, null);
	store.set({ screen: "home", libraryOpen: true });
	rememberOpenSet(null);
	await refreshSets();
}

export async function renameSet(id: string, name: string): Promise<void> {
	const next = name.trim();
	if (!next) return;
	if (id === store.get().setId) {
		store.set({ setName: next }); // stored with the next save
		return;
	}
	try {
		await window.api.renameSet(id, next);
	} catch (e) {
		toast(`Could not rename the set: ${errorText(e)}`);
	}
	await refreshSets();
}

export async function duplicateSet(id: string): Promise<void> {
	try {
		await window.api.duplicateSet(id);
	} catch (e) {
		toast(`Could not duplicate the set: ${errorText(e)}`);
	}
	await refreshSets();
}

export async function deleteSet(id: string): Promise<void> {
	try {
		await window.api.deleteSet(id);
	} catch (e) {
		toast(`Could not delete the set: ${errorText(e)}`);
	}
	await refreshSets();
}

// ---- export -------------------------------------------------------------------------

export function openExport(): void {
	const s = store.get();
	if (s.exportUi?.phase === "running") return;
	if (s.doc.clips.length === 0) {
		toast("There is nothing on the timeline to export");
		return;
	}
	store.set({ exportUi: { phase: "options" } });
}

export function exportClips(doc: PlannerDoc): { clips: ExportClip[]; notReady: number; failed: number } {
	const framesPerBeat = (60 / doc.bpm) * SAMPLE_RATE;
	const tracks = new Map(doc.tracks.map((t) => [t.id, t]));
	const clips: ExportClip[] = [];
	let notReady = 0;
	let failed = 0;
	for (const c of doc.clips) {
		if (c.muted) continue;
		const m = mediaFor(tracks.get(c.trackId), doc.bpm);
		if (!m || m.state === "working") {
			notReady++;
			continue;
		}
		if (m.state === "error") {
			failed++;
			continue;
		}
		const offsetFrame = Math.round(c.offsetBeat * framesPerBeat);
		const frames = Math.min(Math.round(c.lengthBeat * framesPerBeat), m.frames - offsetFrame);
		if (frames <= 0) continue;
		const fadeInFrames = Math.min(frames, Math.round((c.fadeInBeat ?? 0) * framesPerBeat));
		const fadeOutFrames = Math.min(frames - fadeInFrames, Math.round((c.fadeOutBeat ?? 0) * framesPerBeat));
		clips.push({ cachePath: m.cachePath, startFrame: Math.round(c.startBeat * framesPerBeat), offsetFrame, frames, ...(fadeInFrames > 0 && { fadeInFrames }), ...(fadeOutFrames > 0 && { fadeOutFrames }), ...(c.lowCut && { lowCut: true }) });
	}
	return { clips, notReady, failed };
}

export async function runExport(keyLock: boolean, outPath?: string): Promise<void> {
	const s = store.get();
	const doc = s.doc;
	if (workingCount(doc) > 0) {
		store.set({ exportUi: { phase: "error", message: "Some tracks are still being stretched. Export once they are done." } });
		return;
	}
	const { clips, failed } = exportClips(doc);
	if (failed > 0) {
		store.set({ exportUi: { phase: "error", message: `${failed} clip${failed === 1 ? "" : "s"} could not be loaded (shown in red). Fix or delete them, then export.` } });
		return;
	}
	if (clips.length === 0) {
		store.set({ exportUi: { phase: "error", message: "Every clip is muted, so there is nothing to export." } });
		return;
	}
	const base = (s.setName ?? "Untitled set").replace(/[/:]/g, "-");
	const target = outPath ?? (await window.api.chooseExport(`${base}.wav`));
	if (!target) return;
	store.set({ exportUi: { phase: "running", stage: "Mixing", pct: 0 } });
	try {
		const result = await window.api.exportSet({ outPath: target, projectBpm: doc.bpm, clips, points: tempoPoints(doc), keyLock });
		store.set({ exportUi: { phase: "done", result } });
	} catch (e) {
		// A cancelled export just closes; its unfinished file is never written to the target.
		if (errorText(e) === "cancelled") store.set({ exportUi: null });
		else store.set({ exportUi: { phase: "error", message: errorText(e) } });
	}
}

export function cancelExport(): void {
	void window.api.cancelExport();
}
