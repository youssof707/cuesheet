// The planner's cache keeps its audio as AAC in an MP4 file (see encodeAac in main/audio/dsp.ts).
// AAC starts with a stretch of encoder delay ("priming") and ends on a whole packet, so a
// decoder can hand back more frames than the audio had. Once a file is encoded, the priming
// (from the file's own edit list or iTunSMPB tag) and the exact length of the audio it was made
// from go into a small "free" box at its very end, which every MP4 reader skips. Every reader
// here goes by that box, so the audio comes back sample for sample where it was.

export const CACHE_EXT = ".m4a";

export type AacGap = { priming: number; frames: number };

// Apple's AAC-LC encoder delay, for a file that names none.
const APPLE_PRIMING = 2112;

const MAGIC = "cuesheet";
export const TRAILER_BYTES = 24;

const ascii = (b: Uint8Array, at: number, n: number): string => {
	let s = "";
	for (let i = 0; i < n && at + i < b.length; i++) s += String.fromCharCode(b[at + i]);
	return s;
};

const u32 = (b: Uint8Array, at: number): number => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;

export function trailer(gap: AacGap): Uint8Array {
	const b = new Uint8Array(TRAILER_BYTES);
	const v = new DataView(b.buffer);
	v.setUint32(0, TRAILER_BYTES);
	for (let i = 0; i < 4; i++) b[4 + i] = "free".charCodeAt(i);
	for (let i = 0; i < 8; i++) b[8 + i] = MAGIC.charCodeAt(i);
	v.setUint32(16, gap.priming);
	v.setUint32(20, gap.frames);
	return b;
}

// The gap from the end of a cache file (its last TRAILER_BYTES, or the whole file); null when
// the file does not end in one: a file from before it was added, or not a cache file.
export function readTrailer(bytes: Uint8Array): AacGap | null {
	const at = bytes.length - TRAILER_BYTES;
	if (at < 0) return null;
	if (u32(bytes, at) !== TRAILER_BYTES || ascii(bytes, at + 4, 4) !== "free" || ascii(bytes, at + 8, 8) !== MAGIC) return null;
	const priming = u32(bytes, at + 16);
	const frames = u32(bytes, at + 20);
	return frames > 0 ? { priming, frames } : null;
}

// Where the audio starts in what a decoder handed back. A decoder that honours the file's
// priming (Chromium and Core Audio both do) starts on the audio and leaves at most a packet of
// padding (under 2048 frames) at the end; one that does not has the whole priming in front.
export function audioStart(decodedFrames: number, gap: AacGap): number {
	return decodedFrames >= gap.frames + gap.priming ? gap.priming : 0;
}

type Box = { type: string; body: number; end: number };

function boxes(b: Uint8Array, from: number, to: number): Box[] {
	const out: Box[] = [];
	let pos = from;
	while (pos + 8 <= to) {
		let len = u32(b, pos);
		let body = pos + 8;
		if (len === 1) {
			if (pos + 16 > to) break;
			len = u32(b, pos + 8) * 2 ** 32 + u32(b, pos + 12);
			body = pos + 16;
		} else if (len === 0) len = to - pos;
		if (len < body - pos || pos + len > to) break;
		out.push({ type: ascii(b, pos + 4, 4), body, end: pos + len });
		pos += len;
	}
	return out;
}

const child = (b: Uint8Array, box: Box | undefined, type: string): Box | undefined => (box ? boxes(b, box.body, box.end).find((x) => x.type === type) : undefined);

// The priming from an edit list: where the first edit starts in the media, in frames at
// `sampleRate`.
function elstPriming(moov: Uint8Array, sampleRate: number): number | null {
	for (const trak of boxes(moov, 0, moov.length).filter((x) => x.type === "trak")) {
		const mdhd = child(moov, child(moov, trak, "mdia"), "mdhd");
		const elst = child(moov, child(moov, trak, "edts"), "elst");
		if (!mdhd || !elst || elst.end - elst.body < 8 || mdhd.end - mdhd.body < 24) continue;
		const scale = moov[mdhd.body] === 1 ? u32(moov, mdhd.body + 20) : u32(moov, mdhd.body + 12);
		if (!scale) continue;
		const v1 = moov[elst.body] === 1;
		const count = u32(moov, elst.body + 4);
		const size = v1 ? 20 : 12;
		for (let i = 0, at = elst.body + 8; i < count && at + size <= elst.end; i++, at += size) {
			let t: number;
			if (v1) {
				const hi = u32(moov, at + 8);
				if (hi >= 0x80000000) continue; // an empty edit (-1)
				t = hi * 2 ** 32 + u32(moov, at + 12);
			} else {
				t = u32(moov, at + 4);
				if (t >= 0x80000000) continue;
			}
			return Math.round((t * sampleRate) / scale);
		}
	}
	return null;
}

const SMPB = "iTunSMPB";

// The priming from an iTunSMPB tag; its text is hex words: 0, priming, padding, frames.
function smpbPriming(moov: Uint8Array): number | null {
	const last = moov.length - SMPB.length;
	for (let i = 0; i <= last; i++) {
		if (moov[i] !== 0x69 || ascii(moov, i, SMPB.length) !== SMPB) continue;
		for (let j = i + SMPB.length; j + 16 <= moov.length && j < i + 64; j++) {
			if (ascii(moov, j, 4) !== "data") continue;
			const end = Math.min(moov.length, j - 4 + u32(moov, j - 4));
			const words = ascii(moov, j + 12, Math.max(0, end - j - 12)).trim().split(/\s+/);
			const priming = words.length >= 4 ? parseInt(words[1], 16) : NaN;
			return Number.isFinite(priming) && priming >= 0 ? priming : null;
		}
		return null;
	}
	return null;
}

// The encoder's priming, from the body of a file's moov box: the iTunSMPB tag (Apple's own
// note of it) first, then the edit list, then Apple's known delay. AAC always has some, so a
// zero is taken as the encoder not saying.
export function primingOf(moov: Uint8Array, sampleRate: number): number {
	const smpb = smpbPriming(moov);
	if (smpb) return smpb;
	const elst = elstPriming(moov, sampleRate);
	return elst ? elst : APPLE_PRIMING;
}
