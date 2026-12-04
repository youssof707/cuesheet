// The Macros tab of the sidebar: one-click jobs over every track in the set.
import { useState } from "react";
import { cueLetter } from "@shared/cues";
import { HOT_CUES } from "@shared/planner";
import { generateMemoryCues } from "./cues";
import { Modal } from "./Panels";
import { useStore } from "./store";

// Pick hot cues with the same A to H buttons as the cue tools; any number can be on.
function MemoryCuesForm({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
	const [kinds, setKinds] = useState<number[]>([]);
	const toggle = (k: number): void => setKinds((ks) => (ks.includes(k) ? ks.filter((x) => x !== k) : [...ks, k].sort((a, b) => a - b)));
	const go = (): void => {
		if (kinds.length === 0) return;
		onDone();
		generateMemoryCues(kinds);
	};
	return (
		<>
			<h3>Generate memory cues</h3>
			<div className="cue-tools" data-testid="macro-kinds">
				{Array.from({ length: HOT_CUES }, (_, i) => i + 1).map((kind) => (
					<button
						key={kind}
						className={`cue-tool-btn${kinds.includes(kind) ? " on" : ""}`}
						data-testid={`macro-kind-${cueLetter(kind)}`}
						aria-label={`Hot cue ${cueLetter(kind)}`}
						aria-pressed={kinds.includes(kind)}
						onClick={() => toggle(kind)}
					>
						{cueLetter(kind)}
					</button>
				))}
			</div>
			<p className="muted">Each chosen hot cue gets a memory cue 8 bars before it, and memory cues on it are deleted. Writes to Rekordbox for every track in this set.</p>
			<div className="buttons">
				<button className="ghost" onClick={onCancel}>
					Cancel
				</button>
				<button className="primary" data-testid="macro-generate" disabled={kinds.length === 0} onClick={go}>
					Generate
				</button>
			</div>
		</>
	);
}

export function Macros() {
	const hasTracks = useStore((s) => s.doc.tracks.length > 0);
	const [open, setOpen] = useState(false);
	const close = (): void => setOpen(false);
	return (
		<div className="groups-list" data-testid="macros-list">
			<div className="group-row">
				<button className="group-place macro" data-testid="macro-memory-cues" disabled={!hasTracks} onClick={() => setOpen(true)}>
					<span className="group-name">Generate memory cues</span>
					<span className="macro-detail">Memory cue 8 bars before chosen hot cues, none on them</span>
				</button>
			</div>
			{open && (
				<Modal onClose={close} testId="macro-memory-cues-modal">
					<MemoryCuesForm onCancel={close} onDone={close} />
				</Modal>
			)}
		</div>
	);
}
