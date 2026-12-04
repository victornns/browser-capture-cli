import { describe, expect, it } from 'vitest';
import type {
  CaptureResult,
  ConvertImageResult,
  CrawlResult,
  FileResult,
  ProgressEvent,
  ScreenshotOutcome,
  ViewportSize,
} from '../../src/index.js';
import {
  createReporter,
  describeExports,
  describeOutcomes,
  describeViewport,
} from '../../src/cli/reporter.js';

const URL_ = 'https://m2bpro.com.br/';

const success = (format: 'png' | 'webp' | 'avif', width: number, height: number): FileResult => ({
  url: URL_,
  viewport: 'mobile',
  format,
  path: `/out/x.${format}`,
  relativePath: `x.${format}`,
  status: 'success',
  width,
  height,
  bytes: 1,
  replaced: false,
});
const kept = (format: 'png' | 'webp'): FileResult => ({
  url: URL_,
  viewport: 'mobile',
  format,
  path: `/out/x.${format}`,
  relativePath: `x.${format}`,
  status: 'skipped',
  reason: 'exists',
  bytes: 1,
});
const failed = (format: 'png' | 'webp'): FileResult => ({
  url: URL_,
  viewport: 'mobile',
  format,
  path: `/out/x.${format}`,
  relativePath: `x.${format}`,
  status: 'failed',
  error: { code: 'EXPORT_FAILED', message: 'disk full' },
});

const MOBILE: ViewportSize = {
  width: 420,
  height: 932,
  deviceScaleFactor: 2,
  outputScaleFactor: 2,
};

/** The line the reporter writes for one screenshot (and its warnings). */
function screenshotLines(
  files: FileResult[],
  options: {
    viewportSize?: ViewportSize;
    outcome?: Partial<ScreenshotOutcome>;
    index?: number;
    total?: number;
  } = {}
): string {
  let text = '';
  const reporter = createReporter((chunk) => (text += chunk));
  const first = files.find((f) => f.status === 'success');
  const result = {
    url: URL_,
    viewport: 'mobile',
    durationMs: 1,
    attempts: 1,
    files,
    warnings: [],
    blockedRequests: [],
    ok: true,
    status: 'success',
    path: '/out/x.png',
    ...(first?.status === 'success' ? { width: first.width, height: first.height } : {}),
    ...options.outcome,
  } as ScreenshotOutcome;
  const event: ProgressEvent = {
    type: 'screenshot',
    result,
    index: options.index ?? 1,
    total: options.total ?? 4,
    jobIndex: 0,
    viewportSize: options.viewportSize ?? MOBILE,
  };
  reporter.onProgress(event);
  return text;
}

describe('describeViewport', () => {
  it('states the CSS viewport and the capture scale, always', () => {
    expect(describeViewport(MOBILE)).toBe('420×932 @2x');
    expect(describeViewport({ ...MOBILE, deviceScaleFactor: 1, outputScaleFactor: 1 })).toBe(
      '420×932 @1x'
    );
    expect(describeViewport({ ...MOBILE, deviceScaleFactor: 1.5, outputScaleFactor: 1.5 })).toBe(
      '420×932 @1.5x'
    );
  });

  it('adds the output scale when the files were downscaled', () => {
    expect(describeViewport({ ...MOBILE, deviceScaleFactor: 3, outputScaleFactor: 1 })).toBe(
      '420×932 @3x (out 1x)'
    );
  });
});

describe('describeExports', () => {
  it('lists the physical size once for formats that share it, in format order', () => {
    const files = (['png', 'webp', 'avif'] as const).map((f) => ({
      format: f,
      width: 840,
      height: 6852,
    }));
    expect(describeExports(files)).toBe('840×6852 px [png, webp, avif]');
  });

  it('groups formats cropped to their maximum dimension apart from the others', () => {
    expect(
      describeExports([
        { format: 'png', width: 840, height: 20_000 },
        { format: 'webp', width: 840, height: 16_383 },
        { format: 'avif', width: 840, height: 16_383 },
      ])
    ).toBe('840×20000 px [png], 840×16383 px [webp, avif]');
  });

  it('is empty when nothing was written', () => {
    expect(describeExports([])).toBe('');
  });
});

describe('progress of a screenshot', () => {
  it('shows the CSS viewport, the scale and the exported physical size', () => {
    expect(
      screenshotLines([
        success('png', 840, 6852),
        success('webp', 840, 6852),
        success('avif', 840, 6852),
      ])
    ).toBe(
      '[1/4] (25%) https://m2bpro.com.br/ (mobile) 420×932 @2x → 840×6852 px [png, webp, avif]\n'
    );
  });

  it('shows the real size of a viewport-only capture', () => {
    expect(screenshotLines([success('png', 840, 1864)])).toContain(
      '(mobile) 420×932 @2x → 840×1864 px [png]'
    );
  });

  it('shows the exported size, not the capture size, when the output is downscaled', () => {
    const viewportSize = { width: 1440, height: 900, deviceScaleFactor: 3, outputScaleFactor: 1 };
    expect(
      screenshotLines([success('png', 1440, 3000)], {
        viewportSize,
        outcome: { width: 4320, height: 9000 }, // the capture, before the downscale
      })
    ).toContain('(mobile) 1440×900 @3x (out 1x) → 1440×3000 px [png]');
  });

  it('shows each format cropped by its own limit', () => {
    expect(screenshotLines([success('png', 840, 20_000), success('webp', 840, 16_383)])).toContain(
      '→ 840×20000 px [png], 840×16383 px [webp]'
    );
  });

  it('shows no physical size when every file was kept', () => {
    const line = screenshotLines([kept('png'), kept('webp')], {
      outcome: { status: 'skipped', width: undefined, height: undefined },
    });
    expect(line).toBe(
      '[1/4] (25%) https://m2bpro.com.br/ (mobile) 420×932 @2x (2 existing file(s) kept) SKIPPED: already captured\n'
    );
  });

  it('shows only what was written when a capture partly fails, and failures keep the viewport', () => {
    const partial = screenshotLines([success('png', 840, 6852), failed('webp')], {
      outcome: {
        ok: false,
        status: 'partial',
        error: { code: 'EXPORT_FAILED', message: 'webp: disk full' },
      },
    });
    expect(partial).toBe(
      '[1/4] (25%) https://m2bpro.com.br/ (mobile) 420×932 @2x → 840×6852 px [png] PARTIAL: webp: disk full\n'
    );

    const none = screenshotLines([failed('png')], {
      outcome: {
        ok: false,
        status: 'failed',
        width: undefined,
        height: undefined,
        error: { code: 'NAVIGATION_FAILED', message: 'net::ERR_CONNECTION_REFUSED' },
      },
    });
    expect(none).toBe(
      '[1/4] (25%) https://m2bpro.com.br/ (mobile) 420×932 @2x FAILED: net::ERR_CONNECTION_REFUSED\n'
    );
  });
});

describe('progress of a conversion', () => {
  const lines = (result: Partial<ConvertImageResult>): string => {
    let text = '';
    const reporter = createReporter((chunk) => (text += chunk));
    reporter.onConvertProgress({
      type: 'image',
      index: 1,
      total: 2,
      result: {
        source: '/in/a.png',
        status: 'success',
        ok: true,
        durationMs: 1,
        files: [],
        warnings: [],
        ...result,
      } as ConvertImageResult,
    });
    return text;
  };
  const written = (format: 'png' | 'webp', width: number, height: number) => {
    const { url: _url, viewport: _viewport, ...file } = success(format, width, height);
    return file;
  };

  it('shows the source size and the exported physical size, like capture does', () => {
    expect(
      lines({ width: 80, height: 40, files: [written('png', 40, 20), written('webp', 40, 20)] })
    ).toBe('[1/2] (50%) /in/a.png 80×40 px → 40×20 px [png, webp]\n');
  });

  it('shows no sizes when the files were kept without decoding the source', () => {
    const { url: _url, viewport: _viewport, ...skipped } = kept('png');
    expect(lines({ status: 'skipped', files: [skipped] })).toBe(
      '[1/2] (50%) /in/a.png (1 existing file(s) kept) SKIPPED: already converted\n'
    );
  });
});

describe('summaries', () => {
  const none = { succeeded: 0, skipped: 0, failed: 0, partial: 0, cancelled: 0 };
  const capture = (stats: Partial<CaptureResult['stats']>): string => {
    let text = '';
    createReporter((chunk) => (text += chunk)).captureSummary({
      outputDir: '/out',
      run: { id: 'r', stopReason: 'completed', warnings: [] },
      durationMs: 1200,
      stats: {
        ...none,
        screenshots: 0,
        files: 0,
        filesWritten: 0,
        filesSkipped: 0,
        retries: 0,
        warnings: 0,
        rejected: 0,
        ...stats,
      },
    } as unknown as CaptureResult);
    return text;
  };

  it('counts files kept by skip as ok, and details only what is not plain success', () => {
    expect(describeOutcomes({ ...none, succeeded: 4 }, 4)).toBe('4/4 ok');
    expect(describeOutcomes({ ...none, skipped: 2 }, 2)).toBe('2/2 ok (2 skipped)');
    expect(
      describeOutcomes({ succeeded: 1, skipped: 0, failed: 5, partial: 1, cancelled: 1 }, 6)
    ).toBe('1/6 ok (1 partial, 3 failed, 1 cancelled)');
  });

  it('does not report a run where everything was kept as zero successes', () => {
    expect(capture({ screenshots: 2, skipped: 2, files: 4, filesSkipped: 4 })).toBe(
      '\nScreenshots: 2/2 ok (2 skipped), files: 0/4 written (4 kept) in 1.2s\nOutput: /out\n'
    );
  });

  it('says so when nothing ran, without empty counts or an output directory', () => {
    expect(capture({ rejected: 2 })).toBe('\nNo screenshots taken, 2 URL(s) rejected in 1.2s\n');
  });

  it('counts skipped crawl URLs like the per-target lines, not only the listed ones', () => {
    let text = '';
    createReporter((chunk) => (text += chunk)).crawlSummary({
      pages: [{}, {}],
      errors: [{}],
      skipped: [{}, {}], // only some reasons are listed one by one
      warnings: [],
      rejected: [],
      durationMs: 500,
      stats: { skipped: { 'non-html': 2, 'out-of-scope': 1, 'path-filter': 1, duplicate: 9 } },
    } as unknown as CrawlResult);
    expect(text).toBe('\nCrawl: 2 page(s) found, 1 error(s), 4 skipped in 0.5s\n');
  });
});
