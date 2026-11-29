import { Type } from "typebox";
import { describe, expect, it } from "vitest";
import { streamSimple } from "../src/stream.js";
import type { Context, Model, SimpleStreamOptions } from "../src/types.js";
import { getFixtureModel } from "./fixture-models.js";

interface MistralPayload {
	promptMode?: "reasoning";
	reasoningEffort?: "none" | "low" | "medium" | "high" | "xhigh" | "max";
	tools?: Array<{ type: "function"; function: { name: string; parameters: Record<string, unknown> } }>;
}

function makeContext(): Context {
	return {
		messages: [{ role: "user", content: "Hello", timestamp: Date.now() }],
	};
}

async function capturePayload(
	model: Model<"mistral-conversations">,
	options?: SimpleStreamOptions,
): Promise<MistralPayload> {
	let capturedPayload: MistralPayload | undefined;
	const payloadCaptureModel: Model<"mistral-conversations"> = {
		...model,
		baseUrl: "http://127.0.0.1:9",
	};

	const stream = streamSimple(payloadCaptureModel, makeContext(), {
		...options,
		apiKey: "fake-key",
		onPayload: (payload) => {
			capturedPayload = payload as MistralPayload;
			return payload;
		},
	});

	const result = await stream.result();
	expect(result.errorMessage).not.toContain("Input validation failed");

	if (!capturedPayload) {
		throw new Error("Expected payload to be captured before request failure");
	}

	return capturedPayload;
}

describe("Mistral reasoning mode selection", () => {
	const small = getFixtureModel<"mistral-conversations">("mistral", "mistral-small-2603")!;
	const medium = getFixtureModel<"mistral-conversations">("mistral", "mistral-medium-3.5")!;
	const glmModel = { ...medium, id: "zai-glm-5-3" };
	const deepseekModel = { ...medium, id: "deepseek-v4-1-flash-1017" };
	const deepseekMappedModel: Model<"mistral-conversations"> = {
		...deepseekModel,
		thinkingLevelMap: {
			off: "none",
			minimal: null,
			low: "low",
			medium: null,
			high: "high",
			xhigh: "xhigh",
			max: "max",
		},
	};

	it.each([
		["Mistral Small 4", small],
		["Mistral Medium 3.5", medium],
		["GLM, which Mistral rejects prompt_mode for", glmModel],
		["DeepSeek, which Mistral rejects prompt_mode for", deepseekModel],
	])("uses reasoning_effort for %s", async (_name, model) => {
		const payload = await capturePayload(model, { reasoning: "medium" });
		expect(payload.reasoningEffort).toBe("high");
		expect(payload.promptMode).toBeUndefined();
	});

	it.each([
		[undefined, undefined],
		["off", "none"],
		["minimal", "low"],
		["low", "low"],
		["medium", "high"],
		["high", "high"],
		["xhigh", "xhigh"],
		["max", "max"],
	] as const)("maps DeepSeek thinking level %s to reasoning_effort %s", async (reasoning, expectedEffort) => {
		const payload = await capturePayload(deepseekMappedModel, reasoning ? { reasoning } : undefined);
		expect(payload.reasoningEffort).toBe(expectedEffort);
		expect(payload.promptMode).toBeUndefined();
	});

	it.each([
		["Mistral Small 4", small],
		["Mistral Medium 3.5", medium],
	])("omits reasoning controls for %s when thinking is off", async (_name, model) => {
		const payload = await capturePayload(model);
		expect(payload.reasoningEffort).toBeUndefined();
		expect(payload.promptMode).toBeUndefined();
	});

	it("uses prompt_mode for Magistral reasoning models", async () => {
		const payload = await capturePayload(
			getFixtureModel<"mistral-conversations">("mistral", "magistral-medium-latest")!,
			{ reasoning: "medium" },
		);
		expect(payload.promptMode).toBe("reasoning");
		expect(payload.reasoningEffort).toBeUndefined();
	});
});

describe("Mistral tool schema serialization", () => {
	it("strips TypeBox symbol keys before the SDK validates tool schemas", async () => {
		const model = {
			...getFixtureModel<"mistral-conversations">("mistral", "devstral-medium-latest")!,
			baseUrl: "http://127.0.0.1:9",
		} as Model<"mistral-conversations">;
		let capturedPayload: MistralPayload | undefined;

		const result = await streamSimple(
			model,
			{
				messages: [{ role: "user", content: "Hi", timestamp: Date.now() }],
				tools: [
					{
						name: "inspect_schema",
						description: "Inspect the schema",
						parameters: Type.Object({ nested: Type.Object({ value: Type.String() }) }),
					},
				],
			},
			{
				apiKey: "fake-key",
				onPayload: (payload) => {
					capturedPayload = payload as MistralPayload;
					return payload;
				},
			},
		).result();

		const parameters = capturedPayload?.tools?.[0]?.function.parameters;
		const properties = parameters?.properties as Record<string, unknown> | undefined;
		expect(capturedPayload?.tools).toHaveLength(1);
		for (const value of [parameters, properties, properties?.nested]) {
			expect(value).toBeTruthy();
			expect(Object.getOwnPropertySymbols(value as object)).toHaveLength(0);
		}
		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).not.toContain("Input validation failed");
	});
});

describe("Mistral history serialization", () => {
	it("coalesces adjacent thinking blocks into one leading chunk", async () => {
		const model = {
			...getFixtureModel<"mistral-conversations">("mistral", "magistral-medium-latest")!,
			baseUrl: "http://127.0.0.1:9",
		} as Model<"mistral-conversations">;
		let serialized: unknown[] | undefined;
		await streamSimple(
			model,
			{
				messages: [
					{ role: "user", content: "hello", timestamp: 1 },
					{
						role: "assistant",
						provider: "mistral",
						api: "mistral-conversations",
						model: "magistral-medium-latest",
						stopReason: "stop",
						usage: {},
						content: [
							{ type: "thinking", thinking: "first part" },
							{ type: "text", text: "" },
							{ type: "thinking", thinking: "second part" },
						],
						timestamp: 2,
					} as never,
				],
			} as Context,
			{
				apiKey: "fake-key",
				onPayload: (payload) => {
					serialized = (payload as { messages: Array<{ role: string; content?: unknown[] }> }).messages
						.at(-1)
						?.content?.filter((part) => (part as { type?: string }).type === "thinking");
					return payload;
				},
			},
		).result();
		expect(serialized).toEqual([
			{ type: "thinking", thinking: [{ type: "text", text: "first part\n\nsecond part" }] },
		]);
	});
});
