import type {
  CaptureResult,
  ConvertProgressEvent,
  ConvertResult,
  CrawlResult,
  ProgressEvent,
} from '../index.js';
import { redactText } from '../security/redact.js';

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
          const skipped = Object.entries(summary.stats.skipped)
            .filter(([reason]) => reason !== 'duplicate')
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
          const written = result.files
            .filter((file) => file.status === 'success')
            .map((file) => file.format);
          const kept = result.files.filter((file) => file.status === 'skipped').length;
          const size = result.width !== undefined ? ` ${result.width}×${result.height}` : '';
          const status = result.ok
            ? ''
            : ` ${result.status.toUpperCase()}: ${result.error.message}`;
          write(
            `[${index}/${total}] (${percent}%) ${result.url} (${result.viewport})${size}` +
              (written.length ? ` [${written.join(', ')}]` : '') +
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
      write(
        `\nScreenshots: ${stats.succeeded}/${stats.screenshots} succeeded` +
          (stats.partial ? ` (${stats.partial} partial)` : '') +
          (stats.skipped ? `, ${stats.skipped} skipped` : '') +
          (stats.cancelled ? `, ${stats.cancelled} cancelled` : '') +
          `, files: ${stats.filesWritten}/${stats.files} written` +
          (stats.filesSkipped ? ` (${stats.filesSkipped} kept)` : '') +
          (stats.retries ? `, ${stats.retries} retr${stats.retries === 1 ? 'y' : 'ies'}` : '') +
          (result.run.stopReason !== 'completed' ? `, stopped: ${result.run.stopReason}` : '') +
          (stats.warnings ? `, ${stats.warnings} with warnings` : '') +
          (stats.rejected ? `, ${stats.rejected} URL(s) rejected` : '') +
          (result.crawl?.errors.length ? `, ${result.crawl.errors.length} crawl error(s)` : '') +
          ` in ${seconds(result.durationMs)}\nOutput: ${result.outputDir}\n`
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
          const written = result.files
            .filter((file) => file.status === 'success')
            .map((file) => `${file.format} ${file.width}×${file.height}`);
          const kept = result.files.filter((file) => file.status === 'skipped').length;
          write(
            `[${index}/${total}] (${percent}%) ${result.source}` +
              (written.length ? ` [${written.join(', ')}]` : '') +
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
      write(
        `\nImages: ${stats.succeeded}/${stats.images} converted` +
          (stats.partial ? ` (${stats.partial} partial)` : '') +
          (stats.skipped ? `, ${stats.skipped} skipped` : '') +
          (stats.cancelled ? `, ${stats.cancelled} cancelled` : '') +
          `, files: ${stats.filesWritten}/${stats.files} written` +
          (stats.filesSkipped ? ` (${stats.filesSkipped} kept)` : '') +
          (stats.warnings ? `, ${stats.warnings} with warnings` : '') +
          (stats.rejected ? `, ${stats.rejected} input(s) rejected` : '') +
          ` in ${seconds(result.durationMs)}\nOutput: ${result.outputDir}\n`
      );
      for (const warning of result.run.warnings)
        write(`warning ${warning.code}: ${warning.message}\n`);
    },

    crawlSummary(result: CrawlResult, destination?: string): void {
      write(
        `\nCrawl: ${result.pages.length} page(s) found` +
          (result.errors.length ? `, ${result.errors.length} error(s)` : '') +
          (result.skipped.length ? `, ${result.skipped.length} skipped` : '') +
          (result.warnings.length ? `, ${result.warnings.length} warning(s)` : '') +
          (result.rejected.length ? `, ${result.rejected.length} URL(s) rejected` : '') +
          ` in ${seconds(result.durationMs)}` +
          (destination ? `\nSaved to: ${destination}` : '') +
          '\n'
      );
    },
  };
}
