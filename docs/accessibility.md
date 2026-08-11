# Responsive and accessibility verification

The customer storefront is designed for keyboard, touch, and pointer input from a 320 px-wide mobile viewport through desktop layouts.

## Implemented behavior

- The archive, product, checkout, and confirmation flows scroll naturally on mobile instead of being locked to the viewport.
- Archive rows and product options use native buttons with visible focus styles and keyboard activation.
- Sign-in remains available on mobile. Its modal uses dialog semantics, traps focus, closes with Escape, and restores focus to its trigger.
- Form controls have programmatic labels, autocomplete hints, required state, and live error announcements.
- Status, timer, and error updates expose appropriate live-region semantics without repeatedly announcing decorative animation.
- Motion follows `prefers-reduced-motion`; global CSS also removes nonessential transition and animation duration.
- Muted text tokens meet WCAG AA contrast against the black storefront background.

## Automated checks

```bash
npm run test:a11y
```

The Playwright suite runs in Desktop Chrome and a Pixel 5 profile. It checks:

- WCAG 2 A/AA and 2.1 A/AA rules with `@axe-core/playwright`;
- keyboard activation of a drop;
- focus trapping and focus restoration in the sign-in dialog;
- horizontal overflow on the archive and product page;
- the interface with reduced motion enabled.

Serious and critical axe violations fail CI. Automated checks complement, rather than replace, manual screen-reader and zoom testing.

## Lighthouse quality gate

The production Lighthouse gate audits both the archive and seeded product route three times. Accessibility, Best Practices, and SEO must score 100 in every run; performance metrics use the representative run selected by Lighthouse. The current baseline, machine-readable budgets, CI artifact policy, and reproduction steps are documented in [the performance guide](performance.md).
