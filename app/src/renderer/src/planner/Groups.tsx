// The Groups tab of the sidebar: the kept groups of clips, for every set. A click puts one into
// the set at the playhead, a drag puts it where it is dropped; the pencil beside it renames it.
import { useEffect, useRef, useState } from "react";
import { deleteGroup, loadGroups, placeGroup, renameGroup } from "./actions";
import { ConfirmButton } from "./ConfirmButton";
import { startGroupDrag } from "./libraryDrag";
import { NameEdit } from "./Panels";
import { useStore } from "./store";

export function Groups() {
	const groups = useStore((s) => s.groups);
	const [renaming, setRenaming] = useState<string | null>(null);
	// Set when a press turned into a drag, so the click that ends it does not also place it.
	const dragged = useRef(false);
	// Read each time the tab opens, so groups kept from another window are there.
	useEffect(loadGroups, []);
	if (!groups) return null;
	if (groups.length === 0)
		return (
			<p className="muted" data-testid="groups-empty">
				Select two or more clips and press ⌘G to keep them as a group
			</p>
		);
	return (
		<div className="groups-list" data-testid="groups-list">
			{groups.map((g) => (
				<div key={g.id} className="group-row" data-testid="group-row">
					{renaming === g.id ? (
						<NameEdit
							name={g.name}
							testId="group-row-rename"
							onDone={(next) => {
								setRenaming(null);
								if (next !== null) renameGroup(g.id, next);
							}}
						/>
					) : (
						<button
							className="group-place"
							data-testid="group-place"
							onPointerDown={(e) => {
								dragged.current = false;
								startGroupDrag(e, g, () => (dragged.current = true));
							}}
							onClick={() => {
								if (!dragged.current) placeGroup(g);
								dragged.current = false;
							}}
						>
							<span className="group-name">{g.name}</span>
							<span className="group-count">{g.snippet.clips.length} clips</span>
						</button>
					)}
					<button className="group-icon" data-testid="group-rename-row" aria-label={`Rename group ${g.name}`} onClick={() => setRenaming(g.id)}>
						<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
							<path d="M4 20h4L19 9l-4-4L4 16z" />
						</svg>
					</button>
					<ConfirmButton className="group-icon" data-testid="group-delete" aria-label={`Delete group ${g.name}`} onClick={() => deleteGroup(g.id)}>
						<svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true">
							<path d="M1.5 1.5l5 5M6.5 1.5l-5 5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
						</svg>
					</ConfirmButton>
				</div>
			))}
		</div>
	);
}
