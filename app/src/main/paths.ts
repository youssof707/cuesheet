// Where the app keeps its data. Imported first by index.ts, so it runs before anything else
// reads a path.
//
// Packaged app: Electron's usual folders, unchanged.
// Dev (and tests): everything goes in one folder, Chromium's own caches and temp files
// included: <repo>/dev-data, or the folder a test run passes in DJ_PLANNER_DATA. The folder
// can be deleted at any time; it is made again on the next launch.

import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import { sweepTestRuns } from "../shared/devData";

const DEV_DATA = path.resolve(app.getAppPath(), "..", "dev-data");

// The app was called DJ Utilities before it was Cuesheet. Its data folder is named after the
// app, so the old one is moved over once, before anything reads a path. Entry by entry, since
// Electron may already have made the new folder; what is already there is kept.
const OLD_NAME = "DJ Utilities";

function bringInOldData(): void {
	const now = app.getPath("userData");
	const old = path.join(path.dirname(now), OLD_NAME);
	if (!fs.existsSync(old)) return;
	try {
		fs.mkdirSync(now, { recursive: true });
		for (const name of fs.readdirSync(old)) {
			const to = path.join(now, name);
			if (!fs.existsSync(to)) fs.renameSync(path.join(old, name), to);
		}
		// Only once it is empty; anything left had a newer copy and stays for the user.
		if (fs.readdirSync(old).length === 0) fs.rmdirSync(old);
	} catch (e) {
		console.warn("[paths] could not move the old data folder:", e);
	}
}

function setup(): string {
	if (app.isPackaged) {
		bringInOldData();
		return app.getPath("userData");
	}
	const forced = process.env["DJ_PLANNER_DATA"];
	const root = forced || DEV_DATA;
	// A dev launch also clears what killed test runs left behind.
	if (!forced) sweepTestRuns(path.join(DEV_DATA, "test-runs"));
	const at = (sub: string): string => {
		const dir = path.join(root, sub);
		fs.mkdirSync(dir, { recursive: true });
		return dir;
	};
	app.setPath("userData", root);
	app.setPath("sessionData", at("chromium"));
	app.setPath("logs", at("logs"));
	app.setPath("crashDumps", at("crash-dumps"));
	const tmp = at("tmp");
	app.setPath("temp", tmp);
	// os.tmpdir() and every child process (afconvert, sqlite3) follow TMPDIR.
	process.env["TMPDIR"] = tmp;
	return root;
}

const root = setup();

// The folder all app data lives in.
export function dataRoot(): string {
	fs.mkdirSync(root, { recursive: true });
	return root;
}
