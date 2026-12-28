import { afterEach, describe, expect, it } from "vitest";
import type { AgentSessionRuntime } from "../../src/core/agent-session-runtime.js";
import { InProcessAgentConnection } from "../../src/modes/agent-connection/in-process-agent-connection.js";
import {
	type DaemonCommand,
	getDaemonCommandCompatibilities,
	meetsDaemonCommandCompatibility,
} from "../../src/modes/daemon/daemon-protocol.js";
import { createHarness, type Harness } from "./harness.js";

describe("transient model selection", () => {
	const harnesses: Harness[] = [];

	afterEach(() => {
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
	});

	async function setup() {
		const harness = await createHarness({
			models: [
				{ id: "first", reasoning: true },
				{ id: "second", reasoning: true },
			],
		});
		harnesses.push(harness);
		const connection = new InProcessAgentConnection({
			session: harness.session,
			setRebindSession: () => {},
		} as unknown as AgentSessionRuntime);
		const saved = () => ({
			model: harness.settingsManager.getDefaultModel(),
			thinking: harness.settingsManager.getDefaultThinkingLevel(),
			recent: harness.settingsManager.getRecentModels(),
		});
		return { harness, connection, saved, provider: harness.models[1].provider };
	}

	it("changes the session but not the saved defaults", async () => {
		const { harness, connection, saved, provider } = await setup();
		const before = saved();

		await connection.setModel(provider, "second", { persistDefault: false });
		await connection.setThinkingLevel("high", { persistDefault: false });

		expect(harness.session.model?.id).toBe("second");
		expect(harness.session.thinkingLevel).toBe("high");
		expect(saved()).toEqual(before);
	});

	it("still saves the defaults when the option is omitted", async () => {
		const { connection, saved, provider } = await setup();

		await connection.setModel(provider, "second");
		await connection.setThinkingLevel("high");

		expect(saved()).toMatchObject({ model: "second", thinking: "high", recent: [`${provider}/second`] });
	});

	it("is only sent to a daemon that advertises support", () => {
		const hello = { protocol: { name: "prime-agent.daemon" as const, version: 7 }, schemaRevision: 30 };
		const commands: DaemonCommand[] = [
			{ type: "set_model", activeSessionId: "a", provider: "p", modelId: "m", persistDefault: false },
			{ type: "set_thinking_level", activeSessionId: "a", level: "high", persistDefault: false },
		];
		const supported = (command: DaemonCommand, serverCapabilities: "transient_model_selection"[]) =>
			getDaemonCommandCompatibilities(command).every((requirement) =>
				meetsDaemonCommandCompatibility({ ...hello, serverCapabilities }, requirement),
			);

		for (const command of commands) {
			expect(supported(command, [])).toBe(false);
			expect(supported(command, ["transient_model_selection"])).toBe(true);
		}
		expect(supported({ type: "set_thinking_level", activeSessionId: "a", level: "high" }, [])).toBe(true);
	});
});
