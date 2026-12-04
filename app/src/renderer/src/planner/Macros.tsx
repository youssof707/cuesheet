// The Macros tab of the sidebar: one-click jobs over every track in the set.
import { useEffect, useRef, useState } from "react";
import { hotCueKind } from "@shared/cues";
import { generateMemoryCues } from "./cues";
import { Modal } from "./Panels";
import { useStore } from "./store";

// The hot cue letters typed, A to H in either case; anything else is left out.
function kindsOf(text: string): number[] {
	return [...new Set([...text].map(hotCueKind).filter((k) => k > 0))].sort((a, b) => a - b);
}

function LettersForm({ onConfirm, onCancel }: { onConfirm: (kinds: number[]) => void; onCancel: () => void }) {
	const [text, setText] = useState("");
	const [bad, setBad] = useState(false);
	const ref = useRef<HTMLInputElement>(null);
	useEffect(() => ref.current?.focus(), []);
	return (
		<form
			onSubmit={(e) => {
				e.preventDefault();
				const kinds = kindsOf(text);
				if (kinds.length === 0) setBad(true);
				else onConfirm(kinds);
			}}
		>
			<h3>Which hot cues?</h3>
			<input
				ref={ref}
				data-testid="macro-letters"
				className={`big${bad ? " bad" : ""}`}
				value={text}
				placeholder="e.g. ABC"
				spellCheck={false}
				onChange={(e) => {
					setText(e.target.value.toUpperCase());
					setBad(false);
				}}
			/>
			{bad ? <p className="error">Enter one or more letters from A to H.</p> : <p className="muted">Each of these hot cues gets a memory cue 8 bars before it.</p>}
			<div className="buttons">
				<button type="button" className="ghost" onClick={onCancel}>
					Cancel
				</button>
				<button type="submit" className="primary" data-testid="macro-letters-confirm">
					Generate
				</button>
			</div>
		</form>
	);
}

export function Macros() {
	const hasTracks = useStore((s) => s.doc.tracks.length > 0);
	const [step, setStep] = useState<"confirm" | "letters" | null>(null);
	const close = (): void => setStep(null);
	const go = (): void => setStep("letters");
	return (
		<div className="groups-list" data-testid="macros-list">
			<div className="group-row">
				<button className="group-place macro" data-testid="macro-memory-cues" disabled={!hasTracks} onClick={() => setStep("confirm")}>
					<span className="group-name">Generate memory cues</span>
					<span className="macro-detail">Memory cue 8 bars before chosen hot cues, none on them</span>
				</button>
			</div>
			{step === "confirm" && (
				<Modal onClose={close} onEnter={go} testId="macro-confirm-modal">
					<h3>Generate memory cues?</h3>
					<p className="muted">This writes to Rekordbox for every track in this set. Memory cues sitting on the chosen hot cues are deleted.</p>
					<div className="buttons">
						<button className="ghost" onClick={close}>
							Cancel
						</button>
						<button className="primary" data-testid="macro-confirm" onClick={go}>
							Continue
						</button>
					</div>
				</Modal>
			)}
			{step === "letters" && (
				<Modal onClose={close} testId="macro-letters-modal">
					<LettersForm
						onCancel={close}
						onConfirm={(kinds) => {
							close();
							generateMemoryCues(kinds);
						}}
					/>
				</Modal>
			)}
		</div>
	);
}
