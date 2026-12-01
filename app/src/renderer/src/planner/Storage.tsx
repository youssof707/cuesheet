// How much the app keeps on disk: a small figure in the corner of the list of sets, and on a
// click, the rendered audio of each set, with a way to free what only the chosen sets use.

import { useEffect, useState } from "react";
import type { StorageUse } from "@shared/planner";
import { Modal } from "./Panels";
import { errorText, store, useStore } from "./store";

const UNUSED = ""; // the row for rendered audio no set uses

function fmtBytes(n: number): string {
	if (n < 1e6) return `${Math.max(0, Math.round(n / 1e3))} KB`;
	if (n < 1e9) return `${Math.round(n / 1e6)} MB`;
	return `${(n / 1e9).toFixed(1)} GB`;
}

// What freeing these rows would remove: every source only they use.
function freeable(use: StorageUse, chosen: Set<string>): number {
	return use.sources.filter((s) => (s.sets.length ? s.sets.every((id) => chosen.has(id)) : chosen.has(UNUSED))).reduce((n, s) => n + s.bytes, 0);
}

function StorageModal({ use, reload }: { use: StorageUse | null; reload: () => Promise<void> }) {
	const sets = useStore((s) => s.sets) ?? [];
	const [chosen, setChosen] = useState<Set<string>>(new Set());
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const close = (): void => store.set({ storageOpen: false });
	const rows = use
		? [
				...sets.map((s) => {
					const mine = use.sources.filter((u) => u.sets.includes(s.id));
					return { id: s.id, name: s.name, bytes: mine.reduce((n, u) => n + u.bytes, 0), shared: mine.filter((u) => u.sets.length > 1).reduce((n, u) => n + u.bytes, 0) };
				}),
				{ id: UNUSED, name: "Not in any set", bytes: use.sources.filter((u) => !u.sets.length).reduce((n, u) => n + u.bytes, 0), shared: 0 },
			]
				.filter((r) => r.bytes > 0)
				.sort((a, b) => (a.id === UNUSED ? 1 : b.id === UNUSED ? -1 : b.bytes - a.bytes))
		: [];
	const toFree = use ? freeable(use, chosen) : 0;
	const toggle = (id: string): void => {
		const next = new Set(chosen);
		if (!next.delete(id)) next.add(id);
		setChosen(next);
	};
	const free = async (): Promise<void> => {
		setBusy(true);
		setError(null);
		try {
			await window.api.freeStorage([...chosen].filter((id) => id !== UNUSED), chosen.has(UNUSED));
			setChosen(new Set());
		} catch (e) {
			setError(`Could not free the space: ${errorText(e)}`);
		}
		await reload();
		setBusy(false);
	};
	return (
		<Modal onClose={close} testId="storage-modal">
			<div className="storage">
				<h3>Storage</h3>
				{use ? (
					<p className="muted" data-testid="storage-summary">
						{fmtBytes(use.total)} in all, {fmtBytes(use.cache)} of it rendered audio. Freed audio is made again from your files when a set needs it.
					</p>
				) : (
					<p className="muted">Measuring…</p>
				)}
				{rows.length > 0 && (
					<div className="storage-list" data-testid="storage-list">
						{rows.map((r) => (
							<label key={r.id} className="storage-row" data-testid="storage-row" data-name={r.name}>
								<input type="checkbox" checked={chosen.has(r.id)} disabled={busy} onChange={() => toggle(r.id)} />
								<span className="storage-name">{r.name}</span>
								{r.shared > 0 && <span className="muted">{fmtBytes(r.shared)} shared</span>}
								<span className="storage-size">{fmtBytes(r.bytes)}</span>
							</label>
						))}
					</div>
				)}
				{error && <p className="error">{error}</p>}
				<div className="buttons">
					<button className="ghost" onClick={close}>
						Close
					</button>
					<button className="primary" data-testid="storage-free" disabled={busy || toFree === 0} onClick={() => void free()}>
						{busy ? "Freeing…" : toFree > 0 ? `Free ${fmtBytes(toFree)}` : "Free"}
					</button>
				</div>
			</div>
		</Modal>
	);
}

export function Storage() {
	const sets = useStore((s) => s.sets);
	const open = useStore((s) => s.storageOpen);
	const [use, setUse] = useState<StorageUse | null>(null);
	const reload = async (): Promise<void> => {
		try {
			setUse(await window.api.storageUse());
		} catch {
			// the figure is only a guide: the last one stays
		}
	};
	useEffect(() => {
		void reload();
	}, [sets, open]);
	return (
		<>
			{use && (
				<button className="storage-chip" data-testid="storage-chip" aria-label="Storage" onClick={() => store.set({ storageOpen: true })}>
					{fmtBytes(use.total)}
				</button>
			)}
			{open && <StorageModal use={use} reload={reload} />}
		</>
	);
}
