# Contributing

Thanks for helping improve **Wheelbarrow (小推车, `wheelbarrowforall`)**!

## Development Setup

Requires Node.js `>= 22.5.0`.

```bash
npm install
npm run typecheck
npm run build
npm run license-check
npm test
npm run test:dist
```

## Guidelines

1. **Zero runtime dependencies**: Keep runtime code strictly on Node.js built-ins. Any new `devDependency` must use an OSI-permissive license (`MIT`, `Apache-2.0`, `BSD-2-Clause`, `BSD-3-Clause`, `ISC`) and pass `npm run license-check`.
2. **Minimal prior & local-first**: Never add hardcoded sampling weights or cloud telemetry. Record facts objectively.
3. **Never touch user `.git/`**: All snapshot logic must stay isolated in `<dataDir>/shadows/`.
4. **No secret leakage**: Scrub before persisting blobs and keep `.env`/key files excluded from snapshots.
5. **Erasable TypeScript syntax**: Avoid `enum`, `namespace`, and parameter properties so files remain compatible with Node native type-stripping.
