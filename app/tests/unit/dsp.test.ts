import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { testDir } from "../testdata";
import { compactWav, renderRamp, stretchFile } from "../../src/main/audio/dsp";
import { plainPcmFrames, WavReader, WavWriter } from "../../src/main/audio/wav";
import { JOIN_FADE_SEC, SAMPLE_RATE as SR } from "../../src/shared/planner";
import { TempoMap } from "../../src/shared/tempo";
import { onsets, readAll, writeClickTrack } from "../signals";

let dir: string;
beforeAll(() => {
	dir = testDir("dsp-");
});

describe("stretch on import", () => {
	it("lands beats of different tempos on the same grid", async () => {
		const a = path.join(dir, "a120.wav");
		const b = path.join(dir, "b140.wav");
		writeClickTrack(a, 120, 20, { kind: "float32" });
		writeClickTrack(b, 140, 20, { kind: "float32" });
		const as = path.join(dir, "a-s.wav");
		const bs = path.join(dir, "b-s.wav");
		await stretchFile(a, as, 120, 128);
		await stretchFile(b, bs, 140, 128);
		const beat = (60 / 128) * SR;
		for (const f of [as, bs]) {
			const on = onsets(readAll(f).left, 0.25);
			expect(on.length).toBeGreaterThan(30);
			const errs = on.map((o) => Math.abs(o - Math.round(o / beat) * beat));
			console.log(path.basename(f), "max beat error (ms)", (Math.max(...errs) / SR) * 1000);
			expect(Math.max(...errs) / SR).toBeLessThan(0.005);
		}
	});
});

describe("integer cache files", () => {
	const write = (file: string, data: Float32Array): void => {
		const w = new WavWriter(file, SR, "float32");
		w.write(data, data.length / 2);
		w.close();
	};
	const read = (file: string): { bits: number; data: Float32Array } => {
		const r = new WavReader(file);
		const data = new Float32Array(r.frames * 2);
		r.read(0, r.frames, data);
		r.close();
		return { bits: r.info.bits, data };
	};

	it("keeps audio on the 16-bit grid exactly, as 16-bit", () => {
		const data = new Float32Array(2000);
		for (let i = 0; i < data.length; i++) data[i] = (((i * 7919) % 65536) - 32768) / 32768;
		const src = path.join(dir, "grid16.wav");
		const out = path.join(dir, "grid16-c.wav");
		write(src, data);
		compactWav(src, out);
		const got = read(out);
		expect(got.bits).toBe(16);
		expect(got.data).toEqual(data);
	});

	it("rounds other audio to 24-bit, and reads it back in place", () => {
		const data = new Float32Array(2000);
		for (let i = 0; i < data.length; i++) data[i] = Math.sin(i * 0.01 + 0.3) * 0.999;
		data[0] = 1; // full scale clamps to the top step
		data[1] = -1;
		const src = path.join(dir, "any24.wav");
		const out = path.join(dir, "any24-c.wav");
		write(src, data);
		compactWav(src, out);
		const got = read(out);
		expect(got.bits).toBe(24);
		expect(fs.statSync(out).size).toBe(44 + data.length * 3);
		let worst = 0;
		for (let i = 0; i < data.length; i++) worst = Math.max(worst, Math.abs(got.data[i] - data[i]));
		expect(worst).toBeLessThanOrEqual(1 / 8388608);
		expect(got.data[1]).toBe(-1);
	});

	it("keeps audio past full scale as float", () => {
		const data = new Float32Array([0.5, -0.5, 1.2, -1.3, 0, 0]);
		const src = path.join(dir, "over.wav");
		const out = path.join(dir, "over-c.wav");
		write(src, data);
		compactWav(src, out);
		const got = read(out);
		expect(got.bits).toBe(32);
		expect(got.data).toEqual(data);
	});
});

describe("sources played as they are", () => {
	// A WAV with the given format fields, an extra chunk before the data, and `frames` of silence.
	const wav = (name: string, o: { format?: number; channels?: number; rate?: number; bits?: number; extensible?: boolean }): string => {
		const { format = 1, channels = 2, rate = SR, bits = 16, extensible = false } = o;
		const frames = 10;
		const block = (bits / 8) * channels;
		const fmt = Buffer.alloc(extensible ? 40 : 16);
		fmt.writeUInt16LE(extensible ? 0xfffe : format, 0);
		fmt.writeUInt16LE(channels, 2);
		fmt.writeUInt32LE(rate, 4);
		fmt.writeUInt32LE(rate * block, 8);
		fmt.writeUInt16LE(block, 12);
		fmt.writeUInt16LE(bits, 14);
		if (extensible) {
			fmt.writeUInt16LE(22, 16);
			fmt.writeUInt16LE(bits, 18);
			fmt.writeUInt32LE(3, 20);
			Buffer.from("0100000000001000800000aa00389b71", "hex").copy(fmt, 24);
		}
		const chunk = (id: string, body: Buffer): Buffer => {
			const h = Buffer.alloc(8);
			h.write(id, 0, "latin1");
			h.writeUInt32LE(body.length, 4);
			return Buffer.concat([h, body, Buffer.alloc(body.length % 2)]);
		};
		const body = Buffer.concat([chunk("fmt ", fmt), chunk("LIST", Buffer.from("odd")), chunk("data", Buffer.alloc(frames * block))]);
		const head = Buffer.alloc(12);
		head.write("RIFF", 0, "latin1");
		head.writeUInt32LE(4 + body.length, 4);
		head.write("WAVE", 8, "latin1");
		const file = path.join(dir, name);
		fs.writeFileSync(file, Buffer.concat([head, body]));
		return file;
	};

	it("takes 44.1 kHz stereo 16 and 24-bit PCM, plain or extensible", () => {
		expect(plainPcmFrames(wav("p16.wav", {}), SR)).toBe(10);
		expect(plainPcmFrames(wav("p24.wav", { bits: 24 }), SR)).toBe(10);
		expect(plainPcmFrames(wav("x24.wav", { bits: 24, extensible: true }), SR)).toBe(10);
	});

	it("leaves everything else to the cache copy", () => {
		expect(plainPcmFrames(wav("mono.wav", { channels: 1 }), SR)).toBeNull();
		expect(plainPcmFrames(wav("48k.wav", { rate: 48000 }), SR)).toBeNull();
		expect(plainPcmFrames(wav("p8.wav", { bits: 8 }), SR)).toBeNull();
		expect(plainPcmFrames(wav("p32.wav", { bits: 32 }), SR)).toBeNull();
		expect(plainPcmFrames(wav("f32.wav", { format: 3, bits: 32 }), SR)).toBeNull();
		expect(plainPcmFrames(path.join(dir, "missing.wav"), SR)).toBeNull();
	});
});

describe("ramp rendering", () => {
	// A stretch of a 120 BPM track that plays while the set goes from 128 to 140.
	const job = { bpm: 120, fromBeat: 20, lengthBeat: 32, bpmA: 128, bpmB: 140 };
	const map = new TempoMap(
		[
			{ beat: 0, bpm: 128 },
			{ beat: 32, bpm: 140 },
		],
		128,
	);

	it("puts every beat where the tempo curve says, starting a moment early", async () => {
		const src = path.join(dir, "ramp-src.wav");
		writeClickTrack(src, 120, 60, { kind: "float32" });
		const out = path.join(dir, "ramp.wav");
		const frames = await renderRamp({ ...job, decodedPath: src, outPath: out, tmpDir: dir });
		const lead = JOIN_FADE_SEC;
		expect(Math.abs(frames / SR - (lead + map.secondsAtBeat(32)))).toBeLessThan(0.001);
		// the 33rd beat falls right on the end of the file, and may just show
		const on = onsets(readAll(out).left, 0.4).slice(0, 32);
		expect(on.length).toBe(32);
		let worst = 0;
		on.forEach((o, i) => {
			worst = Math.max(worst, Math.abs(o / SR - lead - map.secondsAtBeat(i)));
		});
		console.log("ramp: clicks", on.length, "worst timing error (ms)", worst * 1000);
		expect(worst).toBeLessThan(0.002);
		expect(fs.readdirSync(dir).filter((f) => f.startsWith("rampjob-"))).toEqual([]);
	});
});
