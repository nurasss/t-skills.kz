import handler from "vinext/server/fetch-handler";

import { runRetentionSweep } from "@/lib/retention";
import { applySecurityHeaders, contentSecurityPolicy, createCspNonce, httpsRedirectFor, requestIdFrom } from "@/lib/security-headers";
import { logRequest } from "@/lib/observability";

const worker = {
  async fetch(request: Request, env: Record<string, unknown>, ctx: ExecutionContext) {
    const httpsRedirect = httpsRedirectFor(request);
    if (httpsRedirect) return httpsRedirect;
    const requestId = requestIdFrom(request);
    const nonce = createCspNonce();
    const requestHeaders = new Headers(request.headers);
    for (const header of [
      "x-orbita-access-sub",
      "x-orbita-access-email",
      "x-orbita-access-name",
      "oai-authenticated-user-id",
      "oai-authenticated-user-email",
      "oai-authenticated-user-full-name",
      "oai-authenticated-user-full-name-encoding",
    ]) requestHeaders.delete(header);
    requestHeaders.set("Content-Security-Policy", contentSecurityPolicy(nonce));
    const securedRequest = new Request(request, { headers: requestHeaders });
    const startedAt = Date.now();
    try {
      const response = await handler.fetch(securedRequest, env, ctx);
      logRequest({ request, requestId, status: response.status, latencyMs: Date.now() - startedAt });
      return applySecurityHeaders(response, requestId, nonce);
    } catch (error) {
      logRequest({ request, requestId, status: 500, latencyMs: Date.now() - startedAt, error });
      throw error;
    }
  },
  async scheduled(_controller: ScheduledController, env: { DB: D1Database; BUCKET: R2Bucket; RETENTION_DRY_RUN?: string }, ctx: ExecutionContext) {
    const configuredDryRun = env.RETENTION_DRY_RUN?.trim().toLowerCase();
    ctx.waitUntil(runRetentionSweep({
      database: env.DB,
      bucket: env.BUCKET,
      dryRun: configuredDryRun === undefined || configuredDryRun === "" || configuredDryRun === "true",
    }).catch(() => console.error("retention_scheduled_failed", { error_code: "RETENTION_SCHEDULED_FAILED" })));
  },
};

export default worker;
