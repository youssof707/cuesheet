// A button that asks again in place before it acts: the first click arms it (it shows the confirm
// text), the second click within 2.5 s runs onClick. A click elsewhere or the timeout disarms it.
// Ported from ticket-platform's admin ConfirmButton.
import { useEffect, useRef, useState } from "react";

type Props = Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "onClick"> & {
	onClick: () => void | Promise<void>;
	confirmLabel?: string;
};

export function ConfirmButton({ onClick, children, className, disabled, confirmLabel = "Delete?", ...rest }: Props) {
	const [state, setState] = useState<"idle" | "confirming" | "loading">("idle");
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
	const btn = useRef<HTMLButtonElement>(null);

	const reset = () => {
		if (timer.current) clearTimeout(timer.current);
		setState("idle");
	};

	useEffect(() => {
		if (state !== "confirming") return;
		const outside = (e: MouseEvent) => {
			if (btn.current && !btn.current.contains(e.target as Node)) reset();
		};
		document.addEventListener("mousedown", outside);
		return () => document.removeEventListener("mousedown", outside);
	}, [state]);

	useEffect(
		() => () => {
			if (timer.current) clearTimeout(timer.current);
		},
		[],
	);

	const click = async () => {
		if (state === "idle") {
			setState("confirming");
			timer.current = setTimeout(reset, 2500);
		} else if (state === "confirming") {
			if (timer.current) clearTimeout(timer.current);
			setState("loading");
			try {
				await onClick();
			} finally {
				setState("idle");
			}
		}
	};

	return (
		<button
			{...rest}
			ref={btn}
			type="button"
			className={[className, state === "confirming" && "confirming"].filter(Boolean).join(" ")}
			onClick={click}
			disabled={disabled || state === "loading"}
			aria-label={state === "confirming" ? confirmLabel : rest["aria-label"]}
		>
			{state === "confirming" ? <span className="confirm-pill">{confirmLabel}</span> : children}
		</button>
	);
}
