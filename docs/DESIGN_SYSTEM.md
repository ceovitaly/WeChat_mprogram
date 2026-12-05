# 2Night Glass — design proposal (not approved)

Goal: light/dark premium surfaces without compromising Counter legibility in low light. Tokens proposed: 4 px spacing grid; type 12/14/16/20/24/32; radius 8/12/16/24; motion 150–250 ms, reduced-motion alternative. Use native/system fonts first; do not bundle all of Inter or Lucide. Contrast, font fallback and Skyline rendering need device checks. Translucency is selective; opaque fallback is mandatory.

Shared components to prototype before broad rollout: navigation, button, input, card, status badge, loading/error/empty states, bottom sheet/dialog and report card. Reuse existing local components before considering licensed TDesign files; copy only components actually needed. `apps/admin` Counter is a separate, fast role UI; Guest retains Feed/Events/Wallet/Profile. Do not remove legal pages or obscure QR check-in.

**Owner decision required:** approve key screen prototypes and light/dark behavior before final styling. No application-wide redesign has been applied.
