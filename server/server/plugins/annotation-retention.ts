/**
 * @module plugins/annotation-retention
 * Deletes annotation layers past their date (utils/annotations.ts): shortly
 * after start-up, then every hour.
 */
import { purgeExpiredLayers } from "../utils/annotations";
import { purgeOldReading } from "../utils/reading";

const HOUR = 3600e3;

/** Starts the clean-up timers. Called by: Nitro, once at server start. */
export default defineNitroPlugin((nitroApp) => {
  /** One clean-up; logs instead of throwing. Called by: both timers below. */
  const run = () =>
    purgeExpiredLayers()
      .then(
        (n) =>
          n &&
          console.log(`annotations: deleted ${n} layer(s) past their date`),
      )
      // The database may not be up yet, or be migrating: the next run gets them.
      .catch((e) =>
        console.error(
          "annotations: couldn't delete layers past their date:",
          (e as Error).message,
        ),
      )
      .then(() => purgeOldReading())
      .then((n) => {
        if (n) console.log(`reading figures: deleted ${n} past their date`);
      })
      .catch((e) =>
        console.error(
          "reading figures: couldn't delete those past their date:",
          (e as Error).message,
        ),
      );
  const first = setTimeout(run, 10_000);
  const hourly = setInterval(run, HOUR);
  // Neither timer may keep the process alive when it is asked to stop.
  first.unref();
  hourly.unref();
  nitroApp.hooks.hook("close", () => {
    clearTimeout(first);
    clearInterval(hourly);
  });
});
