// Adding and deleting Rekordbox cue points. Every change is written to Rekordbox's database
// at once, and is a step of undo history: the timeline's, or the track editor's when it was
// made there.

import { cueMarks, cuesAt, cueSnapBeat, hotCueKind, memoryCuesBefore, type CueMark } from "@shared/cues";
import { MEMORY_CUES, type Cue, type CueChange, type PlannerTrack } from "@shared/planner";
import { refreshCues } from "./actions";
import { errorText, pendingCues, setCueRunner, store, toast, withPending, type CueSpot, type CueStep } from "./store";
import { editPushCueStep } from "./trackEdit";

export { cueMarks, type CueMark };

// The place on a track that a right-click at `beat` (beats into the track) is about.
// `within` is the stretch of the track drawn there; cues outside it are not under the pointer.
export function cueSpot(track: PlannerTrack, marks: CueMark[], beat: number, pxPerBeat: number, edit: boolean, within?: { from: number; to: number }): CueSpot {
	return { path: track.sourcePath, sec: (cueSnapBeat(track, beat) * 60) / track.bpm, bpm: track.bpm, hits: cuesAt(marks, beat, pxPerBeat, within), edit };
}

// "Add memory cue N bars before" on a cue: 16 bars before a hot cue, 8 before a memory cue.
export const barsBefore = (c: Cue): number => (c.kind > 0 ? 16 : 8);

// Where that memory cue goes, in seconds into the file (below 0 when the track is too short).
export function memoryCueBefore(spot: CueSpot, cue: Cue): number {
	return cue.sec - (barsBefore(cue) * 4 * 60) / spot.bpm;
}

export function addMemoryCueBefore(spot: CueSpot, cue: Cue): void {
	addCue({ ...spot, sec: memoryCueBefore(spot, cue) }, 0);
}

// Changes go to Rekordbox one after the other, in the order they were made.
let work: Promise<void> = Promise.resolve();

// `settle` runs when the write is over, either way, before the cues are shown again.
function change(path: string, call: () => Promise<CueChange>, done?: (c: CueChange) => void, settle?: () => void): void {
	work = work.then(async () => {
		try {
			const c = await call();
			settle?.();
			store.set({ cues: { ...store.get().cues, [path]: withPending(path, c.cues) } });
			done?.(c);
		} catch (e) {
			settle?.();
			toast(`Rekordbox was not changed: ${errorText(e)}`);
			refreshCues(true); // show what Rekordbox has
		}
	});
}

let pendingN = 0;

// A change that was made becomes an undo step where it was made, if that is still open.
function remember(spot: Pick<CueSpot, "path" | "edit">, gen: number): (c: CueChange) => void {
	return (c) => {
		if (c.added.length === 0 && c.removed.length === 0) return;
		const step: CueStep = { cue: true, path: spot.path, added: c.added, removed: c.removed };
		const s = store.get();
		if (s.setGen !== gen) return;
		if (!spot.edit) store.pushCueStep(step);
		else if (s.trackEdit && s.trackEdit.tracks.some((t) => t.sourcePath === spot.path)) editPushCueStep(step);
	};
}

// Adds a memory cue (`kind` 0) or the hot cue A to H (1 to 8) at the spot. A hot cue takes
// the place of the one the track already has on that letter. It shows at once; the write to
// Rekordbox follows in the background.
export function addCue(spot: CueSpot, kind: number): void {
	const temp: Cue = { id: `pending-${++pendingN}`, sec: spot.sec, kind };
	pendingCues.set(spot.path, [...(pendingCues.get(spot.path) ?? []), temp]);
	const s = store.get();
	store.set({ cues: { ...s.cues, [spot.path]: withPending(spot.path, s.cues[spot.path] ?? []) } });
	const settle = (): void => {
		const left = (pendingCues.get(spot.path) ?? []).filter((c) => c !== temp);
		if (left.length) pendingCues.set(spot.path, left);
		else pendingCues.delete(spot.path);
	};
	change(spot.path, () => window.api.cueAdd(spot.path, spot.sec, kind), remember(spot, s.setGen), settle);
}

export function deleteCue(spot: CueSpot, id: string): void {
	change(spot.path, () => window.api.cueDelete(spot.path, [id]), remember(spot, store.get().setGen));
}

// The "Generate memory cues" macro: on every track in the set, a memory cue 8 bars before
// each hot cue of these letters, and none on those hot cues. One undo step per track changed.
export function generateMemoryCues(kinds: number[]): void {
	const s = store.get();
	const gen = s.setGen;
	const tracks = [...new Map(s.doc.tracks.map((t) => [t.sourcePath, t])).values()];
	toast("Generating memory cues…", "info");
	work = work.then(async () => {
		let added = 0;
		let removed = 0;
		let changed = 0;
		let skipped = 0;
		let missing = 0;
		let failed = 0;
		for (const t of tracks) {
			try {
				const { cues, canEdit } = await window.api.cues(t.sourcePath);
				if (!canEdit) {
					missing++;
					continue;
				}
				const plan = memoryCuesBefore(cues, t.bpm, kinds);
				skipped += plan.skipped;
				if (plan.remove.length === 0 && plan.add.length === 0) continue;
				const c = await window.api.cueBatch(t.sourcePath, plan.remove, plan.add);
				store.set({ cues: { ...store.get().cues, [t.sourcePath]: withPending(t.sourcePath, c.cues) } });
				remember({ path: t.sourcePath, edit: false }, gen)(c);
				added += c.added.length;
				removed += c.removed.length;
				if (c.added.length || c.removed.length) changed++;
			} catch {
				failed++;
			}
		}
		const n = (k: number, one: string): string => `${k} ${one}${k === 1 ? "" : "s"}`;
		const parts = [changed ? `Added ${n(added, "memory cue")}${removed ? `, removed ${removed}` : ""} on ${n(changed, "track")}` : "No cues needed changing"];
		if (skipped) parts.push(`${skipped} skipped: track already has ${MEMORY_CUES} memory cues`);
		if (missing) parts.push(`${n(missing, "track")} not in Rekordbox`);
		if (failed) parts.push(`${n(failed, "track")} could not be changed`);
		toast(parts.join(". "), failed ? "error" : "info");
		if (failed) refreshCues(true);
	});
}

// The cue buttons in the toolbar: while one is on, a click on a track puts that cue there,
// on the nearest beat line. Pressing the same button again, or Escape, turns it off.
export function toggleCueTool(kind: number): void {
	const on = store.get().cueTool === kind ? null : kind;
	store.set(on === null ? { cueTool: null } : { cueTool: on, showCues: true });
}

// A click with a cue button on, `beat` beats into the track; `edit` when in the track editor.
export function placeCue(track: PlannerTrack, beat: number, pxPerBeat: number, edit: boolean): void {
	const kind = store.get().cueTool;
	if (kind === null || beat < 0) return;
	addCue(cueSpot(track, [], beat, pxPerBeat, edit), kind);
}

// "Add hot cue" was chosen: the next key picks its letter.
export function waitForHotCue(spot: CueSpot): void {
	store.set({ cueWait: spot });
}

// A key pressed while a hot cue waits for its letter. A to H adds the cue, Escape gives up,
// and any other key does nothing at all: the wait goes on.
export function cueWaitKey(e: KeyboardEvent): void {
	const spot = store.get().cueWait;
	if (!spot) return;
	e.preventDefault();
	e.stopPropagation();
	if (e.key === "Escape") {
		store.set({ cueWait: null });
		return;
	}
	const kind = e.metaKey || e.ctrlKey || e.altKey || e.repeat ? 0 : hotCueKind(e.key);
	if (!kind) return;
	store.set({ cueWait: null });
	addCue(spot, kind);
}

// Undo and redo of a cue step: the rows it added go and the rows it took out come back
// exactly as they were, or the other way round.
setCueRunner((step, back) => {
	const out = back ? step.added : step.removed;
	const put = back ? step.removed : step.added;
	change(step.path, () => window.api.cueApply(step.path, out.map((r) => String(r["ID"])), put));
});
