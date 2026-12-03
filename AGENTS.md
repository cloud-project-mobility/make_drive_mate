# DriveMate maintenance notes

- The app is React Native / Expo SDK 57. Preserve iOS, Android, and web compatibility. Use `npx expo install` with versions matching SDK 57 for native packages.
- User-facing copy is Korean. Keep sample data, estimated routes, local storage, and disconnected integrations explicit. Never simulate a successful cloud login or a live GPS fix.
- Business invariants live in `src/domain/`; UI must use `useApp` and validated actions. Never mutate state directly or start GPS without a user action.
- Root owns the recording lifecycle so navigation cannot silently lose a session. Web and native foreground fallback pause when hidden. Explicitly started native trips may continue through the registered background-location task only after the required device permission. Keep one GPS writer, a garage/vehicle-bound durable journal, and stop/drain the task before finish or cancel. Persist a completed trip before clearing its journal and add its distance to the bound vehicle only once. See `docs/implementations/background-location/README.md`.
- When removing plans or vehicles, cancel associated native notifications before deleting data. Restore/reset require explicit confirmation and cannot replace an active recording.
- Keep decorative icons hidden from accessibility. Provide text labels and at least 44px interactive targets. Verify 360px and desktop layouts.
- Run `npm run check`, relevant Playwright cases, and Expo export after material changes. Do not claim native device verification from browser tests or bundle export alone.
- Preserve source provenance and evidence in `docs/`. Do not commit generated bundles, credentials, local data, or test traces with private user input.
- Google login uses verified OIDC subject identity and can request read-only Calendar consent in one flow. Keep Google credentials and tokens server-side; callbacks must never echo Google parameters or raw provider errors. Web completion requires the initiating browser's HttpOnly binding cookie; native completion requires the app's secret ticket plus a one-time return proof sent only to `drivemate://google-return`. Preserve `/api/v1/integrations/google/callback`, reject arbitrary redirects and email-only account linking, and follow `docs/implementations/google-calendar/README.md`.

- Keep Expo SDK patch dependencies and `package-lock.json` aligned with `npx expo install --check`. Fix compatibility failures with SDK-matched patch updates; do not bypass the CI check or exclude mismatched packages.

- Restore the server-validated account before opening a protected garage. Scope recovery to the issuing URL, bind the immutable Google deadline to the hash of its full opaque credential, preserve the configured password expiry (default 12 hours), renew Google sessions for seven idle days up to 30 days from sign-in, store native credentials in Expo SecureStore, and keep the web bearer out of Web Storage.
- Select the Hyundai registration flow on the server from the verified session. Keep official sample preview read-only until the user saves. General accounts require owner consent for vehicle import.
- Validate due location sessions in a bounded batch and expire positions at their deadline. Start native GPS only on user action and cancel client timers when screens or sources change.
- Use Spring on 18085, the disposable integration API on 18086 and the static web preview on 18087 for parallel local QA. See [local launch and validation](docs/implementations/runtime-verification/README.md).

- Scope automatic CI to main pushes and PRs targeting main. Keep main-push CI cancellable by the next push and separate from manual validation. Allow one active production rollout and one replaceable pending candidate. Resolve the trusted CI artifact under that lock, recheck main immediately before automatic rollout, and finish any started ECS update, recovery and paired web publication together. See [CI and deployment](docs/CICD.md).
