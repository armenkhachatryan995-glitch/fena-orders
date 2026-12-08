// The video half of `npm run e2e:video` (see scripts/e2e.mjs): empties
// `videos/` before the run, and afterwards copies each test's video there
// under a readable name, adds an .mp4 copy when ffmpeg is installed (QuickTime
// cannot play .webm), and writes videos/index.html to watch them all.
//
// Which video belongs to which test comes from Playwright's JSON report
// (videos/.report.json, configured in apps/web/playwright.config.ts). The
// title and the paragraph of each video are the test's title and its
// `video` annotation, so they live next to the steps they describe.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';

const dirOf = (root) => resolve(root, 'videos');

export function prepareVideoDir(root) {
  rmSync(dirOf(root), { recursive: true, force: true });
  mkdirSync(dirOf(root), { recursive: true });
}

/** True when `command -version` runs: ffmpeg and ffprobe are optional. */
function has(command) {
  const result = spawnSync(command, ['-version'], { stdio: 'ignore' });
  return !result.error && result.status === 0;
}

function durationSeconds(file) {
  const result = spawnSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file],
    { encoding: 'utf8' },
  );
  const seconds = Number.parseFloat(result.stdout);
  return Number.isFinite(seconds) ? Math.round(seconds) : null;
}

function* specsOf(suite) {
  for (const spec of suite.specs ?? []) yield spec;
  for (const child of suite.suites ?? []) yield* specsOf(child);
}

const escapeHtml = (text) =>
  String(text).replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char],
  );

export function collectVideos(root) {
  const dir = dirOf(root);
  const reportFile = resolve(dir, '.report.json');
  if (!existsSync(reportFile)) {
    console.error('No Playwright report in videos/: no videos collected.');
    return;
  }
  const report = JSON.parse(readFileSync(reportFile, 'utf8'));
  const ffmpeg = has('ffmpeg');
  const ffprobe = has('ffprobe');

  const videos = [];
  for (const suite of report.suites ?? []) {
    for (const spec of specsOf(suite)) {
      const base = basename(spec.file).replace(/\.spec\.ts$/, '');
      for (const test of spec.tests) {
        const result = test.results.at(-1);
        if (!result || result.status === 'skipped') continue;
        const description =
          test.annotations?.find((annotation) => annotation.type === 'video')?.description ?? '';
        for (const attachment of result.attachments ?? []) {
          if (!attachment.contentType?.startsWith('video/') || !attachment.path) continue;
          if (!existsSync(attachment.path)) continue;
          const suffix =
            attachment.name === 'video' ? '' : `-${attachment.name.replace(/^video-/, '')}`;
          const name = `${base}${suffix}`;
          copyFileSync(attachment.path, resolve(dir, `${name}.webm`));
          videos.push({ name, title: spec.title, description, status: result.status });
        }
      }
    }
  }
  videos.sort((a, b) => a.name.localeCompare(b.name));

  for (const video of videos) {
    const webm = resolve(dir, `${video.name}.webm`);
    if (ffmpeg) {
      const converted = spawnSync(
        'ffmpeg',
        [
          '-y',
          '-loglevel',
          'error',
          '-i',
          webm,
          '-c:v',
          'libx264',
          '-pix_fmt',
          'yuv420p',
          '-crf',
          '23',
          '-preset',
          'veryfast',
          '-movflags',
          '+faststart',
          resolve(dir, `${video.name}.mp4`),
        ],
        { stdio: 'inherit' },
      );
      video.mp4 = converted.status === 0;
    }
    if (ffprobe)
      video.seconds = durationSeconds(video.mp4 ? resolve(dir, `${video.name}.mp4`) : webm);
  }

  writeFileSync(resolve(dir, 'index.html'), gallery(videos, ffmpeg));
  console.warn(`\n${videos.length} videos in ${dir} (open videos/index.html):`);
  for (const video of videos) {
    const length = video.seconds != null ? ` (${video.seconds}s)` : '';
    console.warn(`  ${video.name}.webm${video.mp4 ? ' + .mp4' : ''}${length}  ${video.status}`);
  }
}

function gallery(videos, ffmpeg) {
  const items = videos
    .map((video) => {
      const length =
        video.seconds != null
          ? `${Math.floor(video.seconds / 60)}:${String(video.seconds % 60).padStart(2, '0')}`
          : '';
      const failed =
        video.status === 'passed' ? '' : ' <strong class="failed">(test failed)</strong>';
      return `
    <article>
      <h2>${escapeHtml(video.name)}${failed}</h2>
      <p class="title">${escapeHtml(video.title)}${length ? ` <span>${length}</span>` : ''}</p>
      <p>${escapeHtml(video.description)}</p>
      <video controls preload="metadata">
        ${video.mp4 ? `<source src="${escapeHtml(video.name)}.mp4" type="video/mp4">` : ''}
        <source src="${escapeHtml(video.name)}.webm" type="video/webm">
      </video>
      <p class="files"><a href="${escapeHtml(video.name)}.webm">.webm</a>${
        video.mp4 ? ` · <a href="${escapeHtml(video.name)}.mp4">.mp4</a>` : ''
      }</p>
    </article>`;
    })
    .join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Orders module: demo videos</title>
<style>
  body { font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; margin: 0; background: #f5f6f8; color: #1d2330; }
  main { max-width: 1340px; margin: 0 auto; padding: 32px 24px 64px; }
  h1 { margin: 0 0 4px; }
  article { background: #fff; border-radius: 12px; padding: 20px 24px; margin-top: 24px; box-shadow: 0 1px 3px rgba(0,0,0,.08); }
  h2 { margin: 0; font-size: 18px; font-family: ui-monospace, Menlo, monospace; }
  .title { font-weight: 600; margin: 4px 0; }
  .title span, .files, .intro { color: #5b6475; font-weight: 400; }
  video { display: block; max-width: 100%; max-height: 80vh; margin-top: 12px; background: #000; border-radius: 6px; }
  .failed { color: #b42318; }
</style>
</head>
<body>
<main>
  <h1>Orders module: demo videos</h1>
  <p class="intro">Recorded by <code>npm run e2e:video</code>: each video is a Playwright test against a fresh stack,
  slowed down and captioned. ${ffmpeg ? 'Each video also has an .mp4 copy for QuickTime.' : 'The .webm files play in Chrome and Firefox.'}</p>
${items}
</main>
</body>
</html>
`;
}
