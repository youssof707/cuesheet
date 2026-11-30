import { describe, expect, it } from "vitest";
import { arrangementKey, groupName, snippetOf } from "../../src/shared/clipboard";
import type { PlannerDoc } from "../../src/shared/planner";

const doc = (ids: [string, string], startB = 16): PlannerDoc => ({
	bpm: 128,
	tracks: [
		{ id: ids[0], sourcePath: "/music/Halcyon.wav", name: "Halcyon", bpm: 128, durationSec: 60 },
		{ id: ids[1], sourcePath: "/music/Mr. Brightside.wav", name: "Mr. Brightside", bpm: 148, durationSec: 60 },
	],
	clips: [
		{ id: "c2", trackId: ids[1], lane: 1, startBeat: 8 + startB, offsetBeat: 0, lengthBeat: 32 },
		{ id: "c1", trackId: ids[0], lane: 0, startBeat: 8, offsetBeat: 4, lengthBeat: 32, fadeOutBeat: 4 },
	],
	tempos: [],
} as unknown as PlannerDoc);

describe("clip groups", () => {
	it("is named after its tracks in the order they first play", () => {
		expect(groupName(snippetOf(doc(["a", "b"]), ["c1", "c2"])!)).toBe("Halcyon + Mr. Brightside");
	});

	it("the same arrangement is the same group, whatever the ids, place in the set or order", () => {
		const one = snippetOf(doc(["a", "b"]), ["c1", "c2"])!;
		const two = snippetOf({ ...doc(["x", "y"]), clips: doc(["x", "y"]).clips.map((c) => ({ ...c, startBeat: c.startBeat + 100 })) }, ["c2", "c1"])!;
		expect(arrangementKey(two)).toBe(arrangementKey(one));
	});

	it("the same tracks arranged differently are a different group", () => {
		const one = snippetOf(doc(["a", "b"]), ["c1", "c2"])!;
		const later = snippetOf(doc(["a", "b"], 32), ["c1", "c2"])!;
		expect(arrangementKey(later)).not.toBe(arrangementKey(one));
	});
});
