import { useEffect, useState } from "react";

type WindowState = { focused: boolean; fullScreen: boolean };

// The window's close, minimise and full-screen buttons, drawn by the app in place of the
// system ones. Hidden in full screen, as macOS does.
export function TrafficLights() {
	const [state, setState] = useState<WindowState>({ focused: true, fullScreen: false });
	useEffect(() => {
		let live = true;
		void window.api.windowState().then((s) => live && setState(s));
		const off = window.api.onWindowState(setState);
		return () => {
			live = false;
			off();
		};
	}, []);
	if (state.fullScreen) return null;
	return (
		<div className={`traffic-lights${state.focused ? "" : " blurred"}`} data-testid="traffic-lights">
			<button className="light close" aria-label="Close window" onClick={() => void window.api.windowClose()}>
				<svg viewBox="0 0 12 12" aria-hidden="true">
					<path d="M3.8 3.8l4.4 4.4M8.2 3.8l-4.4 4.4" />
				</svg>
			</button>
			<button className="light minimize" aria-label="Minimise window" onClick={() => void window.api.windowMinimize()}>
				<svg viewBox="0 0 12 12" aria-hidden="true">
					<path d="M3.2 6h5.6" />
				</svg>
			</button>
			<button className="light fullscreen" aria-label="Full screen" onClick={(e) => void window.api.windowFullScreen(e.altKey)}>
				<svg viewBox="0 0 12 12" aria-hidden="true">
					<path className="fill" d="M3.5 4.6v3.9h3.9zM8.5 7.4V3.5H4.6z" />
				</svg>
			</button>
		</div>
	);
}
