---
layout: home

hero:
  name: "Wedding Platform"
  text: "Open-source, self-hosted wedding website & custom registry"
  tagline: "Keep 100% of cash gifts with 0% fees, multi-event RSVPs, interactive seating charts, photo moderation, and full PostgreSQL ownership."
  image:
    light: /docs/assets/preview-home-light.png
    dark: /docs/assets/preview-home-dark.png
    alt: "Wedding Website guest homepage preview showing live wedding countdown, schedule actions, and 3D keepsake card"
  actions:
    - theme: brand
      text: Live Demo
      link: /demo/
      target: _self
    - theme: alt
      text: Star on GitHub
      link: https://github.com/fderuiter/wedding_website
      target: _blank
      rel: noopener noreferrer
    - theme: alt
      text: Quick Start
      link: /development/developer-setup

features:
  - title: Live Demo
    details: Database-free interactive static showcase covering guest RSVP flows, 3D physics scenes, gift registry, and admin modules.
    link: /demo/
    target: _self
  - title: Storybook Showcase
    details: Isolated interactive UI component catalog with MSW-backed previews, theme variants, and accessibility states.
    link: /storybook/
    target: _blank
    rel: noopener noreferrer
  - title: System Architecture
    details: Complete architectural blueprint covering the Next.js 16 App Router, Prisma ORM schema, and runtime contracts.
    link: /architecture/architecture
  - title: Multi-Target Deployment
    details: Tier-1 production deployment recipes for Docker VPS, Google Cloud Run, Vercel, and PaaS targets.
    link: /deployment/deployment
  - title: Developer Onboarding
    details: Complete local setup guide, isolated test database workflows, testing architecture, and pull request contribution runbooks.
    link: /development/developer-setup
  - title: Security & Threat Modeling
    details: Defense-in-depth security model, authentication guards, trust boundaries, and vulnerability management.
    link: /security/security
  - title: Feature Modules
    details: Deep architectural dives into 3D physics, object asset storage abstraction, and RSVP wedding subsystems.
    link: /features/feature-modules
  - title: Maintenance & Upgrading
    details: Semantic versioning guarantees, schema migration preflights, and zero-downtime upgrade playbooks.
    link: /guides/upgrading
  - title: Interactive API Explorer
    details: Complete OpenAPI 3.0 specification viewer rendered via Swagger UI for all validated routes and endpoints.
    link: /api/
---

<section class="landing-showcase" aria-labelledby="landing-showcase-heading">
  <div class="landing-showcase__header">
    <h2 id="landing-showcase-heading" class="landing-showcase__title">See it in action</h2>
    <p class="landing-showcase__subtitle">Theme-aware light and dark interfaces powered by Next.js and PostgreSQL. Toggle the color mode in the header to preview both themes.</p>
  </div>
  <div class="landing-showcase__grid">
    <article class="preview-card">
      <div class="preview-card__frame">
        <img class="preview-img preview-img--light" src="/docs/assets/preview-registry-light.png" alt="Custom Wedding Registry in light mode showing gift cards, cash funds, and group-gifting progress bars" width="1280" height="800" loading="lazy" decoding="async" />
        <img class="preview-img preview-img--dark" src="/docs/assets/preview-registry-dark.png" alt="Custom Wedding Registry in dark mode showing gift cards, cash funds, and group-gifting progress bars" width="1280" height="800" loading="lazy" decoding="async" />
      </div>
      <div class="preview-card__body">
        <div>
          <h3 class="preview-card__title">Custom Gift Registry</h3>
          <p class="preview-card__caption">Gift cards, cash funds, and group-gifting progress bars with 0% platform fees.</p>
        </div>
        <a class="preview-card__link" href="./demo/registry/" target="_self">Open in Demo</a>
      </div>
    </article>
    <article class="preview-card">
      <div class="preview-card__frame">
        <img class="preview-img preview-img--light" src="/docs/assets/preview-admin-light.png" alt="Admin Control Panel overview in light mode showing live RSVP metrics, guest management, and guided setup checklist" width="1280" height="800" loading="lazy" decoding="async" />
        <img class="preview-img preview-img--dark" src="/docs/assets/preview-admin-dark.png" alt="Admin Control Panel overview in dark mode showing live RSVP metrics, guest management, and guided setup checklist" width="1280" height="800" loading="lazy" decoding="async" />
      </div>
      <div class="preview-card__body">
        <div>
          <h3 class="preview-card__title">Admin Control Panel</h3>
          <p class="preview-card__caption">RSVP metrics, guest management, photo moderation, and guided setup checklist.</p>
        </div>
        <a class="preview-card__link" href="./demo/admin/dashboard/" target="_self">Open in Demo</a>
      </div>
    </article>
    <article class="preview-card">
      <div class="preview-card__frame">
        <img class="preview-img preview-img--light" src="/docs/assets/preview-seating-light.png" alt="Interactive Seating Chart in light mode displaying reception table floorplan and guest assignment controls" width="1280" height="800" loading="lazy" decoding="async" />
        <img class="preview-img preview-img--dark" src="/docs/assets/preview-seating-dark.png" alt="Interactive Seating Chart in dark mode displaying reception table floorplan and guest assignment controls" width="1280" height="800" loading="lazy" decoding="async" />
      </div>
      <div class="preview-card__body">
        <div>
          <h3 class="preview-card__title">Interactive Seating Chart</h3>
          <p class="preview-card__caption">Drag-and-drop reception table floorplan with dietary, capacity, and group filters.</p>
        </div>
        <a class="preview-card__link" href="./demo/admin/dashboard/seating-chart/" target="_self">Open in Demo</a>
      </div>
    </article>
    <article class="preview-card">
      <div class="preview-card__frame">
        <img class="preview-img preview-img--light" src="/docs/assets/preview-3d-scene-light.png" alt="Interactive 3D Keepsake Scene in light mode rendering a React Three Fiber heart with lighting controls" width="1280" height="800" loading="lazy" decoding="async" />
        <img class="preview-img preview-img--dark" src="/docs/assets/preview-3d-scene-dark.png" alt="Interactive 3D Keepsake Scene in dark mode rendering a React Three Fiber heart with lighting controls" width="1280" height="800" loading="lazy" decoding="async" />
      </div>
      <div class="preview-card__body">
        <div>
          <h3 class="preview-card__title">3D Keepsake Scene</h3>
          <p class="preview-card__caption">Interactive React Three Fiber and Rapier WebGL heart keepsake with accessible fallbacks.</p>
        </div>
        <a class="preview-card__link" href="./demo/heart/" target="_self">Open in Demo</a>
      </div>
    </article>
    <article class="preview-card preview-card--wide">
      <div class="preview-card__frame">
        <img class="preview-img preview-img--light" src="/docs/assets/preview-rsvp-light.png" alt="Guest RSVP and Address Portal in light mode with household invitation code entry and multi-event response lookup" width="1280" height="800" loading="lazy" decoding="async" />
        <img class="preview-img preview-img--dark" src="/docs/assets/preview-rsvp-dark.png" alt="Guest RSVP and Address Portal in dark mode with household invitation code entry and multi-event response lookup" width="1280" height="800" loading="lazy" decoding="async" />
      </div>
      <div class="preview-card__body">
        <div>
          <h3 class="preview-card__title">Guest RSVP &amp; Address Portal</h3>
          <p class="preview-card__caption">Household invitation codes, multi-event RSVPs, meal selections, and dietary notes.</p>
        </div>
        <a class="preview-card__link" href="./demo/guest/" target="_self">Open in Demo</a>
      </div>
    </article>
  </div>
</section>
