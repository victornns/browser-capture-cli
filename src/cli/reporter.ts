import type { CaptureResult, CrawlResult, ProgressEvent } from '../index.js';

/**
 * Terminal output for the CLI. Progress and summaries go to stderr.
 */
export function createReporter(write: (text: string) => void) {
  const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

  return {
    onProgress(event: ProgressEvent): void {
      switch (event.type) {
        case 'target:rejected':
          write(`[rejected] ${event.rejection.input}: ${event.rejection.error.message}\n`);
          break;
        case 'crawl:page':
          write(`[crawl] ${event.page.url} (depth ${event.page.depth})\n`);
          break;
        case 'crawl:error':
          write(`[crawl] FAILED ${event.failure.url}: ${event.failure.error.message}\n`);
          break;
        case 'screenshot': {
          const { result, index, total } = event;
          const percent = Math.round((index / total) * 100);
          const written = result.files
            .filter((file) => file.status === 'success')
            .map((file) => file.format);
          const size = result.width !== undefined ? ` ${result.width}×${result.height}` : '';
          const status = result.ok
            ? ''
            : ` ${result.status.toUpperCase()}: ${result.error.message}`;
          write(
            `[${index}/${total}] (${percent}%) ${result.url} (${result.viewport})${size}` +
              (written.length ? ` [${written.join(', ')}]` : '') +
              `${status}\n`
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
          `, files: ${stats.filesWritten}/${stats.files} written` +
          (stats.warnings ? `, ${stats.warnings} with warnings` : '') +
          (stats.rejected ? `, ${stats.rejected} URL(s) rejected` : '') +
          (result.crawl?.errors.length ? `, ${result.crawl.errors.length} crawl error(s)` : '') +
          ` in ${seconds(result.durationMs)}\nOutput: ${result.outputDir}\n`
      );
    },

    crawlSummary(result: CrawlResult, destination?: string): void {
      write(
        `\nCrawl: ${result.pages.length} page(s) found` +
          (result.errors.length ? `, ${result.errors.length} error(s)` : '') +
          (result.rejected.length ? `, ${result.rejected.length} URL(s) rejected` : '') +
          ` in ${seconds(result.durationMs)}` +
          (destination ? `\nSaved to: ${destination}` : '') +
          '\n'
      );
    },
  };
}
