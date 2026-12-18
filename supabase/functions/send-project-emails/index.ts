import { timingSafeEqual } from "node:crypto";
import { projectEmail, type ProjectJob } from "./message.ts";

type Config = {
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  PROJECT_EMAIL_CRON_SECRET?: string;
  RESEND_API_KEY?: string;
  BILLING_EMAIL_FROM?: string;
};

const json = (status: number, body: Record<string, unknown>) => Response.json(body, { status });
const bytes = new TextEncoder();

// Only the scheduler may wake the queue. No recipient, task ID or HTML comes from a caller.
export async function dispatch(
  request: Request,
  env: Config,
  http: typeof fetch = fetch,
  pause = () => new Promise<void>((resolve) => setTimeout(resolve, 650)),
) {
  if (request.method !== "POST") return json(405, { error: "POST required" });
  const secret = env.PROJECT_EMAIL_CRON_SECRET;
  if (!secret || secret.length < 32) return json(503, { error: "Scheduler unavailable" });
  const token = bytes.encode(request.headers.get("Authorization") || "");
  const expected = bytes.encode("Bearer " + secret);
  if (token.length !== expected.length || !timingSafeEqual(token, expected))
    return json(401, { error: "Unauthorized" });

  const url = env.SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key || !env.RESEND_API_KEY || !env.BILLING_EMAIL_FROM)
    return json(503, { error: "Delivery unavailable" });

  async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
    const response = await http(url + "/rest/v1/rpc/" + name, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(10000),
      headers: { apikey: key!, Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify(args),
    });
    if (!response.ok) throw new Error("Queue unavailable");
    return (await response.json()) as T;
  }

  let sent = 0;
  let failed = 0;
  try {
    const jobs = await rpc<ProjectJob[]>("claim_project_emails", {});
    for (const [index, job] of jobs.entries()) {
      if (index > 0) await pause();
      const message = projectEmail(job);
      let deliveryId: string | null = null;
      let failure: string | null = null;
      if (!message) failure = "invalid_recipient";
      else {
        try {
          const response = await http("https://api.resend.com/emails", {
            method: "POST",
            redirect: "error",
            signal: AbortSignal.timeout(10000),
            headers: {
              Authorization: "Bearer " + env.RESEND_API_KEY,
              "Content-Type": "application/json",
              "Idempotency-Key": "jacoby-project/" + job.id,
            },
            body: JSON.stringify({ from: env.BILLING_EMAIL_FROM, ...message }),
          });
          const data = response.ok ? await response.json() : null;
          if (typeof data?.id === "string" && data.id.length) deliveryId = data.id;
          else failure = "provider_" + response.status;
        } catch {
          failure = "network";
        }
      }
      const recorded = await rpc<boolean>("finish_project_email", {
        job_id: job.id,
        attempt: job.attempt,
        delivery_id: deliveryId,
        failure,
      });
      if (!recorded) throw new Error("Lease lost");
      if (deliveryId) sent++;
      else failed++;
    }
    return json(200, { sent, failed });
  } catch {
    // No addresses, secrets, or provider payloads in HTTP errors.
    return json(503, { error: "Queue unavailable", sent, failed });
  }
}

export default {
  fetch: (request: Request) =>
    dispatch(request, {
      SUPABASE_URL: Deno.env.get("SUPABASE_URL"),
      SUPABASE_SERVICE_ROLE_KEY: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),
      PROJECT_EMAIL_CRON_SECRET: Deno.env.get("PROJECT_EMAIL_CRON_SECRET"),
      RESEND_API_KEY: Deno.env.get("RESEND_API_KEY"),
      BILLING_EMAIL_FROM: Deno.env.get("BILLING_EMAIL_FROM"),
    }),
};
