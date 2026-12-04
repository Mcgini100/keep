/**
 * Engine gears: how hard a download pushes. The app picks the gear itself.
 * - auto: tuned per platform. Every download starts here.
 * - turbo: many parallel connections. Used when a download is crawling.
 * - steady: one patient connection, plain files. Used after a connection drops.
 */
export type Gear = 'steady' | 'auto' | 'turbo';

export const GEAR_LABEL: Record<Gear, string> = { steady: 'Steady', auto: 'Auto', turbo: 'Turbo' };

/** Below this, a download counts as crawling (bytes per second). */
export const SLOW_SPEED = 400 * 1024;
/** How long a download must crawl before shifting up. */
export const SLOW_FOR_MS = 20_000;
/** Past this point, finishing is quicker than restarting. */
export const UPSHIFT_BEFORE = 0.6;

export type SpeedSample = { at: number; speed: number | null | undefined };

/**
 * True when a download in Auto has crawled for long enough that restarting it
 * in Turbo (resuming its partial file) will finish sooner.
 */
export function shouldUpshift(
  gear: Gear,
  alreadyShifted: boolean,
  progress: number,
  samples: readonly SpeedSample[],
  now: number,
): boolean {
  if (gear !== 'auto' || alreadyShifted || progress >= UPSHIFT_BEFORE) return false;
  const recent = samples.filter((s) => now - s.at <= SLOW_FOR_MS);
  // Need a full window of evidence, not one bad reading.
  if (!samples.length || now - samples[0].at < SLOW_FOR_MS || recent.length < 3) return false;
  const speeds = recent.map((s) => s.speed ?? 0);
  const avg = speeds.reduce((a, b) => a + b, 0) / speeds.length;
  return avg < SLOW_SPEED;
}

const PERMANENT =
  /private|sign[ -]?in|log ?in|login|unsupported url|is not available|video unavailable|content isn't available|removed|copyright|age[- ]restricted|confirm your age|members[- ]only|no video|does not contain|error 404|cancel/i;
const TRANSIENT =
  /timed? ?out|timeout|connection|reset by peer|network|unreachable|temporar|unable to download|giving up|incomplete|eof|broken pipe|ssl|http error 5\d\d|http error 429|http error 403.*fragment|fragment.*http error 403|did not get any data|read error/i;

/**
 * True when a failure looks like the network, not the link: worth retrying in
 * Steady rather than reporting straight away.
 */
export function isTransientError(message: string | null | undefined): boolean {
  if (!message) return false;
  if (PERMANENT.test(message)) return false;
  return TRANSIENT.test(message);
}
