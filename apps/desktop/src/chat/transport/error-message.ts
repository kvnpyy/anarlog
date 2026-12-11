import { APICallError, RetryError } from "ai";

import { isRecord } from "./helpers";

export function chatErrorMessage(error: unknown): string {
  if (RetryError.isInstance(error)) {
    return chatErrorMessage(error.lastError);
  }

  if (APICallError.isInstance(error)) {
    return (
      providerMessage(error.data) ??
      providerMessage(parseJson(error.responseBody)) ??
      nonEmpty(error.message) ??
      fallbackMessage(error.statusCode)
    );
  }

  if (error instanceof Error) {
    return nonEmpty(error.message) ?? fallbackMessage();
  }

  if (typeof error === "string") {
    return nonEmpty(error) ?? fallbackMessage();
  }

  return providerMessage(error) ?? fallbackMessage();
}

// Anthropic and the Acorn key server send `{ error: { message } }`, OpenAI-style
// providers do too, and some gateways send `{ error: "..." }` or `{ message }`.
function providerMessage(data: unknown): string | null {
  if (!isRecord(data)) {
    return null;
  }

  const nested = isRecord(data.error) ? data.error.message : data.error;
  const message = typeof nested === "string" ? nested : data.message;
  return typeof message === "string" ? nonEmpty(message) : null;
}

function parseJson(text: string | undefined): unknown {
  if (!text) {
    return null;
  }

  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function nonEmpty(text: string): string | null {
  const trimmed = text.trim();
  return trimmed ? trimmed : null;
}

function fallbackMessage(statusCode?: number): string {
  return statusCode
    ? `The AI provider returned an error (HTTP ${statusCode}). Please try again.`
    : "Something went wrong while generating a response. Please try again.";
}
