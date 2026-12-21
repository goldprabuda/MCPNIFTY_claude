'use strict';

/**
 * Clip renderer: payload JSON -> SVG frames -> PNG (rsvg-convert) -> MP4 (ffmpeg).
 *
 *   node video/render.js --scene signal --in payload.json --out out/clip.mp4
 *
 * Why this toolchain and not a headless browser: rsvg-convert + ffmpeg install
 * on GitHub's ubuntu-latest in about five seconds
 * (`apt-get install -y librsvg2-bin ffmpeg`), where Playwright pulls ~300 MB.
 * For fixed-layout data cards there is nothing a browser buys us.
 *
 * Output is H.264 yuv420p with +faststart — Telegram will not inline-play a
 * video without yuv420p, it shows it as a file attachment instead.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const SCENES = {
  signal: require('./scenes/signal'),
  oiflow: require('./scenes/oiflow'),
};

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

function have(bin) {
  return spawnSync('which', [bin]).status === 0;
}

function renderFrames(scene, payload, dir, totalFrames, onProgress) {
  const width = scene.W;
  for (let f = 0; f < totalFrames; f++) {
    const svg = scene.frameSvg(f, payload);
    const svgPath = path.join(dir, 'frame.svg');
    const pngPath = path.join(dir, `f${String(f).padStart(5, '0')}.png`);
    fs.writeFileSync(svgPath, svg);

    const res = spawnSync('rsvg-convert', ['-w', String(width), '-o', pngPath, svgPath], { encoding: 'utf8' });
    if (res.status !== 0) {
      throw new Error(`rsvg-convert failed on frame ${f}: ${res.stderr || res.error}`);
    }
    if (onProgress && f % 30 === 0) onProgress(f, totalFrames);
  }
  fs.rmSync(path.join(dir, 'frame.svg'), { force: true });
}

function encode(dir, fps, out) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const res = spawnSync(
    'ffmpeg',
    [
      '-y',
      '-framerate', String(fps),
      '-i', path.join(dir, 'f%05d.png'),
      '-c:v', 'libx264',
      '-preset', 'medium',
      '-crf', '20',
      // yuv420p is mandatory for Telegram inline playback.
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      out,
    ],
    { encoding: 'utf8' }
  );
  if (res.status !== 0) throw new Error(`ffmpeg failed: ${res.stderr ? res.stderr.slice(-1200) : res.error}`);
}

function main() {
  const sceneName = arg('scene', 'signal');
  const inPath = arg('in');
  const outPath = arg('out', `out/${sceneName}.mp4`);
  const keepFrames = process.argv.includes('--keep-frames');

  const scene = SCENES[sceneName];
  if (!scene) {
    console.error(`Unknown scene "${sceneName}". Available: ${Object.keys(SCENES).join(', ')}`);
    process.exit(2);
  }
  if (!inPath || !fs.existsSync(inPath)) {
    console.error(`--in <payload.json> is required and must exist (got: ${inPath})`);
    process.exit(2);
  }
  for (const bin of ['rsvg-convert', 'ffmpeg']) {
    if (!have(bin)) {
      console.error(`Missing "${bin}". On Ubuntu: sudo apt-get install -y librsvg2-bin ffmpeg`);
      process.exit(3);
    }
  }

  const payload = JSON.parse(fs.readFileSync(inPath, 'utf8'));
  const seconds = typeof scene.durationFor === 'function' ? scene.durationFor(payload) : scene.DURATION;
  const totalFrames = Math.round(seconds * scene.FPS);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `clip-${sceneName}-`));
  const started = Date.now();
  console.log(`[render] ${sceneName}  ${scene.W}x${scene.H}  ${scene.FPS}fps  ${seconds.toFixed(1)}s  ${totalFrames} frames`);

  try {
    renderFrames(scene, payload, dir, totalFrames, (f, t) =>
      console.log(`[render] frame ${f}/${t}  (${Math.round((f / t) * 100)}%)`)
    );
    encode(dir, scene.FPS, outPath);
    const kb = Math.round(fs.statSync(outPath).size / 1024);
    console.log(`[render] done in ${((Date.now() - started) / 1000).toFixed(1)}s  ->  ${outPath}  (${kb} KB)`);
  } finally {
    if (keepFrames) console.log(`[render] frames kept in ${dir}`);
    else fs.rmSync(dir, { recursive: true, force: true });
  }
}

if (require.main === module) main();

module.exports = { SCENES, renderFrames, encode };
