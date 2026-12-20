import React from 'react';
import { addons, types } from 'storybook/manager-api';
import { create } from 'storybook/theming/create';

const BRAND_TITLE = 'Wedding Platform Storybook';
const SHOWCASE_NAV_ADDON_ID = 'wedding-platform/showcase-nav';
const GITHUB_REPO_URL = 'https://github.com/fderuiter/wedding_website';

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

function StarOnGitHubToolbar() {
  const [isHovered, setIsHovered] = React.useState(false);
  const [isFocused, setIsFocused] = React.useState(false);

  return React.createElement(
    'a',
    {
      href: GITHUB_REPO_URL,
      target: '_blank',
      rel: 'noopener noreferrer',
      onMouseEnter: () => setIsHovered(true),
      onMouseLeave: () => setIsHovered(false),
      onFocus: () => setIsFocused(true),
      onBlur: () => setIsFocused(false),
      style: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: '6px',
        height: '28px',
        padding: '0 10px',
        borderRadius: '6px',
        border: '1px solid #0f172a',
        backgroundColor: isHovered ? '#1e293b' : '#0f172a',
        color: '#ffffff',
        fontSize: '12px',
        fontWeight: 600,
        lineHeight: 1,
        textDecoration: 'none',
        whiteSpace: 'nowrap',
        flexShrink: 0,
        boxSizing: 'border-box',
        cursor: 'pointer',
        transition: 'background-color 150ms ease, border-color 150ms ease',
        outline: isFocused ? '2px solid #0f172a' : 'none',
        outlineOffset: isFocused ? '2px' : undefined,
      },
    },
    React.createElement(
      'svg',
      {
        width: 14,
        height: 14,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 2,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        focusable: 'false',
        style: {
          flexShrink: 0,
        },
      },
      React.createElement('polygon', {
        points:
          '12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2',
      })
    ),
    React.createElement('span', null, 'Star on GitHub')
  );
}

addons.register(SHOWCASE_NAV_ADDON_ID, () => {
  addons.add(`${SHOWCASE_NAV_ADDON_ID}/links`, {
    type: types.TOOL,
    title: 'Showcase Navigation',
    render: () => React.createElement(ShowcaseNavToolbar),
  });
  addons.add(`${SHOWCASE_NAV_ADDON_ID}/star-cta`, {
    type: types.TOOLEXTRA,
    title: 'Star on GitHub',
    render: () => React.createElement(StarOnGitHubToolbar),
  });
});

addons.setConfig({
  theme: create({
    base: 'light',
    brandTitle: BRAND_TITLE,
    brandUrl: GITHUB_REPO_URL,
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
