# ezjww（ブラウザ用 wasm）

- 出どころ: https://github.com/monozukuri-ai/ezjww （MIT ライセンス、LICENSE を同梱）
- 版: undefined（タグ v0.7.13、コミット 020d5227a98283af6ea349503ca9944989feefb7）
- 作り方: `node scripts/vendor-ezjww.mjs`（crates/ezjww-wasm を wasm32 でビルドし、wasm-bindgen --target web で生成）
- このフォルダのファイルは生成物。手で書き換えない。
