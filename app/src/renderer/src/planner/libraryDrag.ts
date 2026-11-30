import { useEffect, useRef, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import type { ClipGroup } from "@shared/clipboard";

// Dragging a track out of the library. Inside the window the page runs the drag itself, so a
// drop on a lane or the track editor always lands; once the pointer leaves the window the
// system takes over and drags the file, so it can be dropped in Finder or another app.

export type LibraryDrop = { path: string; clientX: number; clientY: number; altKey: boolean };
const EVENT = "library-drop";

// Lets an element take tracks dropped from the library.
export function useLibraryDrop(ref: RefObject<HTMLElement | null>, onDrop: (d: LibraryDrop) => void): void {
	useDropTarget(ref, EVENT, "libraryDrop", onDrop);
}

export function startLibraryDrag(e: ReactPointerEvent<HTMLElement>, path: string, picture: () => { png: string; scale: number }): void {
	pageDrag(e, {
		ghost: () => {
			const pic = picture();
			const img = document.createElement("img");
			img.src = pic.png;
			img.onload = () => {
				img.style.width = `${img.naturalWidth / pic.scale}px`;
			};
			return img;
		},
		testId: "library-ghost",
		event: EVENT,
		target: "libraryDrop",
		detail: (ev) => ({ path, clientX: ev.clientX, clientY: ev.clientY, altKey: ev.altKey }),
		onLeaveWindow: () => window.api.dragFile(path, picture()),
	});
}

// Dragging a kept group out of the sidebar's Groups tab onto the lanes. It stays in the page:
// leaving the window ends the drag.
export type GroupDrop = { group: ClipGroup; clientX: number; clientY: number; altKey: boolean };
const GROUP_EVENT = "group-drop";

// Lets an element take groups dropped from the sidebar.
export function useGroupDrop(ref: RefObject<HTMLElement | null>, onDrop: (d: GroupDrop) => void): void {
	useDropTarget(ref, GROUP_EVENT, "groupDrop", onDrop);
}

// Starts a group drag. `onDragged` runs once the pointer has moved far enough to be one, so
// the click that follows can be told apart.
export function startGroupDrag(e: ReactPointerEvent<HTMLElement>, group: ClipGroup, onDragged: () => void): void {
	pageDrag(e, {
		ghost: () => {
			const pill = document.createElement("div");
			pill.className = "group-ghost";
			const name = document.createElement("span");
			name.textContent = group.name;
			const count = document.createElement("span");
			count.className = "group-count";
			count.textContent = `${group.snippet.clips.length} clips`;
			pill.append(name, count);
			onDragged();
			return pill;
		},
		testId: "group-ghost",
		event: GROUP_EVENT,
		target: "groupDrop",
		detail: (ev) => ({ group, clientX: ev.clientX, clientY: ev.clientY, altKey: ev.altKey }),
	});
}

function useDropTarget<T>(ref: RefObject<HTMLElement | null>, event: string, attr: string, onDrop: (d: T) => void): void {
	const latest = useRef(onDrop);
	latest.current = onDrop;
	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		el.dataset[attr] = "";
		const take = (e: Event): void => latest.current((e as CustomEvent<T>).detail);
		el.addEventListener(event, take);
		return () => el.removeEventListener(event, take);
	}, [ref, event, attr]);
}

const kebab = (attr: string): string => attr.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

type PageDrag<T> = {
	ghost: () => HTMLElement; // what follows the pointer, made once the drag starts
	testId: string;
	event: string; // sent to the drop target under the pointer on release
	target: string; // the data attribute useDropTarget marks drop targets with
	detail: (ev: PointerEvent) => T;
	onLeaveWindow?: () => void; // the drag left the window; without one it just ends
};

// The in-page drag: a ghost follows the pointer once it moves 4px, and letting go over a
// target made by useDropTarget for the same event hands it the drop. Escape cancels.
function pageDrag<T>(e: ReactPointerEvent<HTMLElement>, o: PageDrag<T>): void {
	if (e.button !== 0) return;
	e.preventDefault();
	const row = e.currentTarget;
	const id = e.pointerId;
	const x0 = e.clientX;
	const y0 = e.clientY;
	const selector = `[data-${kebab(o.target)}]`;
	let ghost: HTMLElement | null = null;
	const end = (): void => {
		window.removeEventListener("pointermove", move);
		window.removeEventListener("pointerup", up);
		window.removeEventListener("pointercancel", end);
		window.removeEventListener("keydown", key);
		if (row.hasPointerCapture(id)) row.releasePointerCapture(id);
		ghost?.remove();
		document.body.classList.remove("dragging-copy");
	};
	const move = (ev: PointerEvent): void => {
		if (!ghost) {
			if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
			ghost = o.ghost();
			ghost.classList.add("library-ghost");
			ghost.dataset.testid = o.testId;
			document.body.appendChild(ghost);
			document.body.classList.add("dragging-copy");
		}
		ghost.style.transform = `translate(${ev.clientX + 10}px, ${ev.clientY + 6}px)`;
		const out = ev.clientX < 0 || ev.clientY < 0 || ev.clientX >= window.innerWidth || ev.clientY >= window.innerHeight;
		if (out) {
			end();
			o.onLeaveWindow?.();
		}
	};
	const up = (ev: PointerEvent): void => {
		const dragged = ghost !== null;
		end();
		if (!dragged) return;
		const target = document.elementFromPoint(ev.clientX, ev.clientY)?.closest(selector);
		target?.dispatchEvent(new CustomEvent<T>(o.event, { detail: o.detail(ev) }));
	};
	const key = (ev: KeyboardEvent): void => {
		if (ev.key === "Escape") end();
	};
	row.setPointerCapture(id);
	window.addEventListener("pointermove", move);
	window.addEventListener("pointerup", up);
	window.addEventListener("pointercancel", end);
	window.addEventListener("keydown", key);
}
