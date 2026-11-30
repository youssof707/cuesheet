// Groups of clips ("Doubles I like") with their arrangement, kept in one small file in the
// app's data folder for every set. Each holds the same snippet a copy puts on the clipboard.

import { ipcMain } from "electron";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { arrangementKey, parseSnippet, type ClipGroup, type GroupCreateResult } from "../shared/clipboard";
import { dataRoot } from "./paths";

type Stored = { version: 1; groups: ClipGroup[] };

const file = (): string => path.join(dataRoot(), "groups.json");

function read(): Stored {
	try {
		const v = JSON.parse(fs.readFileSync(file(), "utf8")) as Stored;
		if (v && v.version === 1 && Array.isArray(v.groups)) return { version: 1, groups: v.groups.filter((g) => g && typeof g.id === "string" && parseSnippet(JSON.stringify(g.snippet))) };
	} catch {
		// no groups yet
	}
	return { version: 1, groups: [] };
}

function write(s: Stored): void {
	const tmp = `${file()}.${process.pid}.${Date.now()}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify(s));
	fs.renameSync(tmp, file());
}

// Keeps a snippet as a group, unless a group with the same arrangement is kept already: then
// that one comes back with `created` false.
export function createGroup(snippet: unknown, name: unknown): GroupCreateResult {
	const snip = parseSnippet(JSON.stringify(snippet ?? null));
	if (!snip || snip.clips.length < 2) throw new Error("A group needs at least two clips");
	const stored = read();
	const key = arrangementKey(snip);
	const found = stored.groups.find((g) => arrangementKey(g.snippet) === key);
	if (found) return { group: found, created: false };
	const group: ClipGroup = { id: randomUUID(), name: typeof name === "string" && name.trim() ? name.trim() : "Group", snippet: snip };
	write({ ...stored, groups: [...stored.groups, group] });
	return { group, created: true };
}

// Gives a kept group a new name; an empty name keeps the old one.
export function renameGroup(id: unknown, name: unknown): ClipGroup {
	const stored = read();
	const found = stored.groups.find((g) => g.id === id);
	if (!found) throw new Error("That group is gone");
	const next = typeof name === "string" ? name.trim().slice(0, 80) : "";
	if (!next || next === found.name) return found;
	const group = { ...found, name: next };
	write({ ...stored, groups: stored.groups.map((g) => (g.id === found.id ? group : g)) });
	return group;
}

// Forgets a kept group; one that is gone already is no matter.
export function deleteGroup(id: unknown): void {
	const stored = read();
	if (!stored.groups.some((g) => g.id === id)) return;
	write({ ...stored, groups: stored.groups.filter((g) => g.id !== id) });
}

export function setupGroups(): void {
	ipcMain.handle("groups:list", (): ClipGroup[] => read().groups);
	ipcMain.handle("groups:create", (_e, snippet: unknown, name: unknown): GroupCreateResult => createGroup(snippet, name));
	ipcMain.handle("groups:rename", (_e, id: unknown, name: unknown): ClipGroup => renameGroup(id, name));
	ipcMain.handle("groups:delete", (_e, id: unknown): void => deleteGroup(id));
}
