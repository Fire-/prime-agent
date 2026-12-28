import type { ChildProcess, SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";

const spawnState = vi.hoisted(() => ({
	args: [] as string[],
	child: undefined as (EventEmitter & { connected: boolean; stderr: EventEmitter }) | undefined,
}));

vi.mock("node:child_process", () => ({
	spawn(_command: string, args: string[], _options: SpawnOptions): ChildProcess {
		spawnState.args = args;
		const child = Object.assign(new EventEmitter(), {
			connected: true,
			disconnect: vi.fn(),
			kill: vi.fn(),
			send: vi.fn(),
			stderr: new EventEmitter(),
		});
		spawnState.child = child;
		return child as unknown as ChildProcess;
	},
}));

import { DaemonCatalogClient } from "../src/modes/daemon/daemon-catalog-process.js";

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	spawnState.args = [];
	spawnState.child = undefined;
});

describe("daemon catalog startup", () => {
	it("uses the dedicated entrypoint and allows a cold start past five seconds", async () => {
		vi.useFakeTimers();
		const client = new DaemonCatalogClient(() => {});
		const starting = client.start();

		expect(spawnState.args.some((arg) => /daemon-catalog-entry\.(?:js|ts)$/.test(arg))).toBe(true);
		await vi.advanceTimersByTimeAsync(6000);
		spawnState.child?.emit("message", { type: "ready" });
		await expect(starting).resolves.toBeUndefined();
	});

	it("launches the CLI entry from a bundle, which cannot load the unbundled entrypoint", async () => {
		vi.stubGlobal("__PI_BUNDLED__", true);
		const client = new DaemonCatalogClient(() => {});
		const starting = client.start();

		expect(spawnState.args.some((arg) => /daemon-catalog-entry/.test(arg))).toBe(false);
		expect(spawnState.args.slice(-2)).toEqual([process.argv[1], "--version"]);
		spawnState.child?.emit("message", { type: "ready" });
		await expect(starting).resolves.toBeUndefined();
	});

	it("reports why the catalog exited", async () => {
		const diagnostics: string[] = [];
		const client = new DaemonCatalogClient((message) => diagnostics.push(message));
		const starting = client.start();

		spawnState.child?.stderr.emit("data", Buffer.from("Cannot find package 'uuid'\n"));
		spawnState.child?.emit("exit", 1, null);

		await expect(starting).rejects.toThrow("Daemon catalog exited during startup (1)");
		expect(diagnostics).toContain("Daemon catalog stderr: Cannot find package 'uuid'");
	});
});
