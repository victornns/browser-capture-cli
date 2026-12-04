import type {
  CaptureResult,
  ConvertFileResult,
  ConvertProgressEvent,
  ConvertResult,
  CrawlResult,
  FileResult,
  ProgressEvent,
  ViewportSize,
} from '../index.js';
import { redactText } from '../security/redact.js';

/**
 * The viewport as configured, then how it becomes pixels: `420×932 @2x` is a 420×932 CSS viewport
 * captured at 2×; `1440×900 @3x (out 1x)` was captured at 3× and exported at 1×. The scale is
 * always shown, so a physical size can never be mistaken for a CSS size.
 */
export function describeViewport(size: ViewportSize): string {
  const output =
    size.outputScaleFactor === size.deviceScaleFactor ? '' : ` (out ${size.outputScaleFactor}x)`;
  return `${size.width}×${size.height} @${size.deviceScaleFactor}x${output}`;
}

/**
 * Dimensions of the files that were written, in physical pixels, grouped by size in format
 * order: `840×6852 px [png, webp, avif]`. Formats cropped to their maximum dimension differ from
 * the others and form their own group: `840×20000 px [png], 840×16383 px [webp, avif]`.
 * Empty when nothing was written.
 */
export function describeExports(
  files: ReadonlyArray<{ format: string; width: number; height: number }>
): string {
  const groups = new Map<string, string[]>();
  for (const { format, width, height } of files) {
    const size = `${width}×${height} px`;
    groups.set(size, [...(groups.get(size) ?? []), format]);
  }
  return [...groups].map(([size, formats]) => `${size} [${formats.join(', ')}]`).join(', ');
}

/**
 * Outcome counts of a run: `4/4 ok`, `2/2 ok (2 skipped)`, `1/6 ok (1 partial, 4 failed)`.
 * Items kept by `existingFiles: skip` are up to date, so they count as ok.
 */
export function describeOutcomes(
  stats: { succeeded: number; skipped: number; failed: number; partial: number; cancelled: number },
  total: number
): string {
  const failed = stats.failed - stats.partial - stats.cancelled;
  const details = [
    stats.skipped ? `${stats.skipped} skipped` : '',
    stats.partial ? `${stats.partial} partial` : '',
    failed ? `${failed} failed` : '',
    stats.cancelled ? `${stats.cancelled} cancelled` : '',
  ].filter(Boolean);
  const ok = stats.succeeded + stats.skipped;
  return `${ok}/${total} ok${details.length ? ` (${details.join(', ')})` : ''}`;
}

/** Skipped URLs per reason, without duplicates (every link to a known URL is one). */
function skippedByReason(skipped: Partial<Record<string, number>>): Array<[string, number]> {
  return Object.entries(skipped).flatMap(([reason, count]) =>
    reason !== 'duplicate' && count ? [[reason, count] as [string, number]] : []
  );
}

/** The files a run wrote (success), with their dimensions. */
function writtenFiles(files: ReadonlyArray<FileResult | ConvertFileResult>) {
  return files.flatMap((file) =>
    file.status === 'success'
      ? [{ format: file.format, width: file.width, height: file.height }]
      : []
  );
}

/**
 * Terminal output for the CLI. Progress and summaries go to stderr. Credentials and
 * sensitive query parameter values in URLs are redacted (CI logs are often shared).
 */
export function createReporter(output: (text: string) => void) {
  const write = (text: string) => output(redactText(text));
  const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

  return {
    onProgress(event: ProgressEvent): void {
      switch (event.type) {
        case 'target:rejected':
          write(`[rejected] ${event.rejection.input}: ${event.rejection.error.message}\n`);
          break;
        case 'crawl:page': {
          const { page } = event;
          const redirected = page.requestedUrl !== page.url ? ` (from ${page.requestedUrl})` : '';
          write(`[crawl] ${page.url}${redirected} [${page.source}, depth ${page.depth}]\n`);
          break;
        }
        case 'crawl:error':
          write(`[crawl] FAILED ${event.failure.url}: ${event.failure.error.message}\n`);
          break;
        case 'retry':
          write(
            `    retry ${event.url} (${event.viewport}) in ${event.delayMs}ms after: ${event.error.message}\n`
          );
          break;
        case 'manifest':
          write(`Manifest: ${event.path}\n`);
          break;
        case 'crawl:warning':
          write(`[crawl] warning ${event.warning.code}: ${event.warning.message}\n`);
          break;
        case 'crawl:done': {
          const { summary } = event;
          const skipped = skippedByReason(summary.stats.skipped)
            .map(([reason, count]) => `${reason} ${count}`)
            .join(', ');
          write(
            `[crawl] ${summary.seed}: ${summary.stats.pages} page(s), stop: ${summary.stopReason}, ` +
              `strategy: ${summary.strategy}, robots.txt: ${summary.robots}` +
              (summary.sitemaps.length ? `, sitemaps: ${summary.sitemaps.length}` : '') +
              (skipped ? `, skipped: ${skipped}` : '') +
              '\n'
          );
          break;
        }
        case 'screenshot': {
          const { result, index, total } = event;
          const percent = Math.round((index / total) * 100);
          const written = describeExports(writtenFiles(result.files));
          const kept = result.files.filter((file) => file.status === 'skipped').length;
          const status = result.ok
            ? ''
            : ` ${result.status.toUpperCase()}: ${result.error.message}`;
          write(
            `[${index}/${total}] (${percent}%) ${result.url} (${result.viewport}) ` +
              describeViewport(event.viewportSize) +
              (written ? ` → ${written}` : '') +
              (kept ? ` (${kept} existing file(s) kept)` : '') +
              (result.attempts > 1 ? ` after ${result.attempts} attempts` : '') +
              (result.status === 'skipped' ? ' SKIPPED: already captured' : status) +
              '\n'
          );
          for (const warning of result.warnings) {
            write(`    warning ${warning.code}: ${warning.message}\n`);
          }
          break;
        }
      }
    },

    captureSummary(result: CaptureResult): void {
      const { stats } = result;
      const ran = stats.screenshots > 0;
      write(
        (ran
          ? `\nScreenshots: ${describeOutcomes(stats, stats.screenshots)}` +
            `, files: ${stats.filesWritten}/${stats.files} written` +
            (stats.filesSkipped ? ` (${stats.filesSkipped} kept)` : '')
          : '\nNo screenshots taken') +
          (stats.retries ? `, ${stats.retries} retr${stats.retries === 1 ? 'y' : 'ies'}` : '') +
          (result.run.stopReason !== 'completed' ? `, stopped: ${result.run.stopReason}` : '') +
          (stats.warnings ? `, ${stats.warnings} with warnings` : '') +
          (stats.rejected ? `, ${stats.rejected} URL(s) rejected` : '') +
          (result.crawl?.errors.length ? `, ${result.crawl.errors.length} crawl error(s)` : '') +
          ` in ${seconds(result.durationMs)}\n` +
          (ran ? `Output: ${result.outputDir}\n` : '')
      );
      for (const warning of result.run.warnings)
        write(`warning ${warning.code}: ${warning.message}\n`);
    },

    onConvertProgress(event: ConvertProgressEvent): void {
      switch (event.type) {
        case 'input:rejected':
          write(`[rejected] ${event.rejection.input}: ${event.rejection.error.message}\n`);
          break;
        case 'manifest':
          write(`Manifest: ${event.path}\n`);
          break;
        case 'image': {
          const { result, index, total } = event;
          const percent = Math.round((index / total) * 100);
          const written = describeExports(writtenFiles(result.files));
          const kept = result.files.filter((file) => file.status === 'skipped').length;
          // The source's size is in physical pixels, like the files'; nothing is known of its CSS size.
          const source = result.width !== undefined ? ` ${result.width}×${result.height} px` : '';
          write(
            `[${index}/${total}] (${percent}%) ${result.source}${source}` +
              (written ? ` → ${written}` : '') +
              (kept ? ` (${kept} existing file(s) kept)` : '') +
              (result.status === 'skipped' ? ' SKIPPED: already converted' : '') +
              (result.ok ? '' : ` ${result.status.toUpperCase()}: ${result.error?.message}`) +
              '\n'
          );
          for (const warning of result.warnings) {
            write(`    warning ${warning.code}: ${warning.message}\n`);
          }
          break;
        }
      }
    },

    convertSummary(result: ConvertResult): void {
      const { stats } = result;
      const ran = stats.images > 0;
      write(
        (ran
          ? `\nImages: ${describeOutcomes(stats, stats.images)}` +
            `, files: ${stats.filesWritten}/${stats.files} written` +
            (stats.filesSkipped ? ` (${stats.filesSkipped} kept)` : '')
          : '\nNo images converted') +
          (stats.warnings ? `, ${stats.warnings} with warnings` : '') +
          (stats.rejected ? `, ${stats.rejected} input(s) rejected` : '') +
          ` in ${seconds(result.durationMs)}\n` +
          (ran ? `Output: ${result.outputDir}\n` : '')
      );
      for (const warning of result.run.warnings)
        write(`warning ${warning.code}: ${warning.message}\n`);
    },

    crawlSummary(result: CrawlResult, destination?: string): void {
      // Counted like the per-target lines (`result.skipped` only lists some reasons).
      const skipped = skippedByReason(result.stats.skipped).reduce((sum, [, n]) => sum + n, 0);
      write(
        `\nCrawl: ${result.pages.length} page(s) found` +
          (result.errors.length ? `, ${result.errors.length} error(s)` : '') +
          (skipped ? `, ${skipped} skipped` : '') +
          (result.warnings.length ? `, ${result.warnings.length} warning(s)` : '') +
          (result.rejected.length ? `, ${result.rejected.length} URL(s) rejected` : '') +
          ` in ${seconds(result.durationMs)}` +
          (destination ? `\nSaved to: ${destination}` : '') +
          '\n'
      );
    },
  };
}
