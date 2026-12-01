/**
 * ezjww（JWW 読み取りライブラリ、MIT）のブラウザ用 wasm を作り、src/vendor/ezjww/ に置く（v2.9.0）。
 *
 * ezjww の npm 版は Node.js 専用（wasm を fs で読む）なので、ソースからブラウザ用（--target web）に作り直す。
 * 作ったファイルは git で管理するので、ふだんのビルドや GitHub Actions に Rust は要らない。
 * ezjww の版を上げるときだけ、このスクリプトを実行する。
 *
 * 必要なもの（Windows）:
 *   - Rust（rustup）: RUSTUP_HOME / CARGO_HOME を D:\tools\rust 以下に設定済み。既定は stable-x86_64-pc-windows-msvc
 *   - wasm32-unknown-unknown ターゲット: `rustup target add wasm32-unknown-unknown`
 *   - wasm-bindgen-cli: ezjww の Cargo.lock の wasm-bindgen と同じ版（v0.7.13 は 0.2.122）
 *       `cargo install wasm-bindgen-cli --version 0.2.122 --locked`
 *   - Visual Studio Build Tools（C++）: MSVC 版の Rust のリンカ
 *
 * 使い方: node scripts/vendor-ezjww.mjs [タグ（既定 v0.7.13）]
 *
 * ソースは .cache/ezjww-src（git 管理外）に取得する。ビルドの中間ファイルは CARGO_TARGET_DIR
 * （既定 D:\tools\rust\build\ezjww）に置く。GNU 版のリンカは日本語を含むパスに出力できないため、
 * 作業フォルダの外の英字のパスにしている。
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const TAG = process.argv[2] ?? 'v0.7.13';
const ROOT = path.resolve(import.meta.dirname, '..');
const SRC = path.join(ROOT, '.cache', 'ezjww-src');
const OUT = path.join(ROOT, 'src', 'vendor', 'ezjww');
const TARGET_DIR = process.env.CARGO_TARGET_DIR ?? 'D:\\tools\\rust\\build\\ezjww';

const run = (cmd, args, cwd = ROOT) => {
  console.log(`> ${cmd} ${args.join(' ')}`);
  execFileSync(cmd, args, { cwd, stdio: 'inherit', env: { ...process.env, CARGO_TARGET_DIR: TARGET_DIR } });
};

// 1. ソースの取得（タグに固定）
if (!existsSync(SRC)) {
  mkdirSync(path.dirname(SRC), { recursive: true });
  run('git', ['clone', 'https://github.com/monozukuri-ai/ezjww.git', SRC]);
}
run('git', ['fetch', '--tags'], SRC);
run('git', ['checkout', '--quiet', TAG], SRC);

// 2. wasm のビルド
run('cargo', ['build', '--release', '--locked', '--target', 'wasm32-unknown-unknown', '-p', 'ezjww-wasm'], SRC);
const wasm = path.join(TARGET_DIR, 'wasm32-unknown-unknown', 'release', 'ezjww_wasm.wasm');

// 3. ブラウザ用の読み込みコード（ES モジュール）を生成
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
run('wasm-bindgen', ['--target', 'web', '--out-dir', OUT, '--out-name', 'ezjww_wasm', wasm]);

// 4. ライセンスと出どころの記録
copyFileSync(path.join(SRC, 'LICENSE'), path.join(OUT, 'LICENSE'));
const version = /^version\s*=\s*"([^"]+)"/m.exec(
  readFileSync(path.join(SRC, 'crates', 'ezjww-wasm', 'Cargo.toml'), 'utf8'),
)?.[1];
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: SRC }).toString().trim();
writeFileSync(
  path.join(OUT, 'SOURCE.md'),
  [
    '# ezjww（ブラウザ用 wasm）',
    '',
    `- 出どころ: https://github.com/monozukuri-ai/ezjww （MIT ライセンス、LICENSE を同梱）`,
    `- 版: ${version}（タグ ${TAG}、コミット ${commit}）`,
    '- 作り方: `node scripts/vendor-ezjww.mjs`（crates/ezjww-wasm を wasm32 でビルドし、wasm-bindgen --target web で生成）',
    '- このフォルダのファイルは生成物。手で書き換えない。',
    '',
  ].join('\n'),
);
console.log(`done: ${OUT}`);
