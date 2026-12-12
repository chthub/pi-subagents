import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const ACCESS_ERROR = "Codex error: Unable to verify model access right now. Please retry.";

/**
 * Pi's transient-error matcher recognizes "Please retry your request" but not
 * Codex's shorter wording. Normalize only this error before Pi decides whether
 * to retry, leaving the retry budget, backoff, cancellation and settlement to Pi.
 */
export function registerCodexAccessRetry(pi: ExtensionAPI): void {
	pi.on("message_end", ({ message }) => {
		if (
			message.role !== "assistant" ||
			message.stopReason !== "error" ||
			message.provider !== "openai-codex" ||
			message.api !== "openai-codex-responses" ||
			message.errorMessage !== ACCESS_ERROR
		)
			return;

		return {
			message: { ...message, errorMessage: ACCESS_ERROR.replace("Please retry.", "Please retry your request.") },
		};
	});
}
