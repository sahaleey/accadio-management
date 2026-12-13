export type SmsSender = (message: {
  to: string;
  body: string;
  idempotencyKey: string;
}) => Promise<void>;
/** An operator-owned bridge must map this contract to the chosen SMS provider. */
export function webhookSms(url: string, token: string): SmsSender {
  return async (message) => {
    try {
      const response = await fetch(url, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + token,
          "Idempotency-Key": message.idempotencyKey,
        },
        body: JSON.stringify(message),
      });
      await response.body?.cancel();
      if (!response.ok) throw new Error();
    } catch {
      throw new Error("SMS delivery request failed.");
    }
  };
}
