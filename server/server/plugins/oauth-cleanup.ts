/**
 * @module plugins/oauth-cleanup
 * Deletes expired OAuth codes and tokens, hourly (utils/oauth.ts purgeOauth).
 */
import { purgeOauth } from "../utils/oauth.ts";

const HOUR = 3_600_000;

export default defineNitroPlugin((nitroApp) => {
  const run = () =>
    purgeOauth().catch((err) => console.error("oauth clean-up:", err.message));
  const timer = setInterval(run, HOUR);
  timer.unref?.();
  nitroApp.hooks.hook("close", () => clearInterval(timer));
});
