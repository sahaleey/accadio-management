import type { ApiErrorBody } from "@accadio/contracts";
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public fieldErrors?: Record<string, string[]>,
    public details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}
export async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  let response: Response;
  try {
    const headers: Record<string, string> = {};
    if (method !== "GET") {
      const csrf = await fetch("/api/v1/auth/csrf", { cache: "no-store" });
      if (!csrf.ok)
        throw new ApiError(
          csrf.status,
          "SERVICE_UNAVAILABLE",
          "The workspace is unavailable. Please try again.",
        );
      headers["x-csrf-token"] = (await csrf.json()).csrfToken;
      headers["Content-Type"] = "application/json";
    }
    response = await fetch("/api/v1" + path, {
      method,
      headers,
      body: method === "GET" ? undefined : JSON.stringify(body || {}),
      cache: "no-store",
    });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(
      503,
      "NETWORK_ERROR",
      "Could not connect to the workspace. Check your connection and try again.",
    );
  }
  if (!response.ok) {
    const data: ApiErrorBody = await response.json().catch(() => ({
      code: "SERVICE_UNAVAILABLE",
      message: "The workspace is temporarily unavailable.",
    }));
    if (data.code === "SIGN_IN_REQUIRED" && path !== "/auth/session")
      window.dispatchEvent(new Event("accadio:session-ended"));
    const details = data.fieldErrors
      ? Object.values(data.fieldErrors).flat().join(" ")
      : "";
    throw new ApiError(
      response.status,
      data.code,
      details || data.message,
      data.fieldErrors,
      data as unknown as Record<string, unknown>,
    );
  }
  if (method !== "GET" && !path.startsWith("/auth/")) window.dispatchEvent(new Event("accadio:workflow-changed"));
  return response.status === 204 ? (undefined as T) : response.json();
}
