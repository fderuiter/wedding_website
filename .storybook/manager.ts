import React from 'react';
import { addons, types } from 'storybook/manager-api';
import { create } from 'storybook/theming/create';

const BRAND_TITLE = 'Wedding Platform Storybook';
const SHOWCASE_NAV_ADDON_ID = 'wedding-platform/showcase-nav';

function resolveStorybookPortalBase(): string {
  if (typeof window === 'undefined') {
    return '/';
  }
  const pathname = window.location.pathname || '/';
  const match = pathname.match(/^(.*?)\/storybook(?:\/.*)?$/);
  if (match) {
    const prefix = match[1].replace(/\/+$/, '');
    return prefix ? `${prefix}/` : '/';
  }
  return '/';
}

function ShowcaseNavToolbar() {
  const portalBase = resolveStorybookPortalBase();
  const links = [
    { label: 'Docs', href: portalBase },
    { label: 'Live Demo', href: `${portalBase}demo/` },
    { label: 'API Explorer', href: `${portalBase}api/` },
  ];

  return React.createElement(
    'nav',
    {
      'aria-label': 'Showcase navigation',
      style: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: '10px',
        marginLeft: '8px',
        fontSize: '12px',
        fontWeight: 600,
      },
    },
    links.map((item) =>
      React.createElement(
        'a',
        {
          key: item.label,
          href: item.href,
          style: {
            color: 'inherit',
            textDecoration: 'none',
            padding: '4px 6px',
            borderRadius: '4px',
          },
        },
        item.label
      )
    )
  );
}

addons.register(SHOWCASE_NAV_ADDON_ID, () => {
  addons.add(`${SHOWCASE_NAV_ADDON_ID}/links`, {
    type: types.TOOL,
    title: 'Showcase Navigation',
    render: () => React.createElement(ShowcaseNavToolbar),
  });
});

addons.setConfig({
  theme: create({
    base: 'light',
    brandTitle: BRAND_TITLE,
    brandUrl: 'https://github.com/fderuiter/wedding_website',
    brandTarget: '_blank',
  }),
});

if (typeof document !== 'undefined') {
  const applyBrandedTitle = () => {
    const current = document.title.trim();
    if (!current || current === 'Storybook' || current === 'storybook - Storybook') {
      document.title = BRAND_TITLE;
    } else if (current.endsWith('⋅ Storybook')) {
      document.title = `${current.slice(0, -'Storybook'.length)}${BRAND_TITLE}`;
    } else if (!current.includes(BRAND_TITLE)) {
      document.title = `${current} ⋅ ${BRAND_TITLE}`;
    }
  };

  applyBrandedTitle();
  const titleEl = document.querySelector('title');
  if (titleEl) {
    new MutationObserver(applyBrandedTitle).observe(titleEl, { childList: true });
  }
}
