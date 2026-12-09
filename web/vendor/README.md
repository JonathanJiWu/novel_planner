# Vendored libraries

- `supabase.js`: [@supabase/supabase-js](https://github.com/supabase/supabase-js) 2.118.0, the UMD build
  (`dist/umd/supabase.js` from the npm package, unmodified; MIT license in `LICENSE-supabase-js.txt`).
  SHA-384: `TcHRA3zBbn+Lexh5n+Oil4guNPOS3rjNDpGRAN46u/s/mB2IZ50ceC6TYDU2yvgK` (the same file and hash the account server loads from jsDelivr).
  Loaded only when `web/supabase-config.json` turns on accounts, so the website and the Android app
  can sign in and sync without depending on a CDN.
