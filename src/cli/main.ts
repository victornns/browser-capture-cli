#!/usr/bin/env node
import { EXIT, runCli } from './program.js';

const controller = new AbortController();
let interrupted = false;

const onSignal = (signal: NodeJS.Signals) => {
  if (interrupted) process.exit(EXIT.INTERRUPTED);
  interrupted = true;
  process.stderr.write(`\nReceived ${signal}, closing the browser... (repeat to force)\n`);
  controller.abort();
};

process.on('SIGINT', onSignal);
process.on('SIGTERM', onSignal);

process.exitCode = await runCli(process.argv.slice(2), {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  signal: controller.signal,
});

process.off('SIGINT', onSignal);
process.off('SIGTERM', onSignal);

if (process.exitCode === EXIT.INTERRUPTED) {
  // Everything is closed, but Puppeteer can still hold a timer (up to 30 s) for a page whose
  // context the interruption closed while it was being created: do not wait for it. The timer
  // is unref'd, so a process that is already idle exits at once.
  setTimeout(() => process.exit(), 500).unref();
}
