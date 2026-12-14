# Profile and Privacy & security — design

Date: 2026-12-11 · Branch: `feat/profile-privacy` · Status: draft for approval

## Why

Today the person's details and their sign-in settings sit together: the supervisor's Profile tab and
Settings → Security both show Email, Mobile (with Change) and Change password in one "Account" group
(`AccountGroup`). App lock, phones and auto-lock live on Security, which is reached through Settings.
People should find **who they are** and **how they sign in** in two clear places, each setting in
exactly one place, with a calm, minimal look.

## Goals

- Every role (owner, city staff, plant head, supervisor) gets the same More layout: a profile card at
  the top that opens **Profile**, the existing groups, a new **Account** group, Sign out last.
- **Profile** (`/profile`): view first; edit one field at a time in a bottom sheet (name, mobile,
  designation); email read-only; work details read-only.
- **Privacy & security** (`/privacy-security`): Change password, the sign-in email, app lock, signed-in
  phones, privacy rows.
- **Settings** keeps business and app preferences only (theme, text size, units, notifications, the
  owner's order rules).
- `PATCH /v1/me {name?, mobile?, designation?}` on both backends, with a contract test.

## Non-goals (this branch)

- Profile photo: initials only; the photo row is "Coming soon" (no storage, no picker).
- Download my data and Delete my account: rows shown as "Coming soon"; no backend.
- Privacy policy: "Coming soon" until the client gives a URL.
- Changing role, plants or business from Profile: the owner does that in Users & roles.

## Anti-goals

- A setting reachable from two places (the old Settings → Security row, the old AccountGroup).
- An on/off switch that lets an owner or city staff turn off the phone lock their role requires.
- A full-screen edit mode or a Save button on the Profile screen itself.
- Client names or emails in code, tests or docs (DATA-1).

## Constraints

- Expo Go only. `expo-haptics` ships in Expo Go and is added for the Save tap; nothing else new.
- Colours from tokens; copy in `src/copy/`; every row passes `test/a11y/audit.ts` (role, label,
  44 dp, header) and is read like "Mobile, +91 98261 00012, button".
- Contract suite is the definition of done: the new route runs green on the mock and the API.
- Reduce motion respected (the existing `Sheet` already fades instead of sliding).

## Approaches considered

**Scope** (picked **B**): A — everything real (photo storage, data export, account deletion) roughly
doubles the backend work and needs new rules (last owner deleting their account); B — screens and
editing real, photo / download / delete "Coming soon"; C — B plus a photo stored in Postgres.

**Supervisor** (picked **A**): A — the supervisor's third tab becomes **More** with the same layout as
everyone else's (shorter); B — keep a "Profile" tab that shows the profile itself with menu rows below
(saves a tap, but supervisors differ from every other role).

**Save route** (picked **A**): A — a new business route `PATCH /v1/me {name?, mobile?, designation?}`
that updates the person and every membership in one transaction and writes the activity entry; the
existing person route `PATCH /v1/me/person {mobile}` stays for the account screens (before a business),
both through one SQL function. B — widen `PATCH /v1/me/person` (no business, so no activity entry).
C — split name/designation and mobile over two routes (one Save, two requests): rejected.

## Decided

### More (every role)

```
┌──────────────────────────────────────┐
│ (RM)  Rahul Mehta                  › │   48 px initials tile, 16/600 name,
│       Owner · Acme Group             │   "{Role} · {Business}" 13 muted. Whole card → /profile
└──────────────────────────────────────┘
  [Needs attention]                         (unchanged, roles that may)
  MASTERS …   MONEY & REPORTS …   ADMIN · OWNER ONLY … (unchanged; Settings row stays)
  ACCOUNT
  ├ Privacy & security                 ›  → /privacy-security
  ├ Help & tour                        ›
  └ Switch business                    ›    (only with 2+ memberships, as today)
  [Demo tools] [Tonnage vX]                 (unchanged group)

  Sign out                                  plain red row, extra space above
```

- Supervisor: the `profile` tab is replaced by `more` (`tabsForRole('supervisor')` =
  `['tasks','done','more']`); their More shows the card, Notifications (with badge), Settings, the
  Account group, Sign out. The `(tabs)/profile` route is removed so `/profile` is the new screen;
  `TasksScreen`'s avatar keeps navigating to `/profile`. The tour target `tab.profile` becomes
  `tab.more`.
- Non-owners keep a plain Settings row (theme, text size, units, notifications).

### Profile (`/profile`)

```
‹  Profile
            (RM)              72 px initials, small camera badge → sheet: "Profile photo · Coming soon"
         Rahul Mehta          20/600
     [ Owner · all 4 units ]  role chip with plant or units

PERSONAL
  Name                     ›   tap → sheet: one field, [Save], error inside the field
  Rahul Mehta
  Email                  ✓ Verified   tap → sheet explaining "You sign in with this email" (read-only)
  rahul.mehta@acme.example
  Mobile                   ›   +91 prefix, Indian mobile check, hint "Used for calls and WhatsApp"
  +91 91000 00012
  Designation              ›   optional, e.g. "Director"; empty shows "Add"
  Add

WORK                          footnote "Managed by your owner"
  Business  Acme Group
  Role      Owner
  Plant / units  All 4 units
  Member since   3 Nov 2026
```

- Rows: label 12 muted above value 15, 56 dp min height, hairline dividers, cards radius 16, section
  labels 11 uppercase muted (the existing `Group` / `SectionLabel` already match; extend `Row` with a
  stacked label/value variant).
- Edit sheet: grab handle (existing `Sheet`), one field, keyboard lifts the sheet, Enter saves, Save
  disabled while unchanged or invalid or saving; validation inside the field (name 2–60 characters,
  `normalizeIndianMobile`, designation ≤ 60, empty clears it). Haptic tap on a successful Save, toast
  "Saved". Errors from the server show inside the field (VALIDATION details) or as the sheet's alert.
- Optimistic update with React Query: `me` (and the session's person) patched before the request,
  rolled back on failure; the More card and Home greeting change at once.

### Privacy & security (`/privacy-security`)

```
SIGN-IN
  Change password           ›   → /change-password (existing: Confirm it's you, current, new, confirm,
                                  rules; success "Password changed. Signed out on N other phones.")
  Email                         rahul.mehta@acme.example · used to sign in   (read-only)
APP LOCK                        (moved from Security)
  Unlocks with                  This phone's screen lock / Tonnage PIN   (information, no switch)
  Change PIN                ›   (only with a Tonnage PIN)
  Auto-lock                     Immediately · 1 min · 5 min · 15 min
DEVICES
  Signed-in phones              list, "This phone" first, [Sign out] on each other phone
                                (Confirm it's you, as today)
PRIVACY
  Privacy policy                Coming soon
  Download my data              Coming soon
  Delete my account             Coming soon (red label)
```

- `/security` and `SecurityScreen` are replaced by this screen (the route is removed; nothing else
  links to it once Settings drops its row). `AccountGroup` is removed: Email and Mobile move to
  Profile, Change password to here.

### Settings

Keeps Appearance, Units, Order rules (owner), Notifications (permission row), Coming soon. Loses the
Security section. Supervisors reach Settings from More (their theme, text size and units, which sat on
the Profile tab, move there).

### API and shared

- `packages/shared`: `updateMeBodySchema = { name?: displayNameSchema (2–60), mobile?: mobileInputSchema,
  designation?: string ≤ 60 trimmed, '' → null }`, at least one key. `meSchema` gains `email`,
  `designation: string | null` and `joinedAt: string | null` (Member since).
- `PATCH /v1/me` (business route, action `self.view`, idempotent not required, transactional): calls a
  new security-definer `auth_set_person_profile(person, name, mobile, designation, now)` that updates
  `people` (row lock first, as `auth_set_person_mobile`) and every membership's `name` / `mobile`
  (`version + 1`); writes activity `user.profile_updated` in the current business with the changed
  field names (not values); answers the new `me`.
- Migration 0015: `people.designation text null`. The name lives on the person and on each membership;
  a self-edit sets both everywhere. An owner's rename in Users stays per membership.
- `PATCH /v1/me/person {mobile}` keeps its contract and calls the same function.
- Mock: the same route, validation and activity entry.
- Contract cases (both backends): name/mobile/designation saved and returned; another business of the
  same person shows the new name and mobile; 422 for a 1-character name, a bad mobile, an empty body;
  email cannot be sent (422 unknown key); plant head and supervisor may edit themselves; activity entry
  written.

### Tests (jest)

- More card opens Profile (every role; supervisor via the More tab).
- Editing name and mobile: validation inside the field, Save, the More card and Home greeting update;
  failure rolls back.
- Email is read-only (no edit sheet, explanation shown).
- Privacy & security has Change password, app lock, Devices and Delete my account; none of them appear
  on Settings, More or Profile (render each and assert).
- Change password success reports the other phones signed out (existing flow, new entry point).
- a11y audit over Profile, Privacy & security, More (each role) and the edit sheet.

## Left to the builder

- Exact component split (e.g. `ProfileScreen` in `src/screens/profile/`, `PrivacySecurityScreen` in
  `src/screens/security/`), copy file `src/copy/profile.ts`.
- Whether the stacked row is a new `Row` variant or a small `DetailRow` component.
- Migration number and the SQL function's argument handling for "not sent" vs "cleared".
- CLAUDE.md and CHANGELOG updates; `apiVersion` 0.11.0.
