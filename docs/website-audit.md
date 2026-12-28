# Website refinement

## Priorities

1. **Account access and data integrity.** Limit self-registration to the two public roles, including pending accounts. Keep the original destination through authentication, restore permissions on session renewal and give failed project and annotation loads a recovery path. Distinguish failed downloads from valid artifacts.
2. **Core journeys.** Make the homepage the entry point. Carry its typography, white surfaces, blue actions and navigation into the workspace. Fix invisible headings and progress indicators, missing notifications, dead training navigation, project creation feedback and invalid tab URLs.
3. **Interaction and accessibility.** Check mobile and keyboard navigation, dialog overflow, OTP entry, invitation feedback, assistant controls, published datasets, empty states and role-specific actions. Keep image annotations and status colors distinct from navigation.
4. **Performance and verification.** Defer workspace-only code, avoid overlapping background refreshes, report only measured health data and check responsive layouts against a production build. Separate browser checks using fixtures from live service tests.

## Implementation and verification

The homepage now opens at the root, with a responsive navigation menu and an interactive original, detection and segmentation comparison. The account pages and workspace share the homepage palette, typography and control styles. Empty projects start with an upload action. The dashboard includes project search, history-aware navigation and a route from Training to project selection.

The development server lost its homepage CSS when a production build replaced files under `.next`. Development now uses `.next-dev`. After another production build, both the homepage and shared stylesheets returned HTTP 200 on port 3000. Chrome confirmed the login grid and the primary button color #2254ed.

- The Next.js production build and ESLint passed. The Python suite reported 693 passed, 9 deselected and 10 warnings.
- Chrome checks used local API fixtures for protected routes. They covered the homepage from 320 to 1440 pixels, nine dashboard views and seventeen project views at 390, 820 and 1280 pixels, plus authentication, invitations, annotation, published datasets and error pages. The final style regression check covered a subset of these pages.
- Interaction checks included the mobile menu, comparison slider, model details, clipboard, registration validation, code resend, returning to invitations, project creation, search, history, chat and read-only access.
- Live MySQL, email delivery, camera hardware, full training and deployment, and other browser engines remain unverified.
