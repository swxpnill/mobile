# Tonnage

Order and dispatch for steel units: orders, sub-orders per company, truck dispatch with plant weighment, and broker commissions. Android first (Expo / React Native), with a TypeScript monorepo shared with the future API.

Right now the app runs entirely on an **in-app mock API**: no server, database or Docker needed. The real backend arrives in the B milestones behind the same contract.

## Repository

| Path | What it is |
|---|---|
| `apps/mobile` | The Expo app (Expo Router, TanStack Query, Zustand) |
| `packages/shared` | Schemas, permissions, redaction, units and formatters, used by app, mock and API |
| `packages/mock-api` | The in-app API: same routes, rules and errors as the real one |
| `apps/api` | The real API (Fastify, Drizzle, Postgres), built to the same contract; M1 routes so far |
| `packages/contract-tests` | One API test suite that every backend must pass |
| `docs/superpowers` | Design spec and implementation plans |

## Setup on Windows

You need **Node 22** and **Git**. That is all; there is no Docker in the F milestones.

```powershell
corepack enable      # gives you the pnpm version pinned in package.json
pnpm install
pnpm lint
pnpm typecheck
pnpm test
```

All commands work in PowerShell and in Git Bash. If `corepack enable` fails with a permissions error, run the terminal once as Administrator.

## Run the API locally

The API in `apps/api` needs Postgres; `dev:db` starts an embedded Postgres 16 on port 54328 (it never touches a Postgres on 5432). Copy `.env.example` to `apps/api/.env` once (`dev:db` prints the two database URLs it expects).

```sh
# terminal 1: leave running (Ctrl+C stops it)
pnpm dev:db

# terminal 2
pnpm db:migrate    # schema, role tonnage_app, RLS
pnpm db:seed       # the sample world (Acme Group: 4 companies, 4 plants, 8 people, the sample customers, brokers, transporters and products); safe to repeat
pnpm dev:api       # http://localhost:3000
```

If `db:migrate` reports that a relation already exists, `apps/api/.pgdata` is left over from an older schema: stop `dev:db`, delete that folder and start again.

Check it from a third terminal (the seeded people sign in with the dev password `tonnage-dev-123`; `deviceId` is any UUID v7). Login answers a person token; `POST /v1/session/tenant` turns it into a business token. Git Bash:

```sh
curl -X POST localhost:3000/v1/auth/login -H "content-type: application/json" -d '{"email":"rahul.mehta@acme.example","password":"tonnage-dev-123","deviceId":"<a uuid v7>"}'
curl -X POST localhost:3000/v1/session/tenant -H "content-type: application/json" -H "authorization: Bearer <accessToken from login>" -d '{"tenantId":"<session.tenants[0].tenantId>"}'
curl localhost:3000/v1/me -H "authorization: Bearer <accessToken from session/tenant>"
```

PowerShell:

```powershell
$login = Invoke-RestMethod -Method Post http://localhost:3000/v1/auth/login -ContentType application/json -Body '{"email":"rahul.mehta@acme.example","password":"tonnage-dev-123","deviceId":"<a uuid v7>"}'
$body = @{ tenantId = $login.session.tenants[0].tenantId } | ConvertTo-Json
$pair = Invoke-RestMethod -Method Post http://localhost:3000/v1/session/tenant -ContentType application/json -Headers @{ authorization = "Bearer $($login.accessToken)" } -Body $body
Invoke-RestMethod http://localhost:3000/v1/me -Headers @{ authorization = "Bearer $($pair.accessToken)" }
```

## Running the app on your phone (Expo Go)

1. Install **Expo Go** from the Play Store.
2. Put the phone and the computer on the **same Wi-Fi**.
3. Start the dev server:

   ```powershell
   cd apps/mobile
   npx expo start
   ```

4. In Expo Go, scan the QR code shown in the terminal.

If the phone can't connect:
- Allow Node.js through Windows Firewall on **private** networks (Windows asks the first time Metro starts).
- Make sure the Wi-Fi is set to a *Private* network in Windows, not *Public*.
- Some routers isolate devices (guest or office Wi-Fi). Use `npx expo start --tunnel` instead, which is slower but works across networks.

### Android emulator

With Android Studio installed and an emulator running (`emulator -list-avds`, then `emulator -avd <name>`), run `npx expo start --android`. The app opens in Expo Go on the emulator.

If the computer's Wi-Fi address changes (the app then fails with "Failed to download remote update"), connect the emulator through adb port forwarding instead, which doesn't depend on the network:

```powershell
npx expo start --localhost
adb reverse tcp:8081 tcp:8081
adb shell am start -a android.intent.action.VIEW -d "exp://127.0.0.1:8081"
```

## Signing in

Sign in with an email and password. Sample people use the dev password **`tonnage-dev-123`**; emailed codes (verify email, reset password) are always **123456**, and **More → Demo tools → Emailed codes** shows the last one. Try:

- **Rahul Mehta**, Owner: `rahul.mehta@acme.example`
- **Rohit Singh**, Supervisor at Birchwood: `rohit.singh@acme.example`

Or tap **Sign in as a sample person** to choose anyone without a password. The full list is in `CLAUDE.md`.

Demo data is saved on the phone. **More → Demo tools** can reset it, switch person, simulate being offline or a slow server, and make the next request fail, so error and retry screens can be tried.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `EXPO_PUBLIC_API_MODE` | `mock` | `mock` = in-app API; `http` = real API (B milestones) |
| `EXPO_PUBLIC_API_URL` | (none) | Real API base URL when the mode is `http` |
| `EXPO_PUBLIC_DEMO_TOOLS` | (off) | `1` keeps Demo tools in a release build for client demos (mock mode only) |

Put local values in `apps/mobile/.env` (git-ignored).
